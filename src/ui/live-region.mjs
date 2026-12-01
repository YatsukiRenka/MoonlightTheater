const pendingUpdates = new WeakMap();
const repeatedMessages = new WeakMap();

export function setLiveRegionText(element, message, {repeat = false} = {}) {
  const pending = pendingUpdates.get(element);
  if (pending !== undefined) {
    clearTimeout(pending);
    pendingUpdates.delete(element);
  }

  if (!repeat) {
    if (element.textContent !== message) element.textContent = message;
    return;
  }

  const previous = repeatedMessages.get(element);
  repeatedMessages.set(element, message);
  if (!message) {
    if (element.textContent !== message) element.textContent = message;
    return;
  }
  if (previous !== message && element.textContent !== message) {
    element.textContent = message;
    return;
  }

  element.textContent = '';
  const timer = setTimeout(() => {
    if (pendingUpdates.get(element) !== timer) return;
    pendingUpdates.delete(element);
    element.textContent = message;
  }, 100);
  pendingUpdates.set(element, timer);
}
