import {getAnalyticsEnabled, isAnalyticsPrivacyBlocked, setAnalyticsEnabled} from '../analytics.mjs';

export function mountAnalyticsSettings({checkbox, description, blockedNote}, {
  getEnabled = getAnalyticsEnabled, isPrivacyBlocked = isAnalyticsPrivacyBlocked, setEnabled = setAnalyticsEnabled,
} = {}) {
  function refresh() {
    const blocked = isPrivacyBlocked();
    checkbox.checked = !blocked && getEnabled();
    checkbox.disabled = blocked;
    blockedNote.hidden = !blocked;
    checkbox.setAttribute('aria-describedby', blocked ? `${description.id} ${blockedNote.id}` : description.id);
  }

  checkbox.addEventListener('change', () => {
    if (!isPrivacyBlocked()) setEnabled(checkbox.checked);
    refresh();
  });
  refresh();
  return refresh;
}
