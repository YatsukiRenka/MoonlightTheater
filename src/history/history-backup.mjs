import {archiveIsEncrypted, createHistoryArchive, decryptHistoryArchive, encryptHistoryArchive, readHistoryArchive} from './history-archive.mjs';
import {authorizeDrive, downloadDriveBackup, listDriveBackups, uploadDriveBackup} from '../cloud/drive-history.mjs';
import {formatImageCapacity, historyLimitRanges, minimumImageCapacity, parseImageCapacityInput, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';
import {mergeImageHistory, pruneImageHistory, readImageHistory} from '../images/image-history.mjs';
import {readImageHistoryMarkers, restoreImageHistoryMarkers, withImageHistoryDeletionLock} from '../images/image-storage.mjs';
import {validatePromptBackup} from './prompt-history.mjs';
import {isSafeHistoryImage} from '../images/image-file.mjs';
import {loadGoogleOAuth, validGoogleClientId} from '../cloud/google-oauth.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {setLiveRegionText} from '../ui/live-region.mjs';
import {t} from '../ui/i18n.mjs';

const driveClientKey = 'moonlight-history-drive-client';
const driveModeKey = 'moonlight-history-drive-client-mode';
const extension = '.mlhistory';
const formatSize = bytes => (Number(bytes) / 1_000_000).toFixed(1) + ' MB';

async function chooseSaveFile(filename) {
  if (typeof window.showSaveFilePicker !== 'function') return null;
  try {
    return await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{description: t('月光剧场历史备份'), accept: {'application/octet-stream': [extension]}}],
    });
  } catch (error) {
    if (error.name === 'SecurityError') return null;
    throw error;
  }
}

async function saveBackup(blob, filename, destination) {
  if (destination) {
    const stream = await destination.createWritable();
    try {
      await stream.write(blob);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    return;
  }
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function initializeHistoryBackup({readPrompts, mergePrompts, applyPromptLimit, refreshHistory, cloud,
  readDeletionMarkers = readImageHistoryMarkers, clearDeletionMarkers = restoreImageHistoryMarkers,
  mergeImages = mergeImageHistory, readImages = readImageHistory,
  withDeletionLock = withImageHistoryDeletionLock,
  loadOAuth = loadGoogleOAuth}) {
  const byId = id => document.getElementById(id);
  const exportButton = byId('exportHistory');
  const importButton = byId('importHistory');
  const historyFile = byId('historyFile');
  const fileStatus = byId('historyFileStatus');
  const historyHeading = byId('historyHeading');
  historyHeading.tabIndex = -1;
  const backupHeading = byId('historyBackupHeading');
  const limitsForm = byId('historyLimits');
  const limitsStatus = byId('historyLimitStatus');
  const imageCapacityInput = limitsForm.elements.namedItem('imageCapacity');
  const imageUnitInput = limitsForm.elements.namedItem('imageUnit');
  const limitsSubmit = limitsForm.querySelector('button[type="submit"]');
  const connect = byId('connectDrive');
  const connectLabel = connect.querySelector('[data-drive-login-label]');
  const connectSpinner = connect.querySelector('.drive-login-spinner');
  const disconnect = byId('disconnectDrive');
  const loginHelp = byId('driveLoginHelp');
  const loginStatus = byId('driveLoginStatus');
  const advanced = byId('driveAdvanced');
  const useCustomClient = byId('driveUseCustomClient');
  const customFields = byId('driveCustomClientFields');
  const clientId = byId('driveClientId');
  const driveActions = byId('driveHistoryActions');
  const backupList = byId('driveBackupList');
  const drivePassword = byId('drivePassphrase');
  const driveStatus = byId('driveHistoryStatus');
  const restore = byId('restoreFromDrive');
  const cloudEnabled = byId('cloudGalleryEnabled');
  const cloudInterval = byId('cloudGalleryInterval');
  const cloudSchedule = byId('cloudGallerySchedule');
  const galleryPassword = byId('cloudGalleryPassword');
  const galleryConfirm = byId('cloudGalleryConfirm');
  const cloudUnlock = byId('unlockCloudGallery');
  const cloudRestore = byId('restoreCloudGallery');
  const cloudOptimize = byId('optimizeCloudGallery');
  const restoreRemovedImages = byId('restoreRemovedCloudImages');
  const importDialog = byId('historyImportDialog');
  const importForm = byId('historyImportForm');
  const importPassword = byId('importHistoryPassphrase');
  const importStatus = byId('historyImportStatus');
  const importClose = byId('closeHistoryImport');
  const importSubmit = importForm.querySelector('button[type="submit"]');
  const busyControls = [exportButton, importButton, limitsSubmit, driveActions, cloudEnabled, cloudInterval,
    cloudUnlock, cloudRestore, cloudOptimize, restoreRemovedImages, importSubmit];
  let pendingFile;
  let busy = false;
  let auth;
  let expiryTimer;
  let syncTimer;
  let googleLogin = 'idle';
  let displayedCapacity;
  let importFocusRestorePending = false;
  let busyFocusTarget;
  let busyFocusLandingTarget;
  let displayedBackups = [];
  let removedHereCount = 0;
  let removedCountRead = 0;
  const statusEntries = new Map();

  const configuredClientId = document.querySelector('meta[name="moonlight-drive-client-id"]')?.content;
  const hostedClientId = validGoogleClientId(configuredClientId) ? configuredClientId : '';
  let savedMode;
  byId('driveOAuthOrigin').value = location.origin;
  try {
    clientId.value = localStorage.getItem(driveClientKey) || '';
    savedMode = localStorage.getItem(driveModeKey);
  } catch {}
  useCustomClient.checked = !hostedClientId || savedMode === 'custom'
    || (!savedMode && validGoogleClientId(clientId.value));
  advanced.open = useCustomClient.checked;
  for (const [key, {min, max}] of Object.entries(historyLimitRanges)) {
    Object.assign(limitsForm.elements.namedItem(key), {min, max});
  }

  function status(element, message, error = false, repeat = false) {
    const entry = {message, error};
    statusEntries.set(element, entry);
    const text = typeof message === 'function' ? message() : message;
    element.setAttribute('aria-live', error ? 'assertive' : 'polite');
    setLiveRegionText(element, text, {repeat: repeat || error});
    element.classList.toggle('history-backup-error', error);
  }

  function busyFocusLanding(element) {
    if (importDialog.open) return importPassword;
    if (element === exportButton || element === importButton) return historyHeading;
    return backupHeading;
  }

  function moveFocusBeforeDisable(element, fallback) {
    const active = document.activeElement;
    if (active !== element && !element.contains?.(active)) return;
    const landing = fallback ?? busyFocusLanding(element);
    if (busy) {
      busyFocusTarget = active;
      busyFocusLandingTarget = landing;
    }
    landing?.focus({preventScroll: true});
  }

  function setDisabled(element, disabled, fallback) {
    if (disabled && !element.disabled) moveFocusBeforeDisable(element, fallback);
    element.disabled = disabled;
  }

  function setBusy(element, busyState) {
    if (busyState) element.setAttribute('aria-busy', 'true');
    else element.removeAttribute('aria-busy');
  }

  function restoreBusyFocus() {
    const target = busyFocusTarget;
    const landing = busyFocusLandingTarget;
    busyFocusTarget = undefined;
    busyFocusLandingTarget = undefined;
    if (!target || target.isConnected === false || document.activeElement !== landing || target.disabled) return;
    target.focus({preventScroll: true});
  }

  function updateCapacityMinimum() {
    imageCapacityInput.min = String(minimumImageCapacity(imageUnitInput.value));
  }

  function selectedClientId() {
    const value = useCustomClient.checked ? clientId.value.trim() : hostedClientId;
    return validGoogleClientId(value) ? value : '';
  }

  function render() {
    importDialog.closedBy = busy ? 'none' : 'closerequest';
    // Mark the controls busy so sibling live regions can still announce progress.
    for (const element of busyControls) setBusy(element, busy);
    const connected = Boolean(auth && auth.expires > Date.now());
    byId('driveHistoryState').textContent = connected ? t('已连接') : t('未连接');
    byId('driveHistoryState').classList.toggle('resource-ready', connected);
    const canConnect = Boolean(selectedClientId());
    setDisabled(connect, busy || !canConnect || googleLogin === 'loading');
    const connectText = googleLogin === 'loading' ? t('正在加载 Google 登录…')
      : connected ? t('切换 Google 账号') : googleLogin === 'failed' ? t('重试加载 Google 登录') : t('使用 Google 登录');
    if (connectLabel) connectLabel.textContent = connectText;
    else connect.textContent = connectText;
    if (connectSpinner) connectSpinner.hidden = googleLogin !== 'loading';
    setBusy(connect, busy || googleLogin === 'loading');
    loginHelp.textContent = !hostedClientId && !canConnect ? t('此站点尚未配置 Google 登录。可在高级设置使用自己的 OAuth 客户端。')
      : !canConnect ? t('请填写有效的 Web 应用 Client ID，或切回使用站点的 Google 登录。')
      : googleLogin === 'loading' || connected ? '' : useCustomClient.checked ? t('当前使用你自己的 Google OAuth 客户端。') : '';
    loginHelp.hidden = !loginHelp.textContent;
    setDisabled(disconnect, busy);
    if (!connected && !disconnect.hidden && document.activeElement === disconnect) connect.focus({preventScroll: true});
    disconnect.hidden = !connected;
    setDisabled(useCustomClient, busy || googleLogin === 'loading' || !hostedClientId);
    customFields.hidden = !useCustomClient.checked;
    setDisabled(clientId, busy || googleLogin === 'loading');
    setDisabled(driveActions, busy || !connected);
    setDisabled(restore, !backupList.value, backupList);
    setDisabled(cloudEnabled, busy);
    setDisabled(cloudInterval, busy || !cloud.enabled, busy ? undefined : cloudEnabled);
    cloudSchedule.textContent = cloud.enabled && connected && cloud.interval * 60_000 >= auth.expires - Date.now()
      ? t('间隔超过当前授权剩余时间。可手动同步，或缩短间隔。授权到期后需重新连接并解锁。')
      : t('定时同步在本次 Drive 授权有效时运行。授权到期后需重新连接并解锁。');
    setDisabled(galleryPassword, busy || !connected || cloud.ready);
    setDisabled(galleryConfirm, busy || !connected || cloud.ready);
    setDisabled(cloudUnlock, busy || !connected);
    cloudUnlock.textContent = cloud.ready ? t('锁定云图库') : t('解锁云图库');
    setDisabled(cloudRestore, busy || !cloud.ready);
    setDisabled(cloudOptimize, busy || !cloud.ready);
    if (removedHereCount === 0) moveFocusBeforeDisable(restoreRemovedImages);
    restoreRemovedImages.hidden = removedHereCount === 0;
    restoreRemovedImages.textContent = t('从云端恢复已在本地删除的图像记录（{n} 组）', {n: removedHereCount});
    setDisabled(restoreRemovedImages, busy || removedHereCount === 0);
    for (const button of [exportButton, importButton, importSubmit, importClose, limitsSubmit]) setDisabled(button, busy);
  }

  async function refreshRemovedCount() {
    const read = ++removedCountRead;
    try {
      const markers = await readDeletionMarkers();
      if (read !== removedCountRead) return removedHereCount;
      removedHereCount = markers.length;
    } catch (error) {
      if (read !== removedCountRead) return removedHereCount;
      status(driveStatus, () => localizeAppError(error), true);
    }
    render();
    return removedHereCount;
  }

  function renderLimits(syncInputs = false) {
    const limits = readHistoryLimits();
    const capacity = formatImageCapacity(limits);
    if (syncInputs) {
      for (const key of Object.keys(historyLimitRanges)) {
        limitsForm.elements.namedItem(key).value = limits[key];
      }
      imageCapacityInput.value = capacity.imageCapacity;
      imageUnitInput.value = capacity.imageUnit;
      displayedCapacity = limits;
    }
    updateCapacityMinimum();
    byId('promptHistoryLimit').textContent = limits.promptCount ? t('本地最多保留最近 {n} 条提示词', {n: limits.promptCount}) : t('已暂停保存提示词历史');
    byId('imageHistoryLimit').textContent = limits.imageCount
      ? t(capacity.approximate ? '本地最多保留最近 {n} 批图片，总计约 {size}' : '本地最多保留最近 {n} 批图片，总计 {size}', {n: limits.imageCount, size: capacity.imageCapacity + ' ' + capacity.imageUnit})
      : t('已暂停保存生图历史');
  }

  async function run(element, action) {
    if (busy) return;
    busy = true;
    status(element, () => t('正在处理…'));
    render();
    try {
      const message = await action();
      status(element, message || '', false, true);
    } catch (error) {
      if ((element === driveStatus || element === loginStatus)
        && (error.status === 401 || (auth && auth.expires <= Date.now()))) disconnectDrive();
      status(element, () => error.name === 'AbortError' ? '' : localizeAppError(error), error.name !== 'AbortError');
    } finally {
      busy = false;
      render();
      if (importFocusRestorePending) {
        importFocusRestorePending = false;
        importButton.focus();
        busyFocusTarget = undefined;
      } else restoreBusyFocus();
    }
  }

  async function makeArchive() {
    const images = await readImageHistory();
    const prompts = readPrompts(images);
    return createHistoryArchive({prompts, images});
  }

  async function mergeArchive(blob) {
    const {prompts, images} = await readHistoryArchive(blob);
    const validPrompts = validatePromptBackup(prompts);
    for (const record of images) {
      const validImages = await Promise.all(record.images.map(isSafeHistoryImage));
      if (!validImages.every(Boolean)) throw new Error(t('备份包含无效或不安全的图像文件。'));
    }
    try {
      const imageResult = await withDeletionLock(async () => {
        const result = await mergeImages(images);
        if (images.length) await clearDeletionMarkers(images.map(record => record.id));
        return result;
      });
      try {
        const promptResult = await mergePrompts(validPrompts, await readImages());
        const skipped = imageResult.duplicates + promptResult.skipped + promptResult.duplicates;
        const removed = imageResult.removed + promptResult.removed;
        return () => [
          imageResult.skippedFrames && t('已略过 {n} 张图片。', {n: imageResult.skippedFrames}),
          t('已导入 {prompts} 条提示词、{images} 张图片。', {prompts: promptResult.added, images: imageResult.addedFrames}),
          skipped && t('已略过 {n} 项重复或超限记录。', {n: skipped}),
          removed && t('已依照本地上限清理 {n} 项较旧记录。', {n: removed}),
        ].filter(Boolean).map(message => message.trim()).join(' ');
      } catch (error) {
        if (imageResult.added || imageResult.removed) throw new Error(t('生图已处理，提示词导入失败。'), {cause: error});
        throw error;
      }
    } finally {
      refreshHistory();
      await refreshRemovedCount();
    }
  }

  exportButton.onclick = () => run(fileStatus, async () => {
    const filename = 'moonlight-history-' + new Date().toLocaleDateString('sv-SE') + extension;
    const destination = await chooseSaveFile(filename);
    const archive = await makeArchive();
    await saveBackup(archive, filename, destination);
    return () => t(t('已导出历史备份（{size}）。'), {size: formatSize(archive.size)});
  });
  importButton.onclick = () => {
    importFocusRestorePending = false;
    historyFile.click();
  };
  historyFile.onchange = () => {
    const file = historyFile.files[0];
    historyFile.value = '';
    if (!file) return;
    void run(fileStatus, async () => {
      if (await archiveIsEncrypted(file)) {
        pendingFile = file;
        importPassword.value = '';
        status(importStatus, '');
        importDialog.showModal();
        importPassword.focus();
        return '';
      }
      return mergeArchive(file);
    });
  };
  importClose.onclick = () => importDialog.close();
  importDialog.oncancel = event => { if (busy) event.preventDefault(); };
  importDialog.onclose = () => {
    pendingFile = undefined;
    importPassword.value = '';
    if (busy) importFocusRestorePending = true;
    else importButton.focus();
  };
  importForm.onsubmit = event => {
    event.preventDefault();
    if (!pendingFile || !importPassword.value) return;
    const password = importPassword.value;
    importPassword.value = '';
    void run(importStatus, async () => {
      const result = await mergeArchive(await decryptHistoryArchive(pendingFile, password));
      importDialog.close();
      status(fileStatus, result, false, true);
      return '';
    });
  };

  limitsForm.onsubmit = event => {
    event.preventDefault();
    const next = Object.fromEntries(Object.keys(historyLimitRanges)
      .map(key => [key, limitsForm.elements.namedItem(key).valueAsNumber]));
    const previous = readHistoryLimits();
    const capacity = parseImageCapacityInput({
      imageCapacity: imageCapacityInput.valueAsNumber,
      imageUnit: imageUnitInput.value,
    }, displayedCapacity);
    if ((next.promptCount < previous.promptCount || next.imageCount < previous.imageCount || capacity?.imageBytes < previous.imageBytes)
      && !window.confirm(t('调低上限可能清理较旧的本地历史。要保存吗？'))) return;
    void run(limitsStatus, async () => {
      const saved = saveHistoryLimits({...next, ...capacity});
      renderLimits(true);
      let images;
      let promptsRemoved;
      try {
        try {
          images = await pruneImageHistory(saved);
        } catch (error) {
          await applyPromptLimit(saved.promptCount);
          throw new Error(t('上限已保存，生图历史暂时无法整理。'), {cause: error});
        }
        promptsRemoved = await applyPromptLimit(saved.promptCount, await readImageHistory());
      } finally {
        refreshHistory();
      }
      return () => t('已保存保留设置。') + (promptsRemoved || images.removed
        ? t('清理了 {prompts} 条提示词、{images} 批生图。', {prompts: promptsRemoved, images: images.removed}) : '');
    });
  };

  imageUnitInput.onchange = updateCapacityMinimum;

  function showBackups(backups) {
    displayedBackups = backups;
    const selected = backupList.value;
    const placeholder = new Option(backups.length ? t('选择要恢复的备份') : t('暂无备份'), '');
    placeholder.disabled = backups.length > 0;
    backupList.replaceChildren(placeholder, ...backups.map(backup => {
      const date = new Date(backup.createdTime);
      const name = Number.isFinite(date.getTime()) ? date.toLocaleString(document.documentElement.lang) : backup.name;
      return new Option(name + (backup.size ? ' · ' + formatSize(backup.size) : ''), backup.id);
    }));
    backupList.value = backups.some(item => item.id === selected) ? selected : '';
  }

  function disconnectDrive() {
    auth = undefined;
    clearTimeout(expiryTimer);
    cloud.lock();
    restartSync();
    galleryPassword.value = galleryConfirm.value = '';
    drivePassword.value = '';
    showBackups([]);
    render();
  }

  function rememberDrive(authorization) {
    cloud.lock();
    restartSync();
    auth = authorization;
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => {
      disconnectDrive();
      if (!busy) status(driveStatus, () => t('Drive 授权已过期，请重新连接。'));
    }, Math.max(0, auth.expires - Date.now()));
  }

  useCustomClient.onchange = () => {
    disconnectDrive();
    try { localStorage.setItem(driveModeKey, useCustomClient.checked ? 'custom' : 'hosted'); } catch {}
    if (useCustomClient.checked && !selectedClientId()) clientId.focus();
  };
  clientId.oninput = () => {
    disconnectDrive();
  };
  backupList.onchange = render;
  function connectDrive(id) {
    void run(loginStatus, async () => {
      const authorization = await authorizeDrive(id);
      const backups = await listDriveBackups(authorization);
      rememberDrive(authorization);
      showBackups(backups);
      if (useCustomClient.checked) {
        try { localStorage.setItem(driveClientKey, id); }
        catch { return t('已连接 Google Drive。自定义 Client ID 只在当前页面保留。'); }
      }
      return t('已连接 Google Drive。');
    });
  }
  connect.onclick = () => {
    const id = selectedClientId();
    if (!id || busy || googleLogin === 'loading') return;
    if (globalThis.google?.accounts?.oauth2) {
      googleLogin = 'ready';
      connectDrive(id);
      return;
    }
    googleLogin = 'loading';
    render();
    status(loginStatus, () => t('正在加载 Google 登录…'));
    void loadOAuth().then(() => {
      googleLogin = 'ready';
      if (selectedClientId() !== id || !globalThis.navigator?.userActivation?.isActive) {
        status(loginStatus, () => t('Google 登录已就绪，请再次点击以继续。'), false, true);
        return;
      }
      connectDrive(id);
    }).catch(error => {
      googleLogin = 'failed';
      status(loginStatus, () => localizeAppError(error), true);
    }).finally(render);
  };
  disconnect.onclick = () => {
    disconnectDrive();
    status(driveStatus, () => t('已断开当前页面的 Drive 连接。'));
  };
  byId('refreshDriveBackups').onclick = () => run(driveStatus, async () => {
    showBackups(await listDriveBackups(auth));
    return () => t('已刷新备份列表。');
  });
  byId('backupToDrive').onclick = () => run(driveStatus, async () => {
    const password = drivePassword.value;
    if (password.length < 8) throw new Error(t('请填写至少 8 个字符的备份口令。'));
    drivePassword.value = '';
    const authorization = auth;
    const encrypted = await encryptHistoryArchive(await makeArchive(), password);
    await uploadDriveBackup(authorization, encrypted, {
      onProgress(done, total) {
        const percent = Math.round(100 * done / total);
        status(driveStatus, () => t(t('正在上传加密备份 · {n}%'), {n: percent}));
      },
    });
    try { showBackups(await listDriveBackups(authorization)); }
    catch { return () => t('已备份到 Google Drive。备份列表暂时无法刷新。'); }
    return () => t(t('已备份到 Google Drive（{size}）。'), {size: formatSize(encrypted.size)});
  });
  restore.onclick = () => run(driveStatus, async () => {
    const password = drivePassword.value;
    if (!password) throw new Error(t('请输入所选备份的解密口令。'));
    drivePassword.value = '';
    const encrypted = await downloadDriveBackup(auth, backupList.value);
    return mergeArchive(await decryptHistoryArchive(encrypted, password));
  });

  async function syncCloud() {
    const result = await cloud.restore((completed, total) => {
      status(driveStatus, () => t(t('正在同步缩略图 · {done} / {total}'), {done: completed, total}));
    });
    if (result.added || result.removed) refreshHistory();
    return () => [
      t('已同步 {n} 批缩略图。', {n: result.added}).trim(),
      result.limited && t('已按本机上限保留原图，剩余缩略图可待有空间时同步。').trim(),
      result.removed && t('移除了 {n} 批已有云端备份的本地缓存。', {n: result.removed}),
      result.unavailable && t('有 {n} 批暂不可恢复。', {n: result.unavailable}).trim(),
    ].filter(Boolean).join(' ');
  }

  restoreRemovedImages.onclick = () => run(driveStatus, async () => {
    let restoredIds = [];
    try {
      restoredIds = await withDeletionLock(() => clearDeletionMarkers());
    } finally {
      refreshHistory();
      await refreshRemovedCount();
    }
    return restoredIds.length
      ? t('已清除本地删除标记。图像记录将在下次同步时重新出现。')
      : t('没有可重新显示的云端图像记录。');
  });

  function restartSync() {
    clearInterval(syncTimer);
    if (cloud.enabled && cloud.ready) {
      syncTimer = setInterval(() => {
        if (cloud.enabled) void run(driveStatus, syncCloud);
      }, cloud.interval * 60_000);
    }
  }

  cloudEnabled.checked = cloud.enabled;
  cloudInterval.value = cloud.interval;
  cloud.onSettingsChange(() => {
    cloudEnabled.checked = cloud.enabled;
    cloudInterval.value = cloud.interval;
    restartSync();
    render();
    void refreshRemovedCount();
  });
  async function configureCloud(change) {
    try {
      await cloud.configure(change);
    } catch (error) {
      cloudEnabled.checked = cloud.enabled;
      cloudInterval.value = cloud.interval;
      status(driveStatus, () => localizeAppError(error), true);
    }
    render();
  }
  cloudEnabled.onchange = () => void configureCloud({enabled: cloudEnabled.checked});
  cloudInterval.onchange = () => void configureCloud({interval: cloudInterval.valueAsNumber});
  cloudUnlock.onclick = () => run(driveStatus, async () => {
    if (cloud.ready) {
      cloud.lock();
      restartSync();
      return t('云图库已锁定。');
    }
    const passphrase = galleryPassword.value;
    if (passphrase.length < 8) throw new Error(t('请输入至少 8 个字符的云图库口令。'));
    const confirmation = galleryConfirm.value;
    galleryPassword.value = galleryConfirm.value = '';
    const authorization = auth;
    await cloud.unlock(authorization, passphrase, confirmation);
    if (auth !== authorization) {
      cloud.lock();
      throw new Error(t('Drive 授权已过期，请重新连接。'));
    }
    restartSync();
    const synced = cloud.enabled ? await syncCloud() : null;
    return () => t('云图库已解锁。') + (synced ? synced() : '');
  });
  cloudRestore.onclick = () => run(driveStatus, syncCloud);
  cloudOptimize.onclick = () => {
    if (!window.confirm(t('原图上传并校验成功后，本地历史将只保留缩略图。要继续吗？'))) return;
    void run(driveStatus, async () => {
      const result = await cloud.optimize((completed, total) => {
        status(driveStatus, () => t(t('正在验证云端原图 · {done} / {total}'), {done: completed, total}));
      }).finally(refreshHistory);
      return () => {
        const messages = [
          result.replaced > 0 && t('已将 {n} 批本地原图替换为缩略图。', {n: result.replaced}),
          result.skippedGrowing > 0 && t('{n} 批仍可重试补全，已跳过。', {n: result.skippedGrowing}),
        ].filter(Boolean);
        return messages.length ? messages.join(' ')
          : t('已将 {n} 批本地原图替换为缩略图。', {n: result.replaced});
      };
    });
  };

  renderLimits(true);
  showBackups([]);
  render();
  void refreshRemovedCount();
  window.addEventListener('storage', () => renderLimits());

  return {
    refreshRemovedCount,
    refreshLanguage() {
      renderLimits();
      showBackups(displayedBackups);
      render();
      for (const [element, entry] of statusEntries) {
        const message = typeof entry.message === 'function' ? entry.message() : entry.message;
        element.setAttribute('aria-live', entry.error ? 'assertive' : 'polite');
        element.classList.toggle('history-backup-error', entry.error);
        setLiveRegionText(element, message);
      }
    },
  };
}
