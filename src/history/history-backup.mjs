import {archiveIsEncrypted, createHistoryArchive, decryptHistoryArchive, encryptHistoryArchive, readHistoryArchive} from './history-archive.mjs';
import {authorizeDrive, deleteDriveBackup, downloadDriveBackup, listDriveBackups, readDriveAccount, uploadDriveBackup} from '../cloud/drive-history.mjs';
import {createDriveRenewal} from '../cloud/drive-renewal.mjs';
import {validateCloudGalleryAuthorization} from '../cloud/cloud-image-store.mjs';
import {clearDriveSession, readDriveSession, saveDriveSession} from '../cloud/drive-session.mjs';
import {formatImageCapacity, historyLimitRanges, minimumImageCapacity, parseImageCapacityInput, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';
import {mergeImageHistory, pruneImageHistory, readImageHistory} from '../images/image-history.mjs';
import {readImageHistoryMarkers, restoreImageHistoryMarkers, withImageHistoryDeletionLock} from '../images/image-storage.mjs';
import {validatePromptBackup} from './prompt-history.mjs';
import {isSafeHistoryImage} from '../images/image-file.mjs';
import {canRequestGoogleToken, isGoogleTokenRequestBusy, loadGoogleOAuth, onGoogleTokenIdle, validGoogleClientId} from '../cloud/google-oauth.mjs';
import {localizeAppError} from '../app-errors.mjs';
import {setLiveRegionText} from '../ui/live-region.mjs';
import {bindFieldCommit, createSaveFeedback} from '../ui/settings-save.mjs';
import {t} from '../ui/i18n.mjs';

const driveClientKey = 'moonlight-history-drive-client';
const driveModeKey = 'moonlight-history-drive-client-mode';
const driveConnectedKey = 'moonlight-history-drive-connected';
const driveKeepKey = 'moonlight-history-drive-keep';
const extension = '.mlhistory';
const formatSize = bytes => (Number(bytes) / 1_000_000).toFixed(1) + ' MB';

function backupBytes(backup) {
  const size = Number(backup.size);
  return backup.size != null && Number.isFinite(size) && size >= 0 ? size : null;
}

function formatBackupSize(bytes) {
  const inGigabytes = bytes >= 1_000_000_000;
  return new Intl.NumberFormat(document.documentElement.lang || undefined, {
    style: 'unit', unit: inGigabytes ? 'gigabyte' : 'megabyte', unitDisplay: 'short',
    maximumFractionDigits: bytes < 100_000 ? 6 : 1,
  }).format(bytes / (inGigabytes ? 1_000_000_000 : 1_000_000));
}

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
  historySyncButton, setHistoryCloudSyncEnabled = () => {}, drainCloudUploads = async () => {},
  discardCloudUploadRetries = () => {}, notify = () => {},
  readDeletionMarkers = readImageHistoryMarkers, clearDeletionMarkers = restoreImageHistoryMarkers,
  mergeImages = mergeImageHistory, readImages = readImageHistory, pruneImages = pruneImageHistory,
  withDeletionLock = withImageHistoryDeletionLock,
  authorizeDriveClient = authorizeDrive, readDriveBackups = listDriveBackups, readAccount = readDriveAccount,
  validateGallery = validateCloudGalleryAuthorization,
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
  const limitFields = new Map([...Object.keys(historyLimitRanges), 'imageCapacity', 'imageUnit']
    .map(key => [key, limitsForm.elements.namedItem(key)]));
  const displayedLimitValues = new Map();
  const saveFeedback = createSaveFeedback();
  const connect = byId('connectDrive');
  const connectLabel = connect.querySelector('[data-drive-login-label]');
  const connectSpinner = connect.querySelector('.drive-login-spinner');
  const disconnect = byId('disconnectDrive');
  const keepDrive = byId('driveKeepSignIn');
  const loginHelp = byId('driveLoginHelp');
  const loginStatus = byId('driveLoginStatus');
  const advanced = byId('driveAdvanced');
  const useCustomClient = byId('driveUseCustomClient');
  const customFields = byId('driveCustomClientFields');
  const clientId = byId('driveClientId');
  const driveActions = byId('driveHistoryActions');
  const backupListRegion = byId('driveBackupListRegion');
  const backupTable = byId('driveBackupTable');
  const backupList = byId('driveBackupList');
  const backupSummary = byId('driveBackupSummary');
  const backupEmpty = byId('driveBackupEmpty');
  const drivePassword = byId('drivePassphrase');
  const driveStatus = byId('driveHistoryStatus');
  const restore = byId('restoreFromDrive');
  const deleteBackups = byId('deleteDriveBackups');
  const deletionDialog = byId('driveBackupDeletionDialog');
  const deletionItems = byId('driveBackupDeletionItems');
  const deletionAllWarning = byId('driveBackupDeletionAllWarning');
  const deletionConfirm = byId('confirmDriveBackupDeletion');
  const deletionCancel = byId('cancelDriveBackupDeletion');
  const cloudEnabled = byId('cloudGalleryEnabled');
  const cloudInterval = byId('cloudGalleryInterval');
  const cloudSchedule = byId('cloudGallerySchedule');
  const galleryPassword = byId('cloudGalleryPassword');
  const galleryConfirm = byId('cloudGalleryConfirm');
  const galleryRemember = byId('cloudGalleryRemember');
  const cloudUnlock = byId('unlockCloudGallery');
  const cloudRestore = byId('restoreCloudGallery');
  const cloudSyncButtons = [cloudRestore, historySyncButton].filter(Boolean).map(button => ({
    button,
    label: button.querySelector('[data-cloud-sync-label]') ?? button,
    spinner: button.querySelector('[data-cloud-sync-spinner]'),
  }));
  const cloudOptimize = byId('optimizeCloudGallery');
  const restoreRemovedImages = byId('restoreRemovedCloudImages');
  const importDialog = byId('historyImportDialog');
  const importForm = byId('historyImportForm');
  const importPassword = byId('importHistoryPassphrase');
  const importStatus = byId('historyImportStatus');
  const importClose = byId('closeHistoryImport');
  const importSubmit = importForm.querySelector('button[type="submit"]');
  const busyControls = [exportButton, importButton, driveActions, cloudEnabled, cloudInterval,
    galleryRemember, cloudUnlock, cloudOptimize, restoreRemovedImages, importSubmit];
  let pendingFile;
  let busy = false;
  let auth;
  let expiryTimer;
  let syncTimer;
  let syncPending = false;
  let syncingNow = false;
  let stopSyncForRenewal;
  let mergingCloud = false;
  let lastCloudSync;
  let googleLogin = 'idle';
  let manualSignIn = false;
  let driveSignInVersion = 0;
  let chooseAccountOnNextSignIn = false;
  let keepSignIn = false;
  let drivePaused = false;
  let renewalArmed = false;
  let restoreAfterRenewal = false;
  const pendingDriveRequests = [];
  let driveIdentity;
  let retentionCleanup = Promise.resolve();
  let importFocusRestorePending = false;
  let busyFocusTarget;
  let busyFocusLandingTarget;
  let displayedBackups = [];
  let latestBackupListRequest;
  const selectedBackups = new Set();
  const backupCheckboxes = new Map();
  let backupSelectionAnchor;
  let pendingBackupDeletion;
  let removedHereCount = 0;
  let removedCountRead = 0;
  let rememberChoice = 0;
  let rememberGallery = false;
  let rememberOnUnlock = false;
  let manualUnlockAuth;
  const statusEntries = new Map();

  const configuredClientId = document.querySelector('meta[name="moonlight-drive-client-id"]')?.content;
  const hostedClientId = validGoogleClientId(configuredClientId) ? configuredClientId : '';
  let driveSessionStorage;
  try { driveSessionStorage = globalThis.sessionStorage; } catch {}
  let savedMode;
  let savedClientId = '';
  byId('driveOAuthOrigin').value = location.origin;
  try {
    savedClientId = localStorage.getItem(driveClientKey)?.trim() || '';
    savedMode = localStorage.getItem(driveModeKey);
    keepSignIn = localStorage.getItem(driveKeepKey) === '1';
  } catch {}
  clientId.value = savedClientId;
  keepDrive.checked = keepSignIn;
  let customClient = !hostedClientId || savedMode === 'custom'
    || (!savedMode && validGoogleClientId(savedClientId));
  useCustomClient.checked = customClient;
  advanced.open = useCustomClient.checked;
  for (const [key, {min, max}] of Object.entries(historyLimitRanges)) {
    Object.assign(limitsForm.elements.namedItem(key), {min, max});
  }

  const renewal = createDriveRenewal({
    document,
    isEnabled: () => keepSignIn,
    isConnected: () => Boolean(auth),
    isManualSignIn: () => manualSignIn || googleLogin === 'loading',
    shouldHandleGesture({target}) {
      if (target?.closest?.('a[href="#historyBackup"]') ||
        cloudSyncButtons.some(({button}) => button === target || button.contains?.(target))) return false;
      const label = target?.closest?.('label');
      return ![connect, disconnect, keepDrive, useCustomClient, clientId].some(control =>
        !control.disabled && (control === target || control.contains?.(target) || label?.contains(control)));
    },
    canRequest: authorization => (driveAvailable() || Boolean(authorization.accountId)) && canRequestGoogleToken(),
    isTokenRequestBusy: isGoogleTokenRequestBusy,
    onManualAuthorizationIdle: onGoogleTokenIdle,
    prepare: () => loadOAuth(),
    requestToken: (options, authorization) => authorizeDriveClient(authorization.clientId, {...options, renewal: true}),
    onRenewed: useRenewedAuthorization,
    onWaiting() {
      stopSyncForRenewal?.();
      if (!driveAvailable()) pauseDrive();
    },
    onExpired: expireDrive,
  });

  function status(element, message, error = false, repeat = false) {
    const entry = {message, error};
    statusEntries.set(element, entry);
    paintStatus(element, entry, repeat || error);
  }

  function clearSettingError(field, area) {
    if (field.getAttribute('aria-invalid') !== 'true') return;
    saveFeedback.clear(field);
    if (statusEntries.get(area)?.error) status(area, '');
  }

  function settingError(field, area, message) {
    saveFeedback.invalid(field);
    status(area, message, true);
  }

  function paintStatus(element, {message, error} = {message: '', error: false}, repeat = false) {
    if (element === driveStatus && drivePaused) {
      message = () => t('Drive 授权待续期，点击页面任意位置后继续。');
      error = repeat = false;
    }
    const text = typeof message === 'function' ? message() : message;
    element.setAttribute('aria-live', error ? 'assertive' : 'polite');
    setLiveRegionText(element, text, {repeat});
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

  function renderCloudSync() {
    setHistoryCloudSyncEnabled(cloud.enabled);
    const time = lastCloudSync != null && new Date(lastCloudSync).toLocaleTimeString(document.documentElement.lang || undefined, {
      hour: 'numeric', minute: '2-digit',
    });
    const labelText = t(syncingNow ? '正在同步…' : '立即同步');
    for (const {button, label, spinner} of cloudSyncButtons) {
      setDisabled(button, syncingNow, button === historySyncButton ? historyHeading : backupHeading);
      setBusy(button, syncingNow);
      if (spinner) spinner.hidden = !syncingNow;
      label.textContent = labelText;
      if (time) button.title = t('上次同步 {time}', {time});
      else button.removeAttribute('title');
    }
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
    const value = customClient ? savedClientId || hostedClientId : hostedClientId;
    return validGoogleClientId(value) ? value : '';
  }

  function render() {
    importDialog.closedBy = busy ? 'none' : 'closerequest';
    // Mark the controls busy so sibling live regions can still announce progress.
    for (const element of busyControls) setBusy(element, busy);
    const canUseDrive = driveAvailable();
    const connected = canUseDrive || drivePaused;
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
      : googleLogin === 'loading' || connected ? '' : customClient && savedClientId ? t('当前使用你自己的 Google OAuth 客户端。') : '';
    loginHelp.hidden = !loginHelp.textContent;
    setDisabled(disconnect, busy && (!drivePaused || manualSignIn));
    if (!connected && !disconnect.hidden && document.activeElement === disconnect) connect.focus({preventScroll: true});
    disconnect.hidden = !connected;
    setDisabled(useCustomClient, busy || googleLogin === 'loading' || !hostedClientId);
    customFields.hidden = !customClient;
    setDisabled(clientId, busy || googleLogin === 'loading');
    setDisabled(driveActions, busy || !canUseDrive);
    renderBackupSelection();
    setDisabled(deletionConfirm, busy || !canUseDrive, deletionCancel);
    setDisabled(cloudEnabled, busy);
    setDisabled(cloudInterval, busy || !cloud.enabled, busy ? undefined : cloudEnabled);
    cloudSchedule.textContent = keepSignIn
      ? t('定时同步在 Drive 授权有效时运行。已开启保持登录，授权会自动续期。')
      : cloud.enabled && connected && cloud.interval * 60_000 >= auth.expires - Date.now()
      ? t('间隔超过当前授权剩余时间。可手动同步，或缩短间隔。授权到期后重新登录即可继续。')
      : t('定时同步在 Drive 授权有效时运行。授权约 1 小时到期，到期后重新登录即可继续。');
    setDisabled(galleryPassword, busy || !canUseDrive || cloud.ready);
    setDisabled(galleryConfirm, busy || !canUseDrive || cloud.ready);
    setDisabled(galleryRemember, busy);
    setDisabled(cloudUnlock, busy || !connected || (drivePaused && !cloud.ready));
    cloudUnlock.textContent = cloud.ready ? t('锁定云图库') : t('解锁云图库');
    renderCloudSync();
    setDisabled(cloudOptimize, busy || drivePaused || !cloud.ready);
    if (removedHereCount === 0) moveFocusBeforeDisable(restoreRemovedImages);
    restoreRemovedImages.hidden = removedHereCount === 0;
    restoreRemovedImages.textContent = t('从云端恢复已在本地删除的图像记录（{n} 组）', {n: removedHereCount});
    setDisabled(restoreRemovedImages, busy || removedHereCount === 0);
    for (const button of [exportButton, importButton, importSubmit, importClose]) setDisabled(button, busy);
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

  function readLimitInput(key, field) {
    return key === 'imageUnit' ? field.value : field.valueAsNumber;
  }

  function renderLimits(committedKey) {
    const limits = readHistoryLimits();
    const capacity = formatImageCapacity(limits);
    const values = {...limits, ...capacity};
    for (const [key, field] of limitFields) {
      if (key !== committedKey && displayedLimitValues.has(key)
        && !Object.is(readLimitInput(key, field), displayedLimitValues.get(key))) continue;
      const value = String(values[key]);
      if (field.value !== value) field.value = value;
      displayedLimitValues.set(key, readLimitInput(key, field));
    }
    updateCapacityMinimum();
    byId('promptHistoryLimit').textContent = limits.promptCount ? t('本地最多保留最近 {n} 条提示词', {n: limits.promptCount}) : t('已暂停保存提示词历史');
    byId('imageHistoryLimit').textContent = limits.imageCount
      ? t(capacity.approximate ? '本地最多保留最近 {n} 批图片，总计约 {size}' : '本地最多保留最近 {n} 批图片，总计 {size}', {n: limits.imageCount, size: capacity.imageCapacity + ' ' + capacity.imageUnit})
      : t('已暂停保存生图历史');
  }

  async function run(element, action, onResult) {
    if (busy) return;
    const authorization = element === driveStatus ? auth : undefined;
    busy = true;
    status(element, () => t('正在处理…'));
    render();
    try {
      const message = await action();
      if (authorization && !driveIsCurrent(authorization)) return;
      status(element, message || '', false, true);
      if (message) onResult?.(message, 'success');
    } catch (error) {
      if (authorization) reportDriveError(authorization, error);
      else status(element, () => error.name === 'AbortError' ? '' : localizeAppError(error), error.name !== 'AbortError');
      if (error.name !== 'AbortError') onResult?.(() => localizeAppError(error), 'error');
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

  limitsForm.onsubmit = event => event.preventDefault();

  function commitLimit(field, key, value) {
    const capacityField = key === 'imageCapacity' || key === 'imageUnit';
    function editedValues(previous) {
      if (!capacityField) return {[key]: value};
      const formatted = formatImageCapacity(previous);
      const capacity = parseImageCapacityInput({
        imageCapacity: key === 'imageCapacity' ? value : Number(formatted.imageCapacity),
        imageUnit: key === 'imageUnit' ? value : formatted.imageUnit,
      }, previous);
      return {imageCapacity: NaN, ...capacity};
    }
    const range = historyLimitRanges[key];
    const validCount = range && Number.isInteger(value) && value >= range.min && value <= range.max;
    const decreases = (previous, values) => capacityField ? values.imageBytes < previous.imageBytes
      : validCount && value < previous[key];

    let previous = readHistoryLimits();
    let values = editedValues(previous);
    if (decreases(previous, values)) {
      if (!window.confirm(t('调低上限可能清理较旧的本地历史。要保存吗？'))) {
        renderLimits(key);
        saveFeedback.clear(field);
        status(limitsStatus, '');
        return;
      }
      previous = readHistoryLimits();
      values = editedValues(previous);
    }
    const unchanged = capacityField
      ? values.imageBytes === previous.imageBytes && values.imageUnit === previous.imageUnit
      : value === previous[key];
    if (unchanged) {
      renderLimits(key);
      clearSettingError(field, limitsStatus);
      return;
    }
    try {
      saveHistoryLimits({...previous, ...values});
    } catch (error) {
      settingError(field, limitsStatus, () => localizeAppError(error));
      return;
    }

    renderLimits(key);
    status(limitsStatus, '');
    saveFeedback.saved(field);
    if (!decreases(previous, values)) return;
    retentionCleanup = retentionCleanup.then(async () => {
      const limits = readHistoryLimits();
      let images;
      try {
        try {
          images = await pruneImages(limits);
        } catch (error) {
          await applyPromptLimit(limits.promptCount);
          throw new Error(t('上限已保存，生图历史暂时无法整理。'), {cause: error});
        }
        const promptsRemoved = await applyPromptLimit(limits.promptCount, await readImages());
        if (promptsRemoved || images.removed) {
          status(limitsStatus, () => t('清理了 {prompts} 条提示词、{images} 批生图。',
            {prompts: promptsRemoved, images: images.removed}));
        }
      } catch (error) {
        status(limitsStatus, () => localizeAppError(error), true);
      } finally {
        refreshHistory();
      }
    });
    return retentionCleanup;
  }

  for (const [key, field] of limitFields) {
    bindFieldCommit(field, {
      readValue: () => readLimitInput(key, field),
      getSavedValue: () => displayedLimitValues.get(key),
      commit: value => commitLimit(field, key, value),
      onUnchanged() {
        renderLimits();
        clearSettingError(field, limitsStatus);
      },
    });
  }

  function backupDetails(backup) {
    const date = new Date(backup.createdTime);
    const bytes = backupBytes(backup);
    return {
      date: Number.isFinite(date.getTime()) ? date.toLocaleString(document.documentElement.lang || undefined) : backup.name,
      size: bytes === null ? t('未知') : formatBackupSize(bytes),
    };
  }

  function renderBackupSelection() {
    for (const [id, checkbox] of backupCheckboxes) checkbox.checked = selectedBackups.has(id);
    setDisabled(restore, driveActions.disabled || selectedBackups.size !== 1, backupListRegion);
    setDisabled(deleteBackups, driveActions.disabled || !selectedBackups.size, backupListRegion);
  }

  function selectBackup(index, checked, shiftKey) {
    if (driveActions.disabled) return;
    const {id} = displayedBackups[index];
    const anchor = shiftKey ? displayedBackups.findIndex(backup => backup.id === backupSelectionAnchor) : -1;
    if (anchor !== -1) {
      for (const backup of displayedBackups.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) {
        selectedBackups.add(backup.id);
      }
    } else {
      if (checked || shiftKey) selectedBackups.add(id);
      else selectedBackups.delete(id);
      backupSelectionAnchor = id;
    }
    renderBackupSelection();
  }

  function renderBackupList() {
    const focused = document.activeElement;
    const focusedId = focused?.value;
    const restoreFocus = focusedId && backupCheckboxes.get(focusedId) === focused;
    backupCheckboxes.clear();
    const total = displayedBackups.reduce((sum, backup) => sum + (backupBytes(backup) ?? 0), 0);
    backupSummary.textContent = t('共 {n} 份备份 · {size}', {n: displayedBackups.length, size: formatBackupSize(total)});
    backupTable.hidden = !displayedBackups.length;
    backupEmpty.hidden = Boolean(displayedBackups.length);
    backupList.replaceChildren(...displayedBackups.map((backup, index) => {
      const details = backupDetails(backup);
      const row = document.createElement('tr');
      const selection = document.createElement('td');
      const target = document.createElement('label');
      target.className = 'drive-backup-checkbox-target';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = backup.id;
      checkbox.className = 'drive-backup-checkbox';
      checkbox.setAttribute('aria-label', t('{date} · {size}', details));
      checkbox.onclick = event => selectBackup(index, checkbox.checked, event.shiftKey);
      checkbox.onkeydown = event => {
        if (!event.shiftKey || event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) selectBackup(index, true, true);
      };
      target.onclick = event => {
        if (!event.shiftKey || event.target === checkbox) return;
        event.preventDefault();
        checkbox.focus({preventScroll: true});
        selectBackup(index, true, true);
      };
      target.append(checkbox);
      selection.append(target);
      backupCheckboxes.set(backup.id, checkbox);
      const date = document.createElement('td');
      const time = document.createElement('time');
      time.dateTime = backup.createdTime;
      time.textContent = details.date;
      date.append(time);
      if (index === 0) {
        const newest = document.createElement('span');
        newest.className = 'drive-backup-latest';
        newest.textContent = t('最新');
        date.append(newest);
      }
      const size = document.createElement('td');
      size.textContent = details.size;
      row.append(selection, date, size);
      return row;
    }));
    renderBackupSelection();
    if (restoreFocus) (backupCheckboxes.get(focusedId) ?? backupListRegion).focus({preventScroll: true});
  }

  function showBackups(backups) {
    if (deletionDialog.open) deletionDialog.close();
    displayedBackups = backups;
    const ids = new Set(backups.map(backup => backup.id));
    for (const id of selectedBackups) if (!ids.has(id)) selectedBackups.delete(id);
    if (!ids.has(backupSelectionAnchor)) backupSelectionAnchor = undefined;
    renderBackupList();
  }

  function renderBackupDeletion() {
    const backups = pendingBackupDeletion;
    const lines = backups.slice(0, 6).map(backup => t('{date} · {size}', backupDetails(backup)));
    if (backups.length > lines.length) lines.push(t('另外 {n} 份', {n: backups.length - lines.length}));
    deletionItems.replaceChildren(...lines.map(line => {
      const item = document.createElement('li');
      item.textContent = line;
      return item;
    }));
    const deletesAll = backups.length === displayedBackups.length;
    deletionAllWarning.hidden = !deletesAll;
    deletionConfirm.setAttribute('aria-describedby', deletesAll
      ? 'driveBackupDeletionNotice driveBackupDeletionAllWarning' : 'driveBackupDeletionNotice');
    deletionConfirm.textContent = t('永久删除 {n} 份备份', {n: backups.length});
  }

  function clearDriveConnection() {
    cancelDriveRenewal();
    auth = undefined;
    driveIdentity = undefined;
    lastCloudSync = undefined;
    discardCloudUploadRetries();
    restoreAfterRenewal = false;
    manualUnlockAuth = undefined;
    clearTimeout(expiryTimer);
    finishDrivePause(false);
    clearDriveSession(driveSessionStorage);
    restartSync();
    galleryPassword.value = galleryConfirm.value = '';
    drivePassword.value = '';
    showBackups([]);
    render();
  }

  function uncheckGalleryRemember() {
    rememberChoice++;
    galleryRemember.checked = rememberGallery = rememberOnUnlock = false;
    saveFeedback.clear(galleryRemember);
  }

  function showGalleryRememberError() {
    status(driveStatus, () => t('无法在此设备上记住云图库口令。'), true);
  }

  function lockGallery() {
    discardCloudUploadRetries();
    uncheckGalleryRemember();
    return cloud.lock();
  }

  function disconnectDrive() {
    driveSignInVersion++;
    chooseAccountOnNextSignIn = false;
    const forgotten = lockGallery();
    clearDriveConnection();
    return forgotten;
  }

  function expireDrive() {
    cloud.detach();
    clearDriveConnection();
    status(driveStatus, () => t('Drive 授权已过期，请重新登录以继续。'));
  }

  function driveAvailable() {
    return Boolean(auth && auth.expires > Date.now());
  }

  function pauseDrive() {
    if (!auth || drivePaused) return;
    drivePaused = true;
    stopSyncForRenewal?.();
    paintStatus(driveStatus, statusEntries.get(driveStatus));
    render();
  }

  function finishDrivePause(available) {
    for (const settle of pendingDriveRequests.splice(0)) settle(available);
    if (!drivePaused) return;
    drivePaused = false;
    if (available) paintStatus(driveStatus, statusEntries.get(driveStatus));
    else status(driveStatus, '');
  }

  function waitForDriveAccess(authorization) {
    if (auth !== authorization) return false;
    if (driveAvailable()) return true;
    if (!renewalArmed && !drivePaused) return false;
    pauseDrive();
    return new Promise(resolve => pendingDriveRequests.push(resolve));
  }

  function driveIsCurrent(authorization) {
    if (!authorization || auth !== authorization) return false;
    if (driveAvailable()) return true;
    if (renewalArmed || drivePaused) {
      pauseDrive();
      return true;
    }
    expireDrive();
    return false;
  }

  function reportDriveError(authorization, error) {
    if (!driveIsCurrent(authorization)) return;
    if (error.status === 401) {
      expireDrive();
      return;
    }
    status(driveStatus, () => error.name === 'AbortError' ? '' : localizeAppError(error), error.name !== 'AbortError');
  }

  function armDriveExpiry() {
    clearTimeout(expiryTimer);
    expiryTimer = setTimeout(() => {
      if (renewalArmed && !auth.accountId) expireUnverifiedDrive();
      else if (renewalArmed || (drivePaused && manualSignIn)) pauseDrive();
      else expireDrive();
    }, Math.max(0, auth.expires - Date.now()));
  }

  function cancelDriveRenewal() {
    renewalArmed = false;
    renewal.cancel();
  }

  function expireUnverifiedDrive() {
    chooseAccountOnNextSignIn = true;
    expireDrive();
  }

  function recordDriveAccount(authorization) {
    if (driveIdentity) return driveIdentity;
    const {token, expires} = authorization;
    const lookup = Promise.resolve().then(() => readAccount({token, expires})).then(accountId => {
      if (accountId && driveIdentity === lookup && auth === authorization && authorization.token === token && keepSignIn) {
        authorization.accountId = accountId;
        saveDriveSession(driveSessionStorage, authorization);
      }
      return accountId;
    }).catch(() => undefined).finally(() => {
      if (driveIdentity === lookup) driveIdentity = undefined;
    });
    driveIdentity = lookup;
    return lookup;
  }

  function armDriveRenewal(authorization) {
    if (!driveAvailable() && !authorization.accountId) {
      expireUnverifiedDrive();
      return;
    }
    renewalArmed = true;
    authorization.waitForDriveAccess = () => waitForDriveAccess(authorization);
    if (!authorization.accountId) void recordDriveAccount(authorization);
    renewal.arm(authorization, {expired: !driveAvailable()});
  }

  async function useRenewedAuthorization(next, authorization, isCurrent) {
    if (!Number.isFinite(next?.expires) || next.expires <= Math.max(authorization.expires, Date.now())) return false;
    let expected = authorization.accountId || await driveIdentity;
    if (!isCurrent()) return;
    if (!expected && driveAvailable()) expected = await recordDriveAccount(authorization);
    if (!isCurrent()) return;
    if (!expected) {
      if (!driveAvailable()) expireUnverifiedDrive();
      return false;
    }
    const accountId = await readAccount(next);
    if (!isCurrent()) return;
    if (accountId !== expected) {
      expireUnverifiedDrive();
      return;
    }

    await rememberedGallery;
    if (!isCurrent()) return;
    const remembered = !cloud.ready && Boolean(cloud.resumable && galleryRemember.checked);
    if (cloud.ready || remembered) {
      const gallery = await validateGallery(authorization, next, {remembered});
      if (!isCurrent()) return;
      if (gallery === 'unavailable') return false;
      if (gallery === 'invalid') {
        expireDrive();
        return;
      }
    }
    if (next.expires <= Date.now()) return false;

    // Both Drive and the unlocked gallery share this connection object.
    Object.assign(authorization, {token: next.token, expires: next.expires, accountId});
    saveDriveSession(driveSessionStorage, authorization);
    armDriveExpiry();
    finishDrivePause(true);
    render();
    if (restoreAfterRenewal) {
      restoreAfterRenewal = false;
      void loadDriveBackups(authorization);
      void resumeGallery(authorization, {renewed: true});
    } else if (syncPending) {
      syncPending = false;
      if (cloud.enabled && cloud.ready) void run(driveStatus, syncCloud);
    }
  }

  function useDriveAuthorization(authorization) {
    auth = authorization;
    driveIdentity = undefined;
    lastCloudSync = undefined;
    if (keepSignIn) armDriveRenewal(authorization);
    if (auth !== authorization) return;
    if (driveAvailable() || !keepSignIn) armDriveExpiry();
    else pauseDrive();
  }

  function applyKeepDrive(keep) {
    if (keep === keepSignIn) return;
    keepDrive.checked = keepSignIn = keep;
    if (auth) {
      if (keep) armDriveRenewal(auth);
      else {
        cancelDriveRenewal();
        driveIdentity = undefined;
        if (!driveAvailable()) {
          expireDrive();
          return;
        }
        delete auth.accountId;
        saveDriveSession(driveSessionStorage, auth);
      }
    }
    render();
  }

  async function reloadDriveBackups(authorization) {
    const request = latestBackupListRequest = {};
    const isCurrent = () => latestBackupListRequest === request && driveIsCurrent(authorization);
    let backups;
    try {
      backups = await readDriveBackups(authorization);
    } catch (error) {
      if (isCurrent()) throw error;
      return false;
    }
    if (!isCurrent()) return false;
    showBackups(backups);
    return true;
  }

  async function loadDriveBackups(authorization) {
    try {
      if (await reloadDriveBackups(authorization)) render();
    } catch (error) {
      reportDriveError(authorization, error);
    }
  }

  function drivePrompt(id, switchAccount) {
    if (!switchAccount && !auth) {
      try { if (localStorage.getItem(driveConnectedKey) === id) return ''; } catch {}
    }
    return 'select_account';
  }

  function driveSetting(field, getSavedValue, commit, readValue) {
    bindFieldCommit(field, {
      getSavedValue,
      readValue,
      onUnchanged: () => clearSettingError(field, loginStatus),
      commit(value) {
        try {
          const result = commit(value);
          if (result === false) return;
          status(loginStatus, '');
          saveFeedback.saved(field);
          return result;
        } catch {
          settingError(field, loginStatus, () => t('无法在此浏览器中保存 Google Drive 设置。'));
        }
      },
    });
  }

  function disconnectForClientChange() {
    return Promise.resolve(disconnectDrive()).then(forgotten => {
      if (forgotten === false) showGalleryRememberError();
    }, () => showGalleryRememberError());
  }

  driveSetting(useCustomClient, () => customClient, checked => {
    localStorage.setItem(driveModeKey, checked ? 'custom' : 'hosted');
    customClient = checked;
    const disconnected = disconnectForClientChange();
    if (checked && !savedClientId) clientId.focus();
    return disconnected;
  });
  driveSetting(clientId, () => savedClientId, value => {
    if (value && !validGoogleClientId(value)) {
      settingError(clientId, loginStatus, () => t('请输入有效的 Google OAuth Client ID。'));
      return false;
    }
    if (value) localStorage.setItem(driveClientKey, value);
    else localStorage.removeItem(driveClientKey);
    savedClientId = value;
    clientId.value = value;
    return disconnectForClientChange();
  }, () => clientId.value.trim());
  driveSetting(keepDrive, () => keepSignIn, checked => {
    if (checked) localStorage.setItem(driveKeepKey, '1');
    else localStorage.removeItem(driveKeepKey);
    applyKeepDrive(checked);
  });
  function connectDrive(id, switchAccount, restoreRenewal, interrupted) {
    if (busy || interrupted()) {
      restoreRenewal();
      return;
    }
    manualSignIn = true;
    void run(loginStatus, async () => {
      if (auth) driveIsCurrent(auth);
      const prompt = drivePrompt(id, switchAccount);
      let authorization;
      try { authorization = {...await authorizeDriveClient(id, {prompt}), clientId: id}; }
      catch (error) {
        if (drivePaused) expireDrive();
        else restoreRenewal();
        throw error;
      } finally { manualSignIn = false; }
      if (interrupted()) return '';
      chooseAccountOnNextSignIn = false;
      let forgetRememberedKey;
      if (prompt === 'select_account') {
        // A first sign-in can finish while the saved gallery key is still loading.
        if (!switchAccount) await rememberedGallery;
        if (interrupted()) return '';
        if (switchAccount || cloud.resumable) {
          const hadRememberedKey = cloud.resumable && galleryRemember.checked;
          const forgotten = disconnectDrive();
          if (switchAccount || hadRememberedKey) forgetRememberedKey = forgotten;
        }
      }
      useDriveAuthorization(authorization);
      saveDriveSession(driveSessionStorage, authorization);
      try { localStorage.setItem(driveConnectedKey, id); } catch {}
      status(driveStatus, '');
      render();
      await loadDriveBackups(authorization);
      if (prompt === '' && driveIsCurrent(authorization)) await resumeGallery(authorization);
      const forgetFailed = await forgetRememberedKey === false;
      if (!driveIsCurrent(authorization)) return '';
      if (forgetFailed) showGalleryRememberError();
      return () => t('已连接 Google Drive。');
    });
  }
  connect.onclick = () => {
    if (customClient && clientId.value.trim() !== savedClientId) return;
    const id = selectedClientId();
    if (!id || busy || googleLogin === 'loading') return;
    const switchAccount = chooseAccountOnNextSignIn || driveAvailable() || drivePaused || renewalArmed;
    const signInVersion = driveSignInVersion;
    const interrupted = () => signInVersion !== driveSignInVersion || selectedClientId() !== id;
    const previous = renewalArmed && !renewal.isWaiting ? auth : undefined;
    const restoreRenewal = () => {
      if (keepSignIn && auth === previous && driveAvailable() && !renewalArmed) armDriveRenewal(auth);
    };
    cancelDriveRenewal();
    if (globalThis.google?.accounts?.oauth2) {
      googleLogin = 'ready';
      connectDrive(id, switchAccount, restoreRenewal, interrupted);
      return;
    }
    googleLogin = 'loading';
    render();
    status(loginStatus, () => t('正在加载 Google 登录…'));
    void loadOAuth().then(() => {
      googleLogin = 'ready';
      if (interrupted()) {
        status(loginStatus, '');
        return;
      }
      if (!globalThis.navigator?.userActivation?.isActive) {
        if (drivePaused) expireDrive();
        else restoreRenewal();
        status(loginStatus, () => t('Google 登录已就绪，请再次点击以继续。'), false, true);
        return;
      }
      connectDrive(id, switchAccount, restoreRenewal, interrupted);
    }).catch(error => {
      googleLogin = 'failed';
      if (interrupted()) return;
      if (drivePaused) expireDrive();
      else restoreRenewal();
      status(loginStatus, () => localizeAppError(error), true);
    }).finally(render);
  };
  disconnect.onclick = async () => {
    try { localStorage.removeItem(driveConnectedKey); } catch {}
    const forgotten = await disconnectDrive();
    if (auth) return;
    if (forgotten === false) showGalleryRememberError();
    else status(driveStatus, () => t('已断开 Drive 连接，本机不再保留登录状态和云图库密钥。'));
  };
  byId('refreshDriveBackups').onclick = () => run(driveStatus, async () => {
    if (!await reloadDriveBackups(auth)) return;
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
        if (auth !== authorization) return;
        const percent = Math.round(100 * done / total);
        status(driveStatus, () => t(t('正在上传加密备份 · {n}%'), {n: percent}));
      },
    });
    try {
      await reloadDriveBackups(authorization);
    } catch (error) {
      if (error?.status === 401) throw error;
      return () => t('已备份到 Google Drive。备份列表暂时无法刷新。');
    }
    return () => t(t('已备份到 Google Drive（{size}）。'), {size: formatSize(encrypted.size)});
  });
  restore.onclick = () => {
    if (restore.disabled) return;
    return run(driveStatus, async () => {
      const password = drivePassword.value;
      if (!password) throw new Error(t('请输入所选备份的解密口令。'));
      drivePassword.value = '';
      const [id] = selectedBackups;
      const encrypted = await downloadDriveBackup(auth, id);
      return mergeArchive(await decryptHistoryArchive(encrypted, password));
    });
  };

  deleteBackups.onclick = () => {
    if (deleteBackups.disabled || deletionDialog.open) return;
    pendingBackupDeletion = displayedBackups.filter(backup => selectedBackups.has(backup.id));
    renderBackupDeletion();
    deletionDialog.showModal();
    deletionCancel.focus({preventScroll: true});
  };
  deletionCancel.onclick = () => deletionDialog.close();
  deletionDialog.onclose = () => {
    if (deletionDialog.open || !pendingBackupDeletion) return;
    pendingBackupDeletion = undefined;
    (deleteBackups.disabled ? backupListRegion : deleteBackups).focus({preventScroll: true});
  };
  deletionConfirm.onclick = async () => {
    if (busy || !driveAvailable() || !deletionDialog.open || !pendingBackupDeletion) return;
    const authorization = auth;
    const backups = pendingBackupDeletion;
    pendingBackupDeletion = undefined;
    deletionDialog.close();
    selectedBackups.clear();
    backupSelectionAnchor = undefined;
    await run(driveStatus, () => removeDriveBackups(authorization, backups));
    backupListRegion.focus();
  };

  async function removeDriveBackups(authorization, backups) {
    const deleted = new Set();
    let failed = 0;
    const total = backups.length;
    function progress() {
      const done = deleted.size + failed;
      status(driveStatus, () => t('正在删除 {done} / {total}', {done, total}));
    }
    progress();
    for (const {id} of backups) {
      if (!driveIsCurrent(authorization)) return;
      try {
        await deleteDriveBackup(authorization, id);
        deleted.add(id);
      } catch (error) {
        if (error.status === 401) throw error;
        failed++;
      }
      if (auth !== authorization) return;
      progress();
    }
    const result = () => failed
      ? t('已删除 {n} 份；{m} 份未能删除。', {n: deleted.size, m: failed})
      : t('已删除 {n} 份备份。', {n: deleted.size});
    try {
      await reloadDriveBackups(authorization);
    } catch (error) {
      if (error.status === 401) throw error;
      if (!driveIsCurrent(authorization)) return;
      showBackups(displayedBackups.filter(backup => !deleted.has(backup.id)));
      return () => result() + ' ' + t('备份列表暂时无法刷新。');
    }
    return result;
  }

  async function syncCloud({manual = false, failedUploads = 0, canContinue = () => true} = {}) {
    if (mergingCloud) return null;
    const authorization = auth;
    mergingCloud = true;
    let result;
    try {
      result = await cloud.restore((completed, total) => {
        if (canContinue() && auth === authorization && cloud.ready) {
          status(driveStatus, () => t('正在同步预览图 · {done} / {total}', {done: completed, total}));
        }
      });
    } finally {
      mergingCloud = false;
    }
    if (canContinue() && auth === authorization && driveAvailable() && cloud.ready) {
      lastCloudSync = Date.now();
      renderCloudSync();
    }
    if (result.added || result.upgraded || result.removed) refreshHistory();
    const changedOrIncomplete = result.added || result.upgraded || result.removed || result.limited || result.unavailable;
    const summary = manual ? (changedOrIncomplete ? '已同步 · 新增 {n} 组' : failedUploads ? '已同步。' : '已是最新')
      : '已同步 {n} 批预览图。';
    return () => [
      t(summary, {n: result.added}),
      result.upgraded && t('已将 {n} 张本地缩略图更新为预览图。', {n: result.upgraded}),
      result.limited && t('已按本机上限保留原图，剩余预览图可待有空间时同步。'),
      result.removed && t('移除了 {n} 批已有云端备份的本地缓存。', {n: result.removed}),
      result.unavailable && t('有 {n} 批暂不可恢复。', {n: result.unavailable}).trim(),
      failedUploads && uploadFailureMessage(failedUploads),
    ].filter(Boolean).join(' ');
  }

  function uploadFailureMessage(count) {
    return t('有 {n} 批图片未能上传。', {n: count});
  }

  function notifySyncUnavailable({waiting = drivePaused || renewal.isWaiting, failedUploads = 0} = {}) {
    notify(() => [
      waiting && t('Drive 授权待续期，点击页面任意位置后继续。'),
      t('请先在「保存与备份」中连接并解锁云图库。'),
      failedUploads && uploadFailureMessage(failedUploads),
    ].filter(Boolean).join(' '), 'warning', {href: '#historyBackup', label: () => t('保存与备份')});
  }

  function canSyncNow() {
    return driveAvailable() && !drivePaused && !renewal.isWaiting && cloud.ready;
  }

  function syncNow(button) {
    if (syncingNow) return;
    if (!canSyncNow()) {
      notifySyncUnavailable();
      return;
    }
    if (busy || mergingCloud) {
      notify(() => t('正在进行其他云端操作，请稍后再试。'), 'warning');
      return;
    }
    const authorization = auth;
    let interrupted = false;
    let failedUploads = 0;
    const canContinue = () => !interrupted && auth === authorization && canSyncNow();
    const renewalWait = new Promise(resolve => {
      stopSyncForRenewal = () => {
        interrupted = true;
        resolve();
      };
    });
    async function drainAndMerge() {
      const uploads = await drainCloudUploads(canContinue);
      failedUploads = uploads?.failedUploads?.length ?? 0;
      if (!canContinue()) return;
      try {
        return await syncCloud({manual: true, failedUploads, canContinue});
      } catch (error) {
        if (failedUploads && !interrupted) notify(() => uploadFailureMessage(failedUploads), 'warning');
        throw error;
      }
    }
    syncingNow = true;
    return run(driveStatus, async () => {
      try {
        const message = await Promise.race([drainAndMerge(), renewalWait]);
        if (canContinue()) return message;
        notifySyncUnavailable({waiting: interrupted || drivePaused || renewal.isWaiting, failedUploads});
      } finally {
        stopSyncForRenewal = undefined;
        syncingNow = false;
      }
    }, button === historySyncButton
      ? (message, tone) => notify(message, failedUploads && tone === 'success' ? 'warning' : tone)
      : undefined);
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
    syncPending = false;
    if (auth && cloud.enabled && cloud.ready) {
      syncTimer = setInterval(() => {
        if (!cloud.enabled || mergingCloud) return;
        if (keepSignIn && !driveAvailable()) syncPending = true;
        else void run(driveStatus, syncCloud);
      }, cloud.interval * 60_000);
    }
  }

  async function startGallerySync(rememberFailed = false) {
    restartSync();
    const synced = cloud.enabled && !syncingNow ? await syncCloud() : null;
    return () => [
      rememberFailed ? t('无法在此设备上记住云图库口令。') : t('云图库已解锁。'),
      synced?.(),
    ].filter(Boolean).join(' ');
  }

  async function resumeGallery(authorization, {renewed = false} = {}) {
    await rememberedGallery;
    if (!driveIsCurrent(authorization) || !cloud.resumable || cloud.ready || manualUnlockAuth === authorization) return;
    try {
      const result = await cloud.relink(authorization);
      if (!result || !driveIsCurrent(authorization)) return;
      if (result.status === 'invalid') {
        uncheckGalleryRemember();
        if (renewed) {
          expireDrive();
          return;
        }
        status(driveStatus, () => t('云图库口令与此账号的云图库不符，已锁定。'), true);
        render();
        return;
      }
      render();
      const message = await startGallerySync();
      if (driveIsCurrent(authorization) && cloud.ready) status(driveStatus, message);
    } catch (error) {
      if (manualUnlockAuth !== authorization) reportDriveError(authorization, error);
    }
  }

  function bindCloudSetting(field, key, property, readValue) {
    let displayedValue = cloud[key];
    field[property] = displayedValue;
    let pending;
    function refreshInput() {
      if (!Object.is(readValue(), displayedValue)) return;
      const value = cloud[key];
      if (!Object.is(displayedValue, value)) field[property] = value;
      displayedValue = value;
    }
    bindFieldCommit(field, {
      readValue,
      getSavedValue: () => pending ? pending.value : displayedValue,
      onUnchanged() {
        refreshInput();
        clearSettingError(field, driveStatus);
      },
      async commit(value) {
        if (!pending && Object.is(value, cloud[key])) {
          displayedValue = value;
          clearSettingError(field, driveStatus);
          return;
        }
        const setting = {value};
        pending = setting;
        try {
          await cloud.configure({[key]: value});
          if (pending === setting && readValue() === value) {
            displayedValue = value;
            refreshInput();
            clearSettingError(field, driveStatus);
            saveFeedback.saved(field);
          }
        } catch (error) {
          if (pending === setting && Object.is(readValue(), value)) {
            settingError(field, driveStatus, () => localizeAppError(error));
          }
        } finally {
          if (pending === setting) pending = undefined;
          render();
        }
      },
    });
    return refreshInput;
  }
  const refreshCloudEnabled = bindCloudSetting(cloudEnabled, 'enabled', 'checked', () => cloudEnabled.checked);
  const refreshCloudInterval = bindCloudSetting(cloudInterval, 'interval', 'value', () => cloudInterval.valueAsNumber);
  cloud.onSettingsChange(() => {
    refreshCloudEnabled();
    refreshCloudInterval();
    restartSync();
    render();
    void refreshRemovedCount();
  });
  let pendingRemember;
  bindFieldCommit(galleryRemember, {
    getSavedValue: () => pendingRemember?.value ?? (rememberGallery || rememberOnUnlock),
    onUnchanged: () => clearSettingError(galleryRemember, driveStatus),
    async commit(checked) {
      const choice = ++rememberChoice;
      if (checked && !cloud.resumable) {
        pendingRemember = undefined;
        rememberOnUnlock = true;
        return;
      }
      rememberOnUnlock = false;
      const request = {value: checked};
      pendingRemember = request;
      try {
        if (await cloud.remember(checked)) {
          if (choice !== rememberChoice) return;
          rememberGallery = checked;
          clearSettingError(galleryRemember, driveStatus);
          saveFeedback.saved(galleryRemember);
          return;
        }
      } catch {
        // Storage failures use the gallery's existing message.
      } finally {
        if (pendingRemember === request) pendingRemember = undefined;
      }
      if (choice !== rememberChoice) return;
      saveFeedback.invalid(galleryRemember);
      showGalleryRememberError();
    },
  });
  cloudUnlock.onclick = () => run(driveStatus, async () => {
    if (cloud.ready) {
      const forgotten = lockGallery();
      restartSync();
      if (await forgotten === false) throw new Error(t('无法在此设备上记住云图库口令。'));
      return t('云图库已锁定。');
    }
    const passphrase = galleryPassword.value;
    if (passphrase.length < 8) throw new Error(t('请输入至少 8 个字符的云图库口令。'));
    const confirmation = galleryConfirm.value;
    galleryPassword.value = galleryConfirm.value = '';
    const authorization = auth;
    manualUnlockAuth = authorization;
    const result = await cloud.unlock(authorization, passphrase, confirmation, {remember: galleryRemember.checked});
    if (!driveIsCurrent(authorization)) return;
    if (result?.rememberFailed) {
      rememberOnUnlock = false;
      saveFeedback.invalid(galleryRemember);
      showGalleryRememberError();
    } else if (rememberOnUnlock && cloud.ready) {
      rememberOnUnlock = false;
      rememberGallery = true;
      clearSettingError(galleryRemember, driveStatus);
      saveFeedback.saved(galleryRemember);
    }
    return startGallerySync(result?.rememberFailed);
  });
  for (const {button} of cloudSyncButtons) button.onclick = () => syncNow(button);
  cloudOptimize.onclick = () => {
    if (!window.confirm(t('原图上传并校验成功后，本地历史将只保留预览图。要继续吗？'))) return;
    void run(driveStatus, async () => {
      const authorization = auth;
      const result = await cloud.optimize((completed, total) => {
        if (auth === authorization) {
          status(driveStatus, () => t(t('正在验证云端原图 · {done} / {total}'), {done: completed, total}));
        }
      }).finally(refreshHistory);
      return () => {
        const messages = [
          result.replaced > 0 && t('已将 {n} 批本地原图替换为预览图。', {n: result.replaced}),
          result.skippedGrowing > 0 && t('{n} 批仍可重试补全，已跳过。', {n: result.skippedGrowing}),
        ].filter(Boolean);
        return messages.length ? messages.join(' ')
          : t('已将 {n} 批本地原图替换为预览图。', {n: result.replaced});
      };
    });
  };

  renderLimits();
  showBackups([]);
  const restored = readDriveSession(driveSessionStorage, selectedClientId(), Date.now(), {allowExpired: keepSignIn});
  restoreAfterRenewal = Boolean(restored && restored.expires <= Date.now());
  if (restored) useDriveAuthorization(restored);
  render();
  const initialRememberChoice = rememberChoice;
  const rememberedGallery = cloud.restoreRememberedKey().then(remembered => {
    if (rememberChoice === initialRememberChoice) galleryRemember.checked = rememberGallery = remembered;
  });
  if (restored && auth === restored && !restoreAfterRenewal) {
    void loadDriveBackups(restored);
    void resumeGallery(restored);
  }
  void refreshRemovedCount();
  window.addEventListener('storage', event => {
    renderLimits();
    if (event.key === driveKeepKey || event.key === null) {
      try { applyKeepDrive(localStorage.getItem(driveKeepKey) === '1'); } catch {}
    }
  });

  return {
    refreshRemovedCount,
    refreshLanguage() {
      renderLimits();
      renderBackupList();
      if (deletionDialog.open && pendingBackupDeletion) renderBackupDeletion();
      render();
      for (const [element, entry] of statusEntries) paintStatus(element, entry);
      if (drivePaused && !statusEntries.has(driveStatus)) paintStatus(driveStatus);
    },
  };
}
