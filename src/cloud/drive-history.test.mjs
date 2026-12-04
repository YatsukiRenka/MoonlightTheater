import assert from 'node:assert/strict';
import {test} from 'node:test';
import {authorizeGoogle} from '../images/image-client.mjs';
import {
  authorizeDrive, deleteDriveBackup, discardDriveImageRendition, downloadDriveBackup, downloadDriveImageObject, listDriveBackups,
  maxDriveBackupBytes, readDriveAccount, uploadDriveBackup, uploadDriveImageObject,
} from './drive-history.mjs';

const auth = {token: 'drive-fixture-token', expires: 8_640_000_000_000_000};
const clientId = 'fixture.apps.googleusercontent.com';
const origin = 'https://www.googleapis.com';
const uploadPath = '/upload/drive/v3/files';
const createTime = '2026-11-25T00:00:00.000Z';

function checkRequest(href, request) {
  const url = new URL(href);
  assert.equal(url.origin, origin);
  assert.equal(request.headers.Authorization, 'Bearer drive-fixture-token');
  assert.equal(request.redirect, 'error');
  assert.equal(request.credentials, 'omit');
  assert.equal(request.cache, 'no-store');
  assert.equal(url.searchParams.has('access_token'), false);
  return url;
}

function installFallbackTimers(t) {
  const timeoutDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const pending = new Map();
  const cancelled = [];
  let nextId = 0;

  Object.defineProperty(AbortSignal, 'timeout', {configurable: true, writable: true, value: undefined});
  globalThis.setTimeout = (callback, duration) => {
    const id = ++nextId;
    pending.set(id, {callback, duration});
    return id;
  };
  globalThis.clearTimeout = id => {
    cancelled.push(id);
    pending.delete(id);
  };
  t.after(() => {
    if (timeoutDescriptor) Object.defineProperty(AbortSignal, 'timeout', timeoutDescriptor);
    else delete AbortSignal.timeout;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  });

  return {
    pending,
    cancelled,
    expire(id) {
      const timer = pending.get(id);
      assert(timer, `no pending fallback timeout ${id}`);
      pending.delete(id);
      timer.callback();
    },
  };
}

test('Drive app data and Vertex authorize with separate scopes', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'google');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'google', descriptor);
    else delete globalThis.google;
  });
  const scopes = [];
  globalThis.google = {accounts: {oauth2: {
    hasGrantedAllScopes(response, scope) { return scope === response.scope; },
    initTokenClient(settings) {
      scopes.push(settings.scope);
      assert.equal(settings.include_granted_scopes, false);
      assert.equal(settings.client_id, clientId);
      return {requestAccessToken() {
        settings.callback({access_token: 'mock-token', expires_in: '3600', scope: settings.scope});
      }};
    },
  }}};
  const start = Date.now();
  const drive = await authorizeDrive(clientId);
  const vertex = await authorizeGoogle({clientId, project: 'fixture-project'});
  assert.deepEqual(Object.keys(drive), ['token', 'expires']);
  assert.equal(drive.token, 'mock-token');
  assert(drive.expires >= start + 3_600_000);
  assert.equal(vertex.project, 'fixture-project');
  assert.deepEqual(scopes, [
    'https://www.googleapis.com/auth/drive.appdata', 'https://www.googleapis.com/auth/cloud-platform',
  ]);
});

test('Drive authorization forwards its prompt options', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'google');
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'google', descriptor);
    else delete globalThis.google;
  });
  let requestedPrompt;
  globalThis.google = {accounts: {oauth2: {
    hasGrantedAllScopes: () => true,
    initTokenClient(settings) {
      return {requestAccessToken: ({prompt}) => {
        requestedPrompt = prompt;
        settings.callback({access_token: 'mock-token', expires_in: '3600'});
      }};
    },
  }}};

  await authorizeDrive(clientId, {prompt: ''});

  assert.equal(requestedPrompt, '');
});

test('renewal can compare an opaque Drive account ID under the existing authorization', async () => {
  const account = await readDriveAccount(auth, {send: async (href, request) => {
    const url = checkRequest(href, request);
    assert.equal(url.pathname, '/drive/v3/about');
    assert.equal(url.searchParams.get('fields'), 'user(permissionId)');
    return Response.json({user: {permissionId: '1234567890'}});
  }});
  assert.equal(account, '1234567890');
  await assert.rejects(readDriveAccount(auth, {send: async () => Response.json({user: {}})}), {status: 502});
});

test('lists only app-data backups across pages and downloads the selected version', async () => {
  const entries = await listDriveBackups(auth, {send: async (href, request) => {
    const url = checkRequest(href, request);
    assert.equal(url.pathname, '/drive/v3/files');
    assert.equal(url.searchParams.get('spaces'), 'appDataFolder');
    assert.match(url.searchParams.get('q'), /moonlightHistoryBackup/);
    if (url.searchParams.get('pageToken') === 'next') {
      return Response.json({files: [
        {id: 'new', name: 'new.moonlight-history.enc', size: '6', createdTime: createTime},
        {id: 'wrong-type', name: 'other.json', size: '4', createdTime: createTime},
      ]});
    }
    return Response.json({nextPageToken: 'next', files: [
      {id: 'old', name: 'old.moonlight-history.enc', size: '5', createdTime: '2026-11-24T00:00:00Z'},
    ]});
  }});
  assert.deepEqual(entries.map(entry => [entry.id, entry.size]), [['new', 6], ['old', 5]]);
  const chosen = await downloadDriveBackup(auth, entries[0].id, {send: async (href, request) => {
    const url = checkRequest(href, request);
    assert.equal(url.pathname, '/drive/v3/files/new');
    assert.equal(url.searchParams.get('alt'), 'media');
    return new Response('cipher');
  }});
  assert.equal(chosen.type, 'application/octet-stream');
  assert.equal(await chosen.text(), 'cipher');
});

test('Drive backup deletion accepts only IDs in the latest successful listing', async () => {
  const authorization = {...auth};
  const listingIds = ['listed-before', 'listed-now'];
  let listingCount = 0;
  const readListing = async () => listDriveBackups(authorization, {send: async () => {
    const id = listingIds[listingCount++];
    return Response.json({files: [{id, name: `${id}.moonlight-history.enc`, size: '5', createdTime: createTime}]});
  }});
  await readListing();
  await readListing();

  let deleteCount = 0;
  await assert.rejects(deleteDriveBackup(authorization, 'listed-before', {
    send: async () => { deleteCount++; return new Response(null, {status: 204}); },
  }), Error);
  await assert.rejects(deleteDriveBackup(authorization, 'gallery-object', {
    send: async () => { deleteCount++; return new Response(null, {status: 204}); },
  }), Error);
  assert.equal(deleteCount, 0);

  await deleteDriveBackup(authorization, 'listed-now', {send: async (href, request) => {
    const url = checkRequest(href, request);
    assert.equal(url.pathname, '/drive/v3/files/listed-now');
    assert.equal(request.method, 'DELETE');
    deleteCount++;
    return new Response(null, {status: 204});
  }});
  assert.equal(deleteCount, 1);
  await assert.rejects(deleteDriveBackup(authorization, 'listed-now', {
    send: async () => { deleteCount++; return new Response(null, {status: 204}); },
  }), Error);
  assert.equal(deleteCount, 1);
});

test('Drive backup deletion treats 404 as complete and propagates auth and other failures', async () => {
  const authorization = {...auth};
  await listDriveBackups(authorization, {send: async () => Response.json({files: [
    {id: 'vanished-backup', name: 'vanished-backup.moonlight-history.enc', size: '5', createdTime: createTime},
    {id: 'retry-backup', name: 'retry-backup.moonlight-history.enc', size: '6', createdTime: createTime},
  ]})});

  let vanishedRequests = 0;
  await deleteDriveBackup(authorization, 'vanished-backup', {send: async (_href, request) => {
    assert.equal(request.method, 'DELETE');
    vanishedRequests++;
    return new Response(null, {status: 404});
  }});
  await assert.rejects(deleteDriveBackup(authorization, 'vanished-backup', {
    send: async () => { vanishedRequests++; return new Response(null, {status: 204}); },
  }), Error);
  assert.equal(vanishedRequests, 1);

  let failureStatus;
  await assert.rejects(deleteDriveBackup(authorization, 'retry-backup', {send: async () => {
    return new Response(null, {status: 503});
  }}), error => {
    failureStatus = error.status;
    return error.status === 503;
  });
  assert.equal(failureStatus, 503);
  await assert.rejects(deleteDriveBackup(authorization, 'retry-backup', {send: async () => Response.json(null, {status: 401})}), {status: 401});
});

test('Drive backup DELETE sends once when authorization changes after a 401', async () => {
  const authorization = {...auth, waitForDriveAccess: () => true};
  await listDriveBackups(authorization, {send: async () => Response.json({files: [
    {id: 'single-delete', name: 'single-delete.moonlight-history.enc', size: '5', createdTime: createTime},
  ]})});

  let requests = 0;
  await assert.rejects(deleteDriveBackup(authorization, 'single-delete', {send: async (_href, request) => {
    requests++;
    assert.equal(request.headers.Authorization, 'Bearer drive-fixture-token');
    authorization.token = 'replacement-token';
    return new Response(null, {status: 401});
  }}), {status: 401});
  assert.equal(requests, 1);
});

test('Drive fallback timeout stays active through JSON consumption and clears after success', async t => {
  const timers = installFallbackTimers(t);
  let requestSignal;
  let beginReading;
  let finishReading;
  const jsonStarted = new Promise(resolve => { beginReading = resolve; });
  const jsonResult = new Promise(resolve => { finishReading = resolve; });
  const listing = listDriveBackups(auth, {send: async (_href, request) => {
    requestSignal = request.signal;
    return {ok: true, status: 200, headers: new Headers(), body: null, json() {
      beginReading();
      return jsonResult;
    }};
  }});

  await jsonStarted;
  assert.equal(requestSignal.aborted, false);
  assert.equal(timers.pending.size, 1);
  finishReading({files: []});
  assert.deepEqual(await listing, []);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(timers.cancelled, [1]);
});

test('Drive fallback timeout aborts a stalled JSON body and maps it to a transfer timeout', async t => {
  const timers = installFallbackTimers(t);
  let requestSignal;
  let beginReading;
  const jsonStarted = new Promise(resolve => { beginReading = resolve; });
  const listing = listDriveBackups(auth, {send: async (_href, request) => {
    requestSignal = request.signal;
    return {ok: true, status: 200, headers: new Headers(), body: null, json() {
      beginReading();
      return new Promise((_resolve, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason), {once: true}));
    }};
  }});

  await jsonStarted;
  assert.equal(timers.pending.size, 1);
  timers.expire(1);
  await assert.rejects(listing, /传输超时/);
  assert.equal(requestSignal.aborted, true);
  assert.equal(requestSignal.reason.name, 'TimeoutError');
  assert.equal(timers.pending.size, 0);
});

test('Drive fallback timers clear after transport rejection and non-OK response cleanup', async t => {
  const timers = installFallbackTimers(t);
  let rejectedSignal;
  await assert.rejects(listDriveBackups(auth, {send: async (_href, request) => {
    rejectedSignal = request.signal;
    throw new TypeError('Connection unavailable');
  }}), /无法连接 Google Drive/);
  assert.equal(rejectedSignal.aborted, false);
  assert.equal(timers.pending.size, 0);

  let bodyCancelled = false;
  await assert.rejects(listDriveBackups(auth, {send: async (_href, request) => {
    assert.equal(request.signal.aborted, false);
    return {ok: false, status: 429, body: {async cancel() { bodyCancelled = true; }}};
  }}), {status: 429});
  assert.equal(bodyCancelled, true);
  assert.equal(timers.pending.size, 0);

  await assert.rejects(listDriveBackups(auth, {send: async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    body: null,
    json() { throw new SyntaxError('Invalid JSON'); },
  })}), /信息无效/);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(timers.cancelled, [1, 2, 3]);
});

test('Drive fallback timeout stays active until streamed download body completes', async t => {
  const timers = installFallbackTimers(t);
  let requestSignal;
  let startPulling;
  const pulling = new Promise(resolve => { startPulling = resolve; });
  const download = downloadDriveImageObject(auth, 'slow-stream', {
    send: async (_href, request) => {
      requestSignal = request.signal;
      const body = new ReadableStream({
        start(controller) {
          request.signal.addEventListener('abort', () => controller.error(request.signal.reason), {once: true});
        },
        pull() { startPulling(); },
      });
      return {ok: true, status: 200, headers: new Headers(), body};
    },
  });

  await pulling;
  assert.equal(requestSignal.aborted, false);
  assert.equal(timers.pending.size, 1);
  timers.expire(1);
  await assert.rejects(download, /传输超时/);
  assert.equal(requestSignal.aborted, true);
  assert.equal(timers.pending.size, 0);
});

test('a multipart backup only creates a new uniquely named version in appDataFolder', async () => {
  const names = [];
  const blob = new Blob(['MLHENC01', 'encrypted-history-bytes']);
  const send = async (href, request) => {
    const url = checkRequest(href, request);
    assert.equal(url.pathname, uploadPath);
    assert.equal(url.searchParams.get('uploadType'), 'multipart');
    assert.equal(request.method, 'POST');
    assert.match(request.headers['Content-Type'], /^multipart\/related; boundary=moonlight-/);
    const multipart = await request.body.text();
    const metadata = JSON.parse(multipart.split('\r\n')[3]);
    assert.deepEqual(metadata.parents, ['appDataFolder']);
    assert.deepEqual(metadata.appProperties, {moonlightHistoryBackup: '1'});
    assert(metadata.name.endsWith('.moonlight-history.enc'));
    assert(multipart.includes('encrypted-history-bytes'));
    names.push(metadata.name);
    return Response.json({id: `backup-${names.length}`, ...metadata, size: String(blob.size), createdTime: createTime});
  };
  assert.equal((await uploadDriveBackup(auth, blob, {send})).id, 'backup-1');
  assert.equal((await uploadDriveBackup(auth, blob, {send})).id, 'backup-2');
  assert.notEqual(names[0], names[1]);
});

test('large backups advance only to a confirmed chunk offset', async () => {
  const eightMiB = 8 * 1024 * 1024;
  const blob = new Blob(['MLHENC01', new Uint8Array(eightMiB - 7)]);
  const ranges = [], progress = [];
  let metadata;
  const uploaded = await uploadDriveBackup(auth, blob, {
    onProgress: (loaded, total) => progress.push([loaded, total]),
    send: async (href, request) => {
      const url = checkRequest(href, request);
      assert.equal(url.pathname, uploadPath);
      if (request.method === 'POST') {
        assert.equal(url.searchParams.get('uploadType'), 'resumable');
        assert.equal(request.headers['X-Upload-Content-Length'], String(blob.size));
        metadata = JSON.parse(request.body);
        assert.deepEqual(metadata.parents, ['appDataFolder']);
        return new Response(null, {headers: {Location: origin + uploadPath + '?upload_id=large'}});
      }
      assert.equal(request.method, 'PUT');
      assert.equal(request.headers['X-GUploader-No-308'], 'yes');
      ranges.push([request.headers['Content-Range'], request.body.size]);
      if (ranges.length === 1) {
        return new Response(null, {headers: {Range: `bytes=0-${eightMiB - 1}`, 'X-Http-Status-Code-Override': '308'}});
      }
      return Response.json({id: 'large', ...metadata, size: String(blob.size), createdTime: createTime});
    },
  });
  assert.deepEqual(ranges, [[`bytes 0-${eightMiB - 1}/${blob.size}`, eightMiB], [`bytes ${eightMiB}-${eightMiB}/${blob.size}`, 1]]);
  assert.deepEqual(progress, [[eightMiB, blob.size], [blob.size, blob.size]]);
  assert.equal(uploaded.id, 'large');
});

test('Drive fallback timers clear for upload sessions, discarded chunks, and final JSON', async t => {
  const timers = installFallbackTimers(t);
  const chunkSize = 8 * 1024 * 1024;
  const blob = new Blob(['MLHENC01', new Uint8Array(chunkSize + 1)]);
  const ranges = [];
  const uploaded = await uploadDriveBackup(auth, blob, {send: async (href, request) => {
    const url = checkRequest(href, request);
    if (request.method === 'POST') {
      assert.equal(timers.pending.size, 1);
      return new Response('discarded session response', {
        headers: {Location: origin + uploadPath + '?upload_id=fallback'},
      });
    }
    assert.equal(timers.pending.size, 1);
    const range = request.headers['Content-Range'];
    ranges.push(range);
    if (ranges.length === 1) {
      return new Response('discarded chunk response', {status: 308, headers: {
        Range: `bytes=0-${chunkSize - 1}`, 'X-Http-Status-Code-Override': '308',
      }});
    }
    assert.equal(range, `bytes ${chunkSize}-${blob.size - 1}/${blob.size}`);
    return Response.json({id: 'fallback', name: 'fallback.moonlight-history.enc',
      size: String(blob.size), createdTime: createTime});
  }});

  assert.equal(uploaded.id, 'fallback');
  assert.deepEqual(ranges, [`bytes 0-${chunkSize - 1}/${blob.size}`, `bytes ${chunkSize}-${blob.size - 1}/${blob.size}`]);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(timers.cancelled, [1, 2, 3]);
});

test('Drive fallback timers clear after DELETE and both download size error paths', async t => {
  const timers = installFallbackTimers(t);
  const image = new Blob(['MLCIMG01', 'encrypted rendition']);
  const upload = await uploadDriveImageObject(auth, image, 'rendition', {send: async (href, request) => {
    checkRequest(href, request);
    assert.equal(timers.pending.size, 1);
    return Response.json({id: 'delete-me', name: 'delete-me.moonlight-image.enc',
      size: String(image.size), createdTime: createTime});
  }});
  await discardDriveImageRendition(auth, upload, {send: async (href, request) => {
    assert.equal(new URL(href).pathname, '/drive/v3/files/delete-me');
    assert.equal(request.method, 'DELETE');
    assert.equal(timers.pending.size, 1);
    return new Response('delete response body');
  }});
  assert.equal(timers.pending.size, 0);

  let headerBodyCancelled = false;
  await assert.rejects(downloadDriveImageObject(auth, 'too-large-header', {
    maxBytes: 2,
    send: async () => ({ok: true, status: 200, headers: new Headers({'Content-Length': '3'}),
      body: {async cancel() { headerBodyCancelled = true; }}}),
  }), /预期大小/);
  assert.equal(headerBodyCancelled, true);
  assert.equal(timers.pending.size, 0);

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.close();
    },
  });
  await assert.rejects(downloadDriveImageObject(auth, 'too-large-stream', {
    maxBytes: 2,
    send: async () => ({ok: true, status: 200, headers: new Headers(), body: stream}),
  }), /预期大小/);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(timers.cancelled, [1, 2, 3, 4]);
});

test('an untrusted upload session URL cannot receive data or the Drive token', async t => {
  const timers = installFallbackTimers(t);
  const largeBlob = new Blob(['MLHENC01', new Uint8Array(5_000_001)]);
  let requests = 0;
  await assert.rejects(uploadDriveBackup(auth, largeBlob, {send: async (href, request) => {
    checkRequest(href, request);
    assert.equal(++requests, 1);
    return new Response(null, {headers: {Location: 'https://www.googleapis.com.imposter.example' + uploadPath + '?upload_id=bad'}});
  }}), /未返回可用的大文件上传地址/);
  assert.equal(requests, 1);
  assert.equal(timers.pending.size, 0);
  assert.deepEqual(timers.cancelled, [1]);
});

test('a missing cross-origin chunk offset falls back without finalizing the first version', async () => {
  const blob = new Blob(['MLHENC01', new Uint8Array(8 * 1024 * 1024)]);
  let metadata;
  let sessions = 0;
  const uploads = [];
  await uploadDriveBackup(auth, blob, {send: async (href, request) => {
    const url = checkRequest(href, request);
    if (request.method === 'POST') {
      metadata = JSON.parse(request.body);
      return new Response(null, {headers: {Location: origin + uploadPath + '?upload_id=session-' + ++sessions}});
    }
    uploads.push(url.searchParams.get('upload_id'));
    if (uploads.length === 1) {
      assert(request.body.size < blob.size);
      return new Response(null, {headers: {'Content-Length': '0'}});
    }
    assert.equal(request.body, blob);
    assert.equal(request.headers['Content-Range'], undefined);
    return Response.json({id: 'new-version', ...metadata, size: String(blob.size), createdTime: createTime});
  }});
  assert.deepEqual(uploads, ['session-1', 'session-2']);
});

test('an interrupted chunk queries the same session and retries from the server offset', async () => {
  const eightMiB = 8 * 1024 * 1024;
  const blob = new Blob(['MLHENC01', new Uint8Array(eightMiB - 7)]);
  let metadata;
  const ranges = [];
  const result = await uploadDriveBackup(auth, blob, {send: async (href, request) => {
    const url = checkRequest(href, request);
    if (request.method === 'POST') {
      metadata = JSON.parse(request.body);
      return new Response(null, {headers: {Location: origin + uploadPath + '?upload_id=same-session'}});
    }
    assert.equal(url.searchParams.get('upload_id'), 'same-session');
    ranges.push(request.headers['Content-Range']);
    if (ranges.length === 2) throw new TypeError('Connection lost during upload');
    if (ranges.length < 4) {
      return new Response(null, {headers: {Range: `bytes=0-${eightMiB - 1}`, 'X-Http-Status-Code-Override': '308'}});
    }
    return Response.json({id: 'restored', ...metadata, size: String(blob.size), createdTime: createTime});
  }});
  const finalRange = `bytes ${eightMiB}-${eightMiB}/${blob.size}`;
  assert.deepEqual(ranges, [`bytes 0-${eightMiB - 1}/${blob.size}`, finalRange, `bytes */${blob.size}`, finalRange]);
  assert.equal(result.id, 'restored');
});

test('download enforces the backup size limit and expiration blocks requests', async () => {
  await assert.rejects(downloadDriveBackup(auth, 'back-up', {send: async () => new Response('bytes', {
    headers: {'Content-Length': String(maxDriveBackupBytes + 1)},
  })}), /下载上限/);
  await assert.rejects(listDriveBackups({token: 'inactive', expires: 0}, {
    send: () => assert.fail('should not send an expired token'),
  }), {status: 401});
});

test('unencrypted local history is rejected before any upload request', async () => {
  await assert.rejects(uploadDriveBackup(auth, new Blob(['MLHIST01', 'plain history']), {
    send: () => assert.fail('should not send an unencrypted archive'),
  }), /请先加密历史备份/);
});
