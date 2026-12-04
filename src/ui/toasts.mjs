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
  const active = new Set();
  doc.addEventListener?.('visibilitychange', () => {
    for (const toast of active) {
      if (doc.visibilityState === 'hidden') toast.pause();
      else toast.restart();
    }
  });

  function notify(message, tone, action) {
    const messageText = typeof message === 'function' ? message : () => message;
    const initial = messageText();
    if (!initial) return;
    const policy = toastPolicy(tone);
    const duplicate = [...active].find(toast =>
      toast.tone === policy.tone && toast.text.textContent === initial && toast.href === action?.href);
    if (duplicate) {
      duplicate.restart();
      return;
    }

    const toast = doc.createElement('div');
    toast.className = 'toast';
    toast.dataset.tone = policy.tone;
    const symbol = doc.createElement('span');
    symbol.innerHTML = icon(policy.icon);
    const text = doc.createElement('span');
    text.textContent = initial;
    let content = text;
    let actionLink;
    if (action) {
      content = doc.createElement('div');
      content.className = 'toast-action-content';
      actionLink = doc.createElement('a');
      actionLink.className = 'pill';
      actionLink.href = action.href;
      actionLink.textContent = action.label();
      content.append(text, actionLink);
    }
    const dismiss = doc.createElement('button');
    dismiss.className = 'icon-btn';
    dismiss.type = 'button';
    dismiss.setAttribute('aria-label', t('关闭通知'));
    dismiss.innerHTML = icon('x');
    toast.append(symbol, content, dismiss);
    stack.append(toast);

    const announcement = doc.createElement('div');
    announcement.textContent = initial;
    liveRegions[policy.live].append(announcement);
    const refresh = () => {
      const next = messageText();
      if (text.textContent !== next) text.textContent = announcement.textContent = next;
      if (actionLink) actionLink.textContent = action.label();
      dismiss.setAttribute('aria-label', t('关闭通知'));
    };
    let timer = null;
    let closing = false;
    function pause() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    }
    function restart() {
      pause();
      if (!policy.persistent && !closing && doc.visibilityState !== 'hidden' &&
        !toast.matches(':hover, :focus-within')) {
        timer = setTimeout(() => close(true), dismissDelay);
      }
    }
    function close(fromTimeout = false) {
      if (closing) return;
      if (fromTimeout && doc.visibilityState === 'hidden') {
        pause();
        return;
      }
      closing = true;
      active.delete(activeToast);
      pause();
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
    const activeToast = {tone: policy.tone, text, href: action?.href, pause, restart, refresh};
    active.add(activeToast);
    dismiss.addEventListener('click', () => close());
    actionLink?.addEventListener('click', () => queueMicrotask(() => close()));
    if (policy.persistent) return;

    restart();
    toast.addEventListener('pointerenter', pause);
    toast.addEventListener('pointerleave', restart);
    toast.addEventListener('focusin', pause);
    toast.addEventListener('focusout', () => queueMicrotask(restart));
  }
  notify.refreshLanguage = () => {
    for (const toast of active) toast.refresh();
  };
  return notify;
}
