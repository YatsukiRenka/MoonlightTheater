import {t} from './ui/i18n.mjs';

export const modelStorageKey = 'yue-atelier-v1';
export const unreadableLibraryKey = 'yue-atelier-unreadable-library';

export function readStartupModel(storage) {
  const raw = storage.getItem(modelStorageKey);
  if (raw === null) return {};
  const model = JSON.parse(raw);
  if (model?.schemaVersion !== 1) throw new TypeError('Unsupported stored model');
  return model;
}

export function downloadJSON(name, raw, doc = document) {
  const link = doc.createElement('a');
  const url = URL.createObjectURL(new Blob([raw], {type: 'application/json'}));
  link.href = url;
  link.download = name;
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}

export function createUnreadableLibraryRecovery(storage) {
  let pending;
  let recovered = false;

  function beforeModelWrite() {
    if (pending === undefined) return false;
    storage.setItem(unreadableLibraryKey, pending);
    pending = undefined;
    return true;
  }

  function read() {
    try { return storage.getItem(unreadableLibraryKey); }
    catch { return null; }
  }

  return {
    preserve(profile) {
      recovered = true;
      pending = JSON.stringify(profile);
      // Keep the original model in storage if its recovery copy cannot be saved.
      try { beforeModelWrite(); } catch {}
    },
    beforeModelWrite,
    read,
    exportJSON(doc) {
      const raw = read();
      if (raw !== null) downloadJSON('moonlight-theater-unreadable-library.json', raw, doc);
    },
    remove() { storage.removeItem(unreadableLibraryKey); },
    notify(notify) {
      if (!recovered) return;
      recovered = false;
      if (pending !== undefined) {
        notify(() => t('已临时改用官方设计库。浏览器无法另存无法读取的设计库，原数据仍在本地。'), 'error');
      } else {
        notify(() => t('已保存的设计库无法读取，已改用官方设计库。原设计库已另存，可在设计库页面导出。'), 'error');
      }
    },
  };
}

export function mountBootRecovery(dialog, actions, {language, browser, getStorage}) {
  const doc = dialog.ownerDocument;
  const text = key => t(key, undefined, language);
  const status = doc.createElement('p');
  status.setAttribute('role', 'alert');
  status.hidden = true;

  function addAction(label, run) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'pill';
    button.textContent = text(label);
    button.addEventListener('click', () => {
      status.hidden = true;
      try { run(); }
      catch {
        status.textContent = text('操作失败，请重试。');
        status.hidden = false;
      }
    });
    actions.append(button);
  }

  addAction('导出已保存的数据', () => {
    const raw = getStorage().getItem(modelStorageKey);
    if (raw !== null) downloadJSON('moonlight-theater-saved-data.json', raw, doc);
    else {
      status.textContent = text('没有可导出的已保存数据。');
      status.hidden = false;
    }
  });
  addAction('重置本地数据并重新开始', () => {
    if (!browser.confirm(text('重置将删除当前角色、角色与提示词历史、设计库修改、创作偏好及图像评价。图像历史文件和 API 接口设置会保留。确定重置吗？'))) return;
    getStorage().removeItem(modelStorageKey);
    browser.location.reload();
  });

  dialog.append(status);
}
