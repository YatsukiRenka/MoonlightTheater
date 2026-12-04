import { t } from './i18n.mjs';
import { setLiveRegionText } from './live-region.mjs';

export function bindFieldCommit(field, { commit, getSavedValue, readValue = () => field.value, onUnchanged }) {
  if (!field) return;
  const toggle = field.type === 'checkbox' || field.type === 'radio';
  const valueOf = toggle ? () => field.checked : readValue;
  let previousValue = valueOf();
  let pending;

  function commitValue() {
    if (field.disabled || (field.type === 'radio' && !field.checked)) return;
    const value = valueOf();
    if (pending && Object.is(value, pending.value)) return;
    if (Object.is(value, getSavedValue ? getSavedValue() : previousValue)) return onUnchanged?.(value);
    previousValue = value;
    const result = commit(value);
    if (!result?.then) return result;

    const request = { value };
    pending = request;
    return Promise.resolve(result).finally(() => {
      if (pending === request) pending = undefined;
    });
  }

  if (toggle || field.tagName === 'SELECT') {
    field.onchange = commitValue;
  } else {
    field.onblur = commitValue;
    field.onkeydown = event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      return commitValue();
    };
  }
}

function announceSave(message, field) {
  const region = field.closest?.('dialog')?.querySelector('[data-setting-save-announcement]')
    ?? field.ownerDocument?.getElementById('settingSavePolite');
  if (region) setLiveRegionText(region, message, { repeat: true });
}

function selectTrigger(field) {
  const sibling = field.nextElementSibling;
  return field.tagName === 'SELECT' && sibling?.classList.contains('fs-trigger') ? sibling : null;
}

export function createSaveFeedback({ announce = announceSave } = {}) {
  const timers = new WeakMap();

  function markerFor(field) {
    return field.id ? field.ownerDocument?.getElementById(`${field.id}Saved`) : null;
  }

  function hide(field) {
    clearTimeout(timers.get(field));
    timers.delete(field);
    field.classList?.remove('setting-saved');
    selectTrigger(field)?.classList.remove('setting-saved');
    markerFor(field)?.classList.remove('setting-save-visible');
  }

  function clear(field) {
    if (!field) return;
    hide(field);
    field.removeAttribute('aria-invalid');
    selectTrigger(field)?.removeAttribute('aria-invalid');
  }

  function invalid(field) {
    if (!field) return;
    hide(field);
    field.setAttribute('aria-invalid', 'true');
    selectTrigger(field)?.setAttribute('aria-invalid', 'true');
  }

  function saved(field) {
    if (!field) return;
    clear(field);
    field.classList?.add('setting-saved');
    selectTrigger(field)?.classList.add('setting-saved');
    markerFor(field)?.classList.add('setting-save-visible');
    announce(t('已保存'), field);
    timers.set(field, setTimeout(() => hide(field), 2000));
  }

  return { saved, invalid, clear };
}
