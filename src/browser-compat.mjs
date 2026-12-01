export function createTimeoutSignal(timeout, {
  nativeTimeout = globalThis.AbortSignal?.timeout,
  schedule = setTimeout,
  cancel = clearTimeout,
} = {}) {
  if (typeof nativeTimeout === 'function') {
    return {signal: nativeTimeout.call(globalThis.AbortSignal, timeout), dispose() {}};
  }

  const controller = new AbortController();
  let timer = schedule(() => {
    timer = undefined;
    const reason = new Error('The operation timed out');
    reason.name = 'TimeoutError';
    controller.abort(reason);
  }, timeout);

  return {
    signal: controller.signal,
    dispose() {
      if (timer === undefined) return;
      cancel(timer);
      timer = undefined;
    },
  };
}
