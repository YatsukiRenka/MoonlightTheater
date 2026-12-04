import {withArchivedManualMaterials} from '../studio/cast-session.mjs';
import {lang, t} from '../ui/i18n.mjs';
import {createImageShareLink} from './image-share-link.mjs';

const supportedLanguageFallback = ['zh', 'en', 'ja'];

function isRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function languageOptions(languages) {
  if (Array.isArray(languages)) return languages;
  if (isRecord(languages)) return Object.keys(languages);
  return supportedLanguageFallback;
}

function findSharedCast(record, history) {
  if (typeof record?.castId !== 'string' || !Array.isArray(history)) return undefined;
  return history.find(candidate => String(candidate?.id ?? '') === record.castId);
}

function referencedManualMaterials(selection, rows, manualMaterials, archivedManualMaterials, profile) {
  const resolved = withArchivedManualMaterials(
    manualMaterials ?? {},
    archivedManualMaterials ?? {},
    selection,
    rows,
    profile,
  );
  const materialEntries = [];

  for (const [row, id] of Object.entries(selection)) {
    if (typeof id !== 'string' || !id.startsWith('manual-')) continue;
    const entry = resolved[row]?.find(material => material?.id === id);
    if (entry?.manual !== true || typeof entry.zh !== 'string' || typeof entry.en !== 'string') continue;
    const shared = {id, zh: entry.zh, en: entry.en, manual: true};
    if (typeof entry.ja === 'string') shared.ja = entry.ja;
    materialEntries.push([row, [shared]]);
  }

  return Object.fromEntries(materialEntries);
}

export function buildImageSharePayload(record, context = {}, imageSize) {
  const snapshot = record?.castSnapshot;
  if (!isRecord(snapshot?.selection)) return null;

  const profile = context.profile;
  const selection = Object.fromEntries(Object.entries(snapshot.selection));
  const historyCast = findSharedCast(record, context.history);
  const profileVersion = typeof historyCast?.profileVersion === 'string'
    ? historyCast.profileVersion : String(profile?.profileVersion ?? '');
  const algorithmVersion = Number.isSafeInteger(historyCast?.algorithmVersion)
    ? historyCast.algorithmVersion
    : Number.isSafeInteger(profile?.algorithmVersion) ? profile.algorithmVersion : 1;
  const availableLanguages = languageOptions(context.languages);
  const language = availableLanguages.includes(record.language) ? record.language
    : availableLanguages.includes(lang) ? lang : availableLanguages[0] ?? 'zh';

  const cast = {
    seed: snapshot.seed,
    selection,
    language,
    prompt: typeof record.prompt === 'string' ? record.prompt : '',
    profileVersion,
    algorithmVersion,
  };
  const rows = Object.keys(selection);
  const materials = referencedManualMaterials(selection, rows,
    context.manualMaterials, context.archivedManualMaterials, profile);
  const payload = {v: 1, cast};
  if (Object.keys(materials).length) payload.materials = materials;

  const size = typeof imageSize === 'string' ? imageSize
    : typeof record.imageSize === 'string' ? record.imageSize
      : typeof record.options?.size === 'string' ? record.options.size : undefined;
  if (typeof record.model === 'string' && record.model
      && typeof size === 'string' && size) payload.image = {model: record.model, size};
  return payload;
}

export function imageShareCapabilities(navigatorObject, ClipboardItemConstructor, file) {
  let systemShare = false;
  try {
    systemShare = Boolean(file && navigatorObject?.canShare?.({files: [file]}) === true);
  } catch {}

  let imageClipboard = false;
  try {
    imageClipboard = typeof ClipboardItemConstructor === 'function'
      && typeof ClipboardItemConstructor.supports === 'function'
      && ClipboardItemConstructor.supports('image/png')
      && typeof navigatorObject?.clipboard?.write === 'function';
  } catch {}

  return {systemShare, imageClipboard};
}

function blobToPng(blob, doc) {
  if (blob.type === 'image/png') return Promise.resolve(blob);

  const bitmapFactory = doc.defaultView?.createImageBitmap ?? globalThis.createImageBitmap;
  const canvas = doc.createElement('canvas');
  if (typeof bitmapFactory === 'function') {
    return bitmapFactory(blob).then(bitmap => {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas is unavailable.');
      context.drawImage(bitmap, 0, 0);
      bitmap.close?.();
      return new Promise((resolve, reject) => {
        canvas.toBlob(result => result ? resolve(result) : reject(new Error('PNG conversion failed.')), 'image/png');
      });
    });
  }

  const ImageConstructor = doc.defaultView?.Image ?? globalThis.Image;
  const URLObject = doc.defaultView?.URL ?? globalThis.URL;
  if (typeof ImageConstructor !== 'function' || !URLObject?.createObjectURL) {
    return Promise.reject(new Error('PNG conversion is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const image = new ImageConstructor();
    const source = URLObject.createObjectURL(blob);
    image.onload = () => {
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) {
        URLObject.revokeObjectURL(source);
        reject(new Error('Canvas is unavailable.'));
        return;
      }
      context.drawImage(image, 0, 0);
      URLObject.revokeObjectURL(source);
      canvas.toBlob(result => result ? resolve(result) : reject(new Error('PNG conversion failed.')), 'image/png');
    };
    image.onerror = () => {
      URLObject.revokeObjectURL(source);
      reject(new Error('PNG conversion failed.'));
    };
    image.src = source;
  });
}

function requireElement(doc, id) {
  const element = doc.getElementById(id);
  if (!element) throw new TypeError('Missing image share dialog element: ' + id);
  return element;
}

export function createImageShareDialog({
  document: doc = globalThis.document,
  getContext = () => ({}),
  getLocation = () => doc.defaultView?.location ?? globalThis.location,
} = {}) {
  if (!doc?.getElementById) throw new TypeError('Image share dialog requires a document.');

  const dialog = requireElement(doc, 'imageShareDialog');
  const title = requireElement(doc, 'imageShareTitle');
  const closeButton = requireElement(doc, 'closeImageShare');
  const preview = requireElement(doc, 'imageSharePreview');
  const note = requireElement(doc, 'imageShareNote');
  const previewNote = requireElement(doc, 'imageSharePreviewNote');
  const linkSection = requireElement(doc, 'imageShareLinkSection');
  const linkField = requireElement(doc, 'imageShareLink');
  const copyLinkButton = requireElement(doc, 'copyImageShareLink');
  const systemShareButton = requireElement(doc, 'shareImageSystem');
  const copyImageButton = requireElement(doc, 'copyImageBinary');
  const status = requireElement(doc, 'imageShareStatus');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  const navigatorObject = () => doc.defaultView?.navigator ?? globalThis.navigator;
  const URLObject = () => doc.defaultView?.URL ?? globalThis.URL;
  let requestId = 0;
  let previewURL;
  let file;
  let link = '';
  let imageBlob;
  let preparing = false;
  let pendingPreparations = 0;
  let resultError;
  let actionStatus;
  let currentRecord;
  let currentPreviewSize;
  let activeOwner;
  let linkPending = false;

  function showStatus(key, params) {
    actionStatus = key ? {key, params} : undefined;
    renderStatus();
  }

  function renderStatus() {
    const message = actionStatus ? t(actionStatus.key, actionStatus.params)
      : resultError === 'too-large' ? t('内容过长，无法生成分享链接。')
        : resultError ? t('分享失败') : preparing ? t('正在准备分享…') : '';
    status.textContent = message;
    status.hidden = !message;
  }

  function clearPreparedImage() {
    if (previewURL) URLObject()?.revokeObjectURL?.(previewURL);
    previewURL = undefined;
    imageBlob = undefined;
    file = undefined;
  }

  function reset() {
    requestId++;
    preparing = false;
    pendingPreparations = 0;
    resultError = undefined;
    actionStatus = '';
    link = '';
    currentRecord = undefined;
    currentPreviewSize = undefined;
    linkPending = false;
    linkField.value = '';
    linkSection.hidden = true;
    systemShareButton.hidden = true;
    copyImageButton.hidden = true;
    previewNote.hidden = true;
    previewNote.textContent = '';
    status.textContent = '';
    status.hidden = true;
    copyLinkButton.hidden = true;
    preview.hidden = true;
    preview.removeAttribute('src');
    clearPreparedImage();
  }

  function closeForOwner(owner) {
    if (owner !== undefined && owner !== activeOwner) return false;
    activeOwner = undefined;
    reset();
    if (dialog.open) dialog.close();
    return true;
  }

  async function prepareLink(record, imageSize, currentRequest) {
    if (!isRecord(record?.castSnapshot?.selection)) return;
    try {
      const payload = buildImageSharePayload(record, getContext(), imageSize);
      if (!payload) return;
      const created = await createImageShareLink(payload, getLocation());
      if (currentRequest !== requestId) return;
      link = created;
      linkField.value = link;
      linkSection.hidden = false;
      copyLinkButton.hidden = false;
    } catch (error) {
      if (currentRequest !== requestId) return;
      resultError = error?.code === 'too-large' ? 'too-large' : 'share';
      renderStatus();
    } finally {
      if (currentRequest === requestId) {
        linkPending = false;
        if (file && !systemShareButton.hidden) systemShareButton.disabled = false;
      }
      finishPreparation(currentRequest);
    }
  }

  async function prepareImage(getImage, currentRequest) {
    try {
      const result = await getImage?.();
      if (currentRequest !== requestId) return;
      const blob = result?.blob;
      if (!(blob instanceof Blob)) throw new Error('Image is unavailable.');

      imageBlob = blob;
      const URLApi = URLObject();
      previewURL = URLApi.createObjectURL(blob);
      preview.src = previewURL;
      preview.hidden = false;
      preview.alt = t('分享图片');
      if (result.isPreview) {
        const dimensions = {width: result.width, height: result.height};
        if (dimensions.width > 0 && dimensions.height > 0) showPreviewNote(dimensions);
        else {
          preview.addEventListener('load', () => {
            if (currentRequest !== requestId || !result.isPreview) return;
            showPreviewNote({width: preview.naturalWidth, height: preview.naturalHeight});
          }, {once: true});
        }
      }

      const fileName = result.name || 'moonlight-image.png';
      const FileConstructor = doc.defaultView?.File ?? globalThis.File;
      if (typeof FileConstructor !== 'function') throw new Error('File sharing is unavailable.');
      file = new FileConstructor([blob], fileName, {type: blob.type});
      const ClipboardItemConstructor = doc.defaultView?.ClipboardItem ?? globalThis.ClipboardItem;
      const capabilities = imageShareCapabilities(navigatorObject(), ClipboardItemConstructor, file);
      systemShareButton.hidden = !capabilities.systemShare;
      systemShareButton.disabled = linkPending;
      copyImageButton.hidden = !capabilities.imageClipboard;
    } catch {
      if (currentRequest !== requestId) return;
      resultError = resultError ?? 'share';
      systemShareButton.hidden = true;
      copyImageButton.hidden = true;
      renderStatus();
    } finally {
      finishPreparation(currentRequest);
    }
  }

  function finishPreparation(currentRequest) {
    if (currentRequest !== requestId) return;
    pendingPreparations = Math.max(0, pendingPreparations - 1);
    preparing = pendingPreparations > 0;
    renderStatus();
  }

  function showPreviewNote(dimensions) {
    if (!(dimensions.width > 0 && dimensions.height > 0)) return;
    currentPreviewSize = dimensions;
    previewNote.textContent = t('将分享预览图（{w} × {h}）。', {
      w: dimensions.width, h: dimensions.height,
    });
    previewNote.hidden = false;
  }

  function handleCopyLink() {
    if (!link) return;
    const activeRequest = requestId;
    const clipboard = navigatorObject()?.clipboard;
    try {
      Promise.resolve(clipboard.writeText(link)).then(() => {
        if (activeRequest !== requestId) return;
        showStatus('链接已复制');
      }).catch(() => {
        if (activeRequest !== requestId) return;
        linkField.focus();
        linkField.select();
        showStatus('请手动复制链接。');
      });
    } catch {
      linkField.focus();
      linkField.select();
      showStatus('请手动复制链接。');
    }
  }

  function handleSystemShare() {
    if (!file || systemShareButton.disabled) return;
    const activeRequest = requestId;
    const navigator = navigatorObject();
    if (typeof navigator?.share !== 'function') return;
    const details = {
      files: [file],
      title: t('月光剧场'),
      text: link ? t('分享这张图') + ' ' + link : t('分享图片'),
    };
    if (link) details.url = link;
    try {
      Promise.resolve(navigator.share(details)).catch(error => {
        if (error?.name !== 'AbortError' && activeRequest === requestId) showStatus('分享失败');
      });
    } catch (error) {
      if (activeRequest === requestId && error?.name !== 'AbortError') showStatus('分享失败');
    }
  }

  function handleCopyImage() {
    if (!imageBlob) return;
    const activeRequest = requestId;
    const navigator = navigatorObject();
    const ClipboardItemConstructor = doc.defaultView?.ClipboardItem ?? globalThis.ClipboardItem;
    if (typeof ClipboardItemConstructor !== 'function') return;
    try {
      const png = blobToPng(imageBlob, doc);
      const item = new ClipboardItemConstructor({'image/png': png});
      Promise.resolve(navigator.clipboard.write([item])).then(() => {
        if (activeRequest !== requestId) return;
        showStatus('图片已复制');
      }).catch(() => {
        if (activeRequest === requestId) showStatus('复制失败');
      });
    } catch {
      if (activeRequest === requestId) showStatus('复制失败');
    }
  }

  closeButton.addEventListener('click', () => closeForOwner());
  copyLinkButton.addEventListener('click', handleCopyLink);
  systemShareButton.addEventListener('click', handleSystemShare);
  copyImageButton.addEventListener('click', handleCopyImage);
  linkField.addEventListener('focus', () => linkField.select());
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    closeForOwner();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    activeOwner = undefined;
    reset();
  });

  function open({record, getImage, imageSize, owner} = {}) {
    if (!record || typeof getImage !== 'function') return false;
    reset();
    activeOwner = owner;
    const currentRequest = requestId;
    preparing = true;
    currentRecord = record;
    const hasSelection = isRecord(record.castSnapshot?.selection);
    pendingPreparations = hasSelection ? 2 : 1;
    linkPending = hasSelection;
    title.textContent = t('分享这张图');
    note.textContent = hasSelection
      ? t('链接包含角色设定和提示词，不含图片、API 密钥和参考图。')
      : t('这张图没有角色设定，只能分享图片。');
    linkSection.hidden = true;
    systemShareButton.textContent = t('系统分享');
    systemShareButton.disabled = hasSelection;
    copyImageButton.textContent = t('复制图片');
    copyLinkButton.textContent = t('复制链接');
    preview.hidden = true;
    preview.removeAttribute('src');
    preview.alt = t('分享图片');
    if (!dialog.open) dialog.showModal();
    renderStatus();

    if (hasSelection) void prepareLink(record, imageSize, currentRequest);
    void prepareImage(getImage, currentRequest);
    return true;
  }

  function refreshLanguage() {
    if (!dialog.open) return;
    title.textContent = t('分享这张图');
    closeButton.setAttribute('aria-label', t('关闭'));
    if (currentRecord) {
      note.textContent = isRecord(currentRecord.castSnapshot?.selection)
        ? t('链接包含角色设定和提示词，不含图片、API 密钥和参考图。')
        : t('这张图没有角色设定，只能分享图片。');
    }
    if (currentPreviewSize) {
      previewNote.textContent = t('将分享预览图（{w} × {h}）。', {
        w: currentPreviewSize.width, h: currentPreviewSize.height,
      });
    }
    copyLinkButton.textContent = t('复制链接');
    systemShareButton.textContent = t('系统分享');
    copyImageButton.textContent = t('复制图片');
    preview.alt = t('分享图片');
    renderStatus();
  }

  return {
    open,
    close(owner) { return closeForOwner(owner); },
    refreshLanguage,
  };
}
