import {t} from '../ui/i18n.mjs';

function abortError(signal) {
  const reason = signal?.reason;
  if (reason?.name === 'AbortError') return reason;
  const error = new Error('The operation was aborted', reason ? {cause: reason} : undefined);
  error.name = 'AbortError';
  return error;
}

export function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (isResponseTimeout(signal.reason, signal)) throw new Error(t('读取接口响应超时。'), {cause: signal.reason});
  throw abortError(signal);
}

export function combineAbortSignals(signals, nativeCombine = globalThis.AbortSignal?.any) {
  const active = signals.filter(Boolean);
  if (!active.length) return {signal: undefined, dispose() {}};
  if (active.length === 1) return {signal: active[0], dispose() {}};
  if (typeof nativeCombine === 'function') return {signal: nativeCombine(active), dispose() {}};

  const controller = new AbortController();
  const listeners = [];
  const relay = source => {
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  for (const source of active) {
    if (source.aborted) {
      relay(source);
      break;
    }
    const listener = () => relay(source);
    source.addEventListener('abort', listener, {once: true});
    listeners.push([source, listener]);
    if (source.aborted) {
      relay(source);
      break;
    }
  }
  return {
    signal: controller.signal,
    dispose() {
      for (const [source, listener] of listeners) source.removeEventListener('abort', listener);
      listeners.length = 0;
    },
  };
}

export function isResponseTimeout(error, signal) {
  return error?.name === 'TimeoutError' || signal?.reason?.name === 'TimeoutError';
}

export async function readResponseChunk(reader, signal) {
  throwIfAborted(signal);
  if (!signal) {
    try {
      return await reader.read();
    } catch (error) {
      const message = isResponseTimeout(error) ? t('读取接口响应超时。') : t('读取接口响应时连接中断。');
      throw new Error(message, {cause: error});
    }
  }

  let abortListener;
  const pendingRead = reader.read();
  const aborted = new Promise((_, reject) => {
    abortListener = () => {
      reader.cancel(signal.reason).catch(() => {});
      reject(signal.reason || abortError(signal));
    };
    signal.addEventListener('abort', abortListener, {once: true});
    if (signal.aborted) abortListener();
  });
  try {
    return await Promise.race([pendingRead, aborted]);
  } catch (error) {
    if (isResponseTimeout(error, signal)) throw new Error(t('读取接口响应超时。'), {cause: error});
    if (signal.aborted) throw abortError(signal);
    const message = t('读取接口响应时连接中断。');
    throw new Error(message, {cause: error});
  } finally {
    signal.removeEventListener('abort', abortListener);
  }
}

// Parse SSE lines incrementally so a preview can be shown before the final image.
export async function readImageStream(request, onEvent, maxBytes) {
  const {response, signal} = request;
  let reader;
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data = [];
  let bytes = 0;

  function dispatch() {
    if (!data.length) return;
    const payload = data.join('\n');
    data = [];
    if (payload !== '[DONE]') {
      let item;
      try {
        item = JSON.parse(payload);
      } catch {
        item = null;
      }
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(t('接口返回了无效的流式生图数据。'));
      }
      onEvent(item.type || event, item);
    }
    event = '';
  }

  try {
    if (!response.body) throw new Error(t('接口未返回流式数据。'));
    reader = response.body.getReader();

    for (;;) {
      const {value, done} = await readResponseChunk(reader, signal);
      bytes += value?.byteLength ?? 0;
      if (bytes > maxBytes) throw new Error(t('流式生图数据超过浏览器处理上限。'));
      buffer += decoder.decode(value, {stream: !done});
      let start = 0;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n', start)) {
        const line = buffer.slice(start, end).replace(/\r$/, '');
        start = end + 1;
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        else if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (!line) dispatch();
      }
      buffer = buffer.slice(start);
      if (done) {
        if (buffer.startsWith('data:')) data.push(buffer.slice(5).trim());
        dispatch();
        break;
      }
    }
  } finally {
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    request.dispose?.();
  }
}
