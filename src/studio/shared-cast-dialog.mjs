import {decodeImageShareFragment} from '../images/image-share-link.mjs';
import {languages, t} from '../ui/i18n.mjs';

export function mountSharedCastDialog({dialog, seed, rows, prompt, image, accept, cancel,
  getRowKeys, describeSelection, onAccept, onInvalid}) {
  let payload;
  let revision = 0;

  function refreshLanguage() {
    if (!payload) return;
    const cast = payload.cast;
    seed.textContent = t('种子：{seed}', {seed: cast.seed});
    const summaries = describeSelection(cast.selection).slice(0, 8).map(({label, value}) => {
      const line = dialog.ownerDocument.createElement('li');
      line.textContent = t('{setting}：{value}', {setting: label, value: value ?? t('当前设计库中没有这一项')});
      return line;
    });
    rows.replaceChildren(...summaries);
    rows.hidden = !summaries.length;
    prompt.textContent = Array.from(cast.prompt).slice(0, 240).join('');
    prompt.lang = cast.language;
    prompt.hidden = !cast.prompt;
    image.hidden = !payload.image;
    image.textContent = payload.image ? t('原图由 {model} 生成 · {size}', payload.image) : '';
  }

  function dismiss() {
    payload = undefined;
    dialog.close();
  }

  cancel.addEventListener('click', dismiss);
  dialog.addEventListener('close', () => {
    if (!dialog.open) {
      payload = undefined;
      rows.replaceChildren();
      seed.textContent = prompt.textContent = image.textContent = '';
    }
  });
  accept.addEventListener('click', () => {
    if (!payload) return;
    const imported = payload;
    dismiss();
    const rowKeys = new Set(getRowKeys());
    if (Object.keys(imported.cast.selection).every(key => rowKeys.has(key))) onAccept(imported);
    else onInvalid();
  });

  return {
    async receive(fragment) {
      const current = ++revision;
      if (dialog.open) dismiss();
      try {
        const incoming = await decodeImageShareFragment(fragment, {rowKeys: getRowKeys(), languages});
        if (current !== revision) return;
        payload = incoming;
      } catch {
        if (current === revision) onInvalid();
        return;
      }
      refreshLanguage();
      dialog.showModal();
      // Focus lands on 取消 at the end; keep the heading in view.
      dialog.scrollTop = 0;
    },
    refreshLanguage,
  };
}
