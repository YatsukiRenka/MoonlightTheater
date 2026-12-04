import {getAnalyticsEnabled, isAnalyticsPrivacyBlocked, setAnalyticsEnabled} from '../analytics.mjs';
import {t} from './i18n.mjs';
import {bindFieldCommit, createSaveFeedback} from './settings-save.mjs';

export function mountAnalyticsSettings({checkbox, description, blockedNote, status}, {
  getEnabled = getAnalyticsEnabled, isPrivacyBlocked = isAnalyticsPrivacyBlocked, setEnabled = setAnalyticsEnabled,
} = {}) {
  const feedback = createSaveFeedback();
  let savedValue;
  let saveFailed = false;

  function refresh() {
    const blocked = isPrivacyBlocked();
    if (!saveFailed) savedValue = getEnabled();
    if (blocked || !saveFailed) checkbox.checked = !blocked && savedValue;
    checkbox.disabled = blocked;
    blockedNote.hidden = !blocked;
    checkbox.setAttribute('aria-describedby', blocked ? `${description.id} ${blockedNote.id}` : description.id);
    status.textContent = saveFailed ? t('保存失败，请重试。') : '';
    status.hidden = !saveFailed;
  }

  refresh();
  bindFieldCommit(checkbox, {
    getSavedValue() {
      if (!saveFailed) savedValue = getEnabled();
      return savedValue;
    },
    onUnchanged(value) {
      if (!saveFailed) return;
      setEnabled(value, {persist: false});
      saveFailed = false;
      feedback.clear(checkbox);
      refresh();
    },
    commit(value) {
      if (isPrivacyBlocked()) return refresh();
      try {
        setEnabled(value, {throwOnStorageError: true});
        saveFailed = false;
        feedback.saved(checkbox);
      } catch {
        saveFailed = true;
        feedback.invalid(checkbox);
      }
      refresh();
    },
  });
  return refresh;
}
