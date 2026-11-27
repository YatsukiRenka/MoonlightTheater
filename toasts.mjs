import {icon} from './icons.mjs';
import {t} from './i18n.mjs';

const toneIcons = {info: 'info', success: 'check', warning: 'warning', error: 'warning'};
const dismissDelay = 5000;

export function toastPolicy(tone) {
  const known = Object.hasOwn(toneIcons, tone) ? tone : 'info';
  const persistent = known === 'error';
  return {tone: known, icon: toneIcons[known], persistent, live: persistent ? 'assertive' : 'polite'};
}

export function mountToasts(stack, liveRegions) {
  const doc = stack.ownerDocument;
  const updates = new Set();
  function notify(message, tone) {
    const messageText = typeof message === 'function' ? message : () => message;
    const initial = messageText();
    if (!initial) return;
    const policy = toastPolicy(tone);
    const toast = doc.createElement('div');
    toast.className = 'toast';
    toast.dataset.tone = policy.tone;
    const symbol = doc.createElement('span');
    symbol.innerHTML = icon(policy.icon);
    const text = doc.createElement('span');
    text.textContent = initial;
    const dismiss = doc.createElement('button');
    dismiss.className = 'icon-btn';
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', t('关闭通知'));
    dismiss.innerHTML = icon('x');
    toast.append(symbol, text, dismiss);
    stack.append(toast);

    const announcement = doc.createElement('div');
    announcement.textContent = initial;
    liveRegions[policy.live].append(announcement);
    const refresh = () => {
      const next = messageText();
      if (text.textContent !== next) text.textContent = announcement.textContent = next;
      dismiss.setAttribute('aria-label', t('关闭通知'));
    };
    updates.add(refresh);
    let timer;
    let closing = false;
    function close() {
      if (closing) return;
      closing = true;
      updates.delete(refresh);
      clearTimeout(timer);
      if (toast.contains(doc.activeElement)) {
        const sibling = toast.nextElementSibling ?? toast.previousElementSibling;
        (sibling?.querySelector('button') ?? stack)?.focus({preventScroll: true});
      }
      toast.classList.add('is-closing');
      announcement.remove();
      const animation = toast.getAnimations?.().find(entry => entry.animationName === 'toast-out');
      if (animation) animation.finished.then(() => toast.remove(), () => toast.remove());
      else toast.remove();
    }
    dismiss.addEventListener('click', close);
    if (policy.persistent) return;

    function resume() {
      clearTimeout(timer);
      if (!closing && !toast.matches(':hover, :focus-within')) timer = setTimeout(close, dismissDelay);
    }
    timer = setTimeout(close, dismissDelay);
    toast.addEventListener('pointerenter', () => clearTimeout(timer));
    toast.addEventListener('pointerleave', resume);
    toast.addEventListener('focusin', () => clearTimeout(timer));
    toast.addEventListener('focusout', () => queueMicrotask(resume));
  }
  notify.refreshLanguage = () => {
    for (const refresh of updates) refresh();
  };
  return notify;
}
