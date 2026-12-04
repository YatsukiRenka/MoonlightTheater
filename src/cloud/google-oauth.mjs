import {t} from '../ui/i18n.mjs';
const clientPattern = /^[A-Za-z0-9_-]{4,220}\.apps\.googleusercontent\.com$/;

export function validGoogleClientId(clientId) {
  return typeof clientId === 'string' && clientPattern.test(clientId);
}

let googleScript;
export function loadGoogleOAuth() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve(globalThis.google.accounts.oauth2);
  googleScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    const failed = () => {
      script.remove();
      reject(new Error(t('无法加载 Google 登录，请检查网络后重试。')));
    };
    script.onload = () => {
      if (globalThis.google?.accounts?.oauth2) resolve(globalThis.google.accounts.oauth2);
      else failed();
    };
    script.onerror = failed;
    document.head.append(script);
  }).catch(error => {
    googleScript = undefined;
    throw error;
  });
  return googleScript;
}

function requestGoogleTokenRaw(clientId, scope, permissionError, {prompt = 'select_account', isActive = () => true} = {}) {
  const request = oauth => new Promise((resolve, reject) => {
    const rejectPermission = () => reject(new Error(permissionError));
    const client = oauth.initTokenClient({
      client_id: clientId,
      scope,
      include_granted_scopes: false,
      callback(response) {
        if (!isActive()) return;
        try {
          const seconds = Number(response?.expires_in);
          if (typeof response?.access_token !== 'string' || !response.access_token
            || !Number.isFinite(seconds) || seconds <= 0 || !oauth.hasGrantedAllScopes(response, scope)) {
            rejectPermission();
            return;
          }
          resolve({token: response.access_token, expires: Date.now() + seconds * 1000});
        } catch {
          rejectPermission();
        }
      },
      error_callback(error) {
        if (!isActive()) return;
        const type = error?.type;
        const message = type === 'popup_failed_to_open'
          ? t('浏览器拦截了 Google 登录窗口。请允许弹出窗口，再点击登录。')
          : t('Google 登录窗口已关闭或授权失败。');
        const failure = new Error(message);
        failure.code = typeof type === 'string' ? type : 'authorization_failed';
        reject(failure);
      },
    });
    client.requestAccessToken({prompt});
  });
  const oauth = globalThis.google?.accounts?.oauth2;
  return oauth ? request(oauth) : loadGoogleOAuth().then(request);
}

const tokenRequestTimeoutMs = 120_000;
const tokenRequestIdleListeners = new Set();
let activeTokenRequest;

export function canRequestGoogleToken() {
  return Boolean(globalThis.google?.accounts?.oauth2) && !activeTokenRequest;
}

export function isGoogleTokenRequestBusy() {
  return Boolean(activeTokenRequest);
}

export function onGoogleTokenIdle(listener) {
  if (typeof listener !== 'function') throw new TypeError('listener must be a function');
  if (!activeTokenRequest) {
    callGoogleTokenIdleListener(listener);
    return () => {};
  }
  tokenRequestIdleListeners.add(listener);
  return () => tokenRequestIdleListeners.delete(listener);
}

function notifyGoogleTokenIdle() {
  const listeners = [...tokenRequestIdleListeners];
  tokenRequestIdleListeners.clear();
  for (const listener of listeners) callGoogleTokenIdleListener(listener);
}

function callGoogleTokenIdleListener(listener) {
  try {
    listener();
  } catch (error) {
    globalThis.reportError?.(error);
  }
}

function tokenRequestError(code, message, name) {
  const error = new Error(message);
  error.code = code;
  if (name) error.name = name;
  return error;
}

export function requestGoogleToken(clientId, scope, permissionError, {
  prompt = 'select_account', renewal = false, signal, timeoutMs = tokenRequestTimeoutMs,
} = {}) {
  if (signal?.aborted) {
    return Promise.reject(tokenRequestError('google_token_cancelled', permissionError, 'AbortError'));
  }

  if (activeTokenRequest) {
    if (!renewal && activeTokenRequest.renewal) {
      activeTokenRequest.finish(tokenRequestError('google_token_preempted', permissionError), undefined, false);
    } else {
      return Promise.reject(tokenRequestError('google_token_busy', permissionError));
    }
  }

  return new Promise((resolve, reject) => {
    const attempt = {renewal, retired: false};
    const finish = (error, authorization, notifyIdle = true) => {
      if (attempt.retired) return;
      attempt.retired = true;
      if (attempt.timer !== undefined) clearTimeout(attempt.timer);
      if (attempt.removeAbortListener) attempt.removeAbortListener();
      if (activeTokenRequest === attempt) {
        activeTokenRequest = undefined;
        if (notifyIdle) notifyGoogleTokenIdle();
      }
      if (error) reject(error);
      else resolve(authorization);
    };
    attempt.finish = finish;
    activeTokenRequest = attempt;

    if (signal) {
      const abort = () => finish(tokenRequestError('google_token_cancelled', permissionError, 'AbortError'));
      signal.addEventListener('abort', abort, {once: true});
      attempt.removeAbortListener = () => signal.removeEventListener('abort', abort);
    }
    if (Number.isFinite(timeoutMs) && timeoutMs >= 0) {
      attempt.timer = setTimeout(() => {
        finish(tokenRequestError('google_token_timeout', permissionError, 'TimeoutError'));
      }, timeoutMs);
    }

    const request = () => {
      if (attempt.retired || activeTokenRequest !== attempt) return;
      let pending;
      try {
        pending = requestGoogleTokenRaw(clientId, scope, permissionError, {
          prompt,
          isActive: () => !attempt.retired && activeTokenRequest === attempt,
        });
      } catch (error) {
        finish(error);
        return;
      }
      Promise.resolve(pending).then(
        authorization => finish(undefined, authorization),
        error => finish(error),
      );
    };

    if (globalThis.google?.accounts?.oauth2) request();
    else loadGoogleOAuth().then(request, error => finish(error));
  });
}
