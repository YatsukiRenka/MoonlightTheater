const renewalLeadMs = 5 * 60 * 1000;
const maximumTimerDelay = 2_147_483_647;
const requestTimeoutMs = 2 * 60 * 1000;

export function createDriveRenewal({
  requestToken,
  onRenewed = () => {},
  onWaiting = () => {},
  onExpired = () => {},
  isEnabled = () => true,
  isConnected = () => true,
  isManualSignIn = () => false,
  shouldHandleGesture = () => true,
  canRequest = () => true,
  isTokenRequestBusy = () => false,
  onManualAuthorizationIdle = () => () => {},
  prepare = () => {},
  requestTimeout = requestTimeoutMs,
  now = () => Date.now(),
  setTimeout: setTimer = (callback, delay) => globalThis.setTimeout(callback, delay),
  clearTimeout: clearTimer = timer => globalThis.clearTimeout(timer),
  document: documentTarget = globalThis.document,
} = {}) {
  if (typeof requestToken !== 'function') throw new TypeError('requestToken must be a function');

  let activeCycle;
  let generation = 0;
  let inFlightAttempt;

  function gate(callback, fallback = false) {
    try {
      return Boolean(callback());
    } catch {
      return fallback;
    }
  }

  function isCycleActive(cycle) {
    return activeCycle === cycle && generation === cycle.generation;
  }

  function stopCycle(cycle) {
    if (!isCycleActive(cycle)) return;
    clearTimerFor(cycle);
    removeListeners(cycle);
    removeTokenIdleListener(cycle);
    if (inFlightAttempt?.cycle === cycle) retireAttempt(inFlightAttempt);
    activeCycle = undefined;
    generation++;
  }

  function clearTimerFor(cycle) {
    if (cycle.timer === undefined) return;
    clearTimer(cycle.timer);
    cycle.timer = undefined;
  }

  function removeGestureListeners(cycle) {
    if (!cycle.gestureListenersInstalled || !documentTarget?.removeEventListener) return;
    documentTarget.removeEventListener('pointerdown', cycle.onGesture, true);
    documentTarget.removeEventListener('pointerup', cycle.onGesture, true);
    documentTarget.removeEventListener('keydown', cycle.onGesture, true);
    cycle.gestureListenersInstalled = false;
  }

  function removeVisibilityListener(cycle) {
    if (!cycle.visibilityListenerInstalled || !documentTarget?.removeEventListener) return;
    documentTarget.removeEventListener('visibilitychange', cycle.onVisibilityChange, true);
    cycle.visibilityListenerInstalled = false;
  }

  function installVisibilityListener(cycle) {
    if (cycle.visibilityListenerInstalled || !documentTarget?.addEventListener) return;
    documentTarget.addEventListener('visibilitychange', cycle.onVisibilityChange, true);
    cycle.visibilityListenerInstalled = true;
  }

  function removeListeners(cycle) {
    removeGestureListeners(cycle);
    removeVisibilityListener(cycle);
  }

  function removeTokenIdleListener(cycle) {
    if (!cycle.tokenIdleCleanup) return;
    try {
      cycle.tokenIdleCleanup();
    } catch {}
    cycle.tokenIdleCleanup = undefined;
  }

  function listenForTokenIdle(cycle) {
    if (!gate(isTokenRequestBusy) || cycle.tokenIdleCleanup) return;
    let unsubscribe;
    let notified = false;
    try {
      unsubscribe = onManualAuthorizationIdle(() => {
        notified = true;
        if (cycle.tokenIdleCleanup === unsubscribe) cycle.tokenIdleCleanup = undefined;
        try {
          unsubscribe?.();
        } catch {}
        if (isCycleActive(cycle)) resumeDeferredAttempt();
      });
    } catch {
      return;
    }
    if (notified) {
      try {
        unsubscribe?.();
      } catch {}
      return;
    }
    if (typeof unsubscribe === 'function') cycle.tokenIdleCleanup = unsubscribe;
  }

  function prepareCycle(cycle) {
    if (cycle.preparation || gate(isTokenRequestBusy) || gate(() => canRequest(cycle.auth))) return;
    let prepared;
    try {
      prepared = prepare(cycle.auth);
    } catch {
      return;
    }
    const preparation = Promise.resolve(prepared);
    cycle.preparation = preparation;
    preparation.then(() => {
      if (cycle.preparation === preparation) cycle.preparation = undefined;
      if (!isCycleActive(cycle) || gate(isTokenRequestBusy)
        || !gate(() => canRequest(cycle.auth))) return;
      if (cycle.automaticDeferred || cycle.visibilityPending) resumeDeferredAttempt();
    }, () => {
      if (cycle.preparation === preparation) cycle.preparation = undefined;
    }).catch(() => {});
  }

  function retireAttempt(attempt) {
    if (attempt.timeout !== undefined) {
      clearTimer(attempt.timeout);
      attempt.timeout = undefined;
    }
    attempt.retired = true;
    if (inFlightAttempt === attempt) inFlightAttempt = undefined;
    try {
      attempt.controller.abort();
    } catch {}
  }

  function onAttemptTimeout(attempt) {
    if (inFlightAttempt !== attempt || attempt.retired) return;
    retireAttempt(attempt);
    if (!isEnabledAndConnected(attempt.cycle)) return;
    onAttemptFailure(attempt, Object.assign(new Error('Drive renewal request timed out.'), {
      code: 'drive_renewal_timeout',
    }));
    resumeDeferredAttempt();
  }

  function isEnabledAndConnected(cycle) {
    if (!isCycleActive(cycle)) return false;
    if (!gate(isEnabled) || !gate(isConnected)) {
      stopCycle(cycle);
      return false;
    }
    return true;
  }

  function isCurrent(cycle) {
    return isEnabledAndConnected(cycle)
      && !gate(isManualSignIn)
      && Number(cycle.auth.expires) === cycle.expires;
  }

  function isVisible() {
    if (!documentTarget) return true;
    if (documentTarget.visibilityState !== undefined) return documentTarget.visibilityState === 'visible';
    return documentTarget.hidden !== true;
  }

  function notifyWaiting(cycle, reason) {
    if (!isEnabledAndConnected(cycle)) return;
    cycle.waiting = true;
    if (documentTarget?.addEventListener) {
      if (!cycle.gestureListenersInstalled) {
        documentTarget.addEventListener('pointerdown', cycle.onGesture, true);
        documentTarget.addEventListener('pointerup', cycle.onGesture, true);
        documentTarget.addEventListener('keydown', cycle.onGesture, true);
        cycle.gestureListenersInstalled = true;
      }
      installVisibilityListener(cycle);
    }
    try {
      onWaiting(cycle.auth, {reason, expires: cycle.expires});
    } catch {}
    prepareCycle(cycle);
  }

  function expireCycle(cycle, reason) {
    if (!isEnabledAndConnected(cycle)) return;
    const authorization = cycle.auth;
    stopCycle(cycle);
    try {
      onExpired(authorization, {reason});
    } catch {}
  }

  function canStartRequest(cycle, source) {
    if (!isEnabledAndConnected(cycle)) return false;
    if (gate(isManualSignIn) || gate(isTokenRequestBusy)) {
      if (source === 'automatic') cycle.automaticDeferred = true;
      if (source === 'visibility') cycle.visibilityPending = true;
      listenForTokenIdle(cycle);
      if (source !== 'gesture') notifyWaiting(cycle, 'manual-sign-in');
      return false;
    }
    if (!gate(() => canRequest(cycle.auth))) {
      if (source === 'automatic') cycle.automaticDeferred = true;
      if (source === 'visibility') cycle.visibilityPending = true;
      if (source !== 'gesture') notifyWaiting(cycle, 'oauth-not-ready');
      else prepareCycle(cycle);
      return false;
    }
    return true;
  }

  function onAttemptFailure(attempt, error) {
    const {cycle, source} = attempt;
    if (!isEnabledAndConnected(cycle)) return;

    if (error?.code === 'google_token_preempted' || error?.code === 'google_token_busy') {
      if (source === 'automatic') {
        cycle.automaticAttempted = false;
        cycle.automaticDeferred = true;
      } else if (source === 'visibility') {
        cycle.visibilityAttempted = false;
        cycle.visibilityPending = true;
        cycle.visibilityRetryAvailable = true;
      } else {
        cycle.gestureAttempted = false;
      }
      listenForTokenIdle(cycle);
      notifyWaiting(cycle, 'manual-sign-in');
      return;
    }

    if (source === 'gesture') {
      expireCycle(cycle, 'gesture-renewal-failed');
      return;
    }

    if (source === 'automatic' && error?.code === 'popup_failed_to_open') {
      cycle.visibilityRetryAvailable = true;
    }
    notifyWaiting(cycle, error?.code === 'popup_failed_to_open' ? 'popup-blocked' : 'authorization-failed');
  }

  async function settleAttempt(attempt, outcome) {
    const {cycle} = attempt;
    if (attempt.retired || inFlightAttempt !== attempt) return;
    if (attempt.timeout !== undefined) {
      clearTimer(attempt.timeout);
      attempt.timeout = undefined;
    }
    try {
      if (!outcome.ok) {
        onAttemptFailure(attempt, outcome.error);
        return;
      }

      if (!isEnabledAndConnected(cycle)) return;
      let validationError;
      try {
        const installed = await onRenewed(outcome.result, cycle.auth, () => isCurrent(cycle));
        if (installed === false) validationError = new Error('Drive renewal validation failed.');
      } catch (error) {
        validationError = error;
      }
      if (!isEnabledAndConnected(cycle)) return;
      if (validationError) {
        onAttemptFailure(attempt, validationError);
        return;
      }

      const nextExpires = Number(cycle.auth.expires);
      if (!Number.isFinite(nextExpires) || nextExpires <= now() || nextExpires === cycle.expires) {
        onAttemptFailure(attempt, new Error('Drive renewal returned an unusable expiry.'));
        return;
      }
      arm(cycle.auth, {renewed: true});
    } finally {
      if (inFlightAttempt === attempt) inFlightAttempt = undefined;
      attempt.retired = true;
      resumeDeferredAttempt();
    }
  }

  function beginAttempt(cycle, source) {
    if (!isEnabledAndConnected(cycle)) return false;

    if (inFlightAttempt) {
      if (source === 'automatic') {
        cycle.automaticDeferred = true;
        notifyWaiting(cycle, 'request-in-flight');
      } else if (source === 'visibility') {
        cycle.visibilityPending = true;
      }
      return false;
    }

    if (!canStartRequest(cycle, source)) return false;
    if (source === 'automatic') {
      if (cycle.automaticAttempted) return false;
      cycle.automaticAttempted = true;
      cycle.automaticDeferred = false;
    } else if (source === 'visibility') {
      if (cycle.visibilityAttempted) return false;
      cycle.visibilityAttempted = true;
      cycle.visibilityPending = false;
      cycle.visibilityRetryAvailable = false;
      removeVisibilityListener(cycle);
    } else {
      if (cycle.gestureAttempted) return false;
      cycle.gestureAttempted = true;
      removeGestureListeners(cycle);
    }

    const controller = new AbortController();
    const attempt = {cycle, source, controller, retired: false, timeout: undefined};
    inFlightAttempt = attempt;
    let request;
    try {
      attempt.timeout = setTimer(() => onAttemptTimeout(attempt), requestTimeout);
      request = requestToken({prompt: '', signal: controller.signal}, cycle.auth);
    } catch (error) {
      void settleAttempt(attempt, {ok: false, error});
      return true;
    }

    Promise.resolve(request).then(
      result => settleAttempt(attempt, {ok: true, result}),
      error => settleAttempt(attempt, {ok: false, error}),
    ).catch(() => {});
    return true;
  }

  function resumeDeferredAttempt() {
    const cycle = activeCycle;
    if (!cycle || inFlightAttempt || !isVisible() || !isEnabledAndConnected(cycle)) return;
    if (cycle.automaticDeferred && !cycle.automaticAttempted) {
      beginAttempt(cycle, 'automatic');
      return;
    }
    if (cycle.visibilityPending && cycle.visibilityRetryAvailable && !cycle.visibilityAttempted) {
      beginAttempt(cycle, 'visibility');
    }
  }

  function isRelevantGesture(event) {
    if (!gate(() => shouldHandleGesture(event))) return false;
    if (event.type === 'pointerdown') return !event.pointerType || event.pointerType === 'mouse';
    if (event.type === 'pointerup') return Boolean(event.pointerType && event.pointerType !== 'mouse');
    if (event.type !== 'keydown') return false;
    return !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey
      && !['Escape', 'Alt', 'Control', 'Meta', 'Shift'].includes(event.key);
  }

  function handleGesture(cycle, event) {
    if (!isCurrent(cycle) || !cycle.waiting || !isRelevantGesture(event)) return;
    beginAttempt(cycle, 'gesture');
  }

  function handleVisibilityChange(cycle) {
    if (!isCurrent(cycle) || !isVisible()) return;

    if (!cycle.waiting && !cycle.expiredRestore && !cycle.automaticAttempted
      && now() >= cycle.expires - renewalLeadMs) {
      clearTimerFor(cycle);
      cycle.automaticDeferred = true;
      resumeDeferredAttempt();
      return;
    }

    if (cycle.expiredRestore) return;
    if (cycle.automaticDeferred && !cycle.automaticAttempted) {
      beginAttempt(cycle, 'automatic');
      return;
    }
    if (cycle.visibilityRetryAvailable && !cycle.visibilityAttempted) {
      beginAttempt(cycle, 'visibility');
    }
  }

  function schedule(cycle, renewed) {
    const remaining = Math.max(0, cycle.expires - now());
    const normalDelay = Math.max(0, remaining - renewalLeadMs);
    const renewedDelay = Math.max(normalDelay, remaining * 0.25);
    cycle.timer = setTimer(() => {
      cycle.timer = undefined;
      if (!isEnabledAndConnected(cycle)) return;
      if (!isVisible()) {
        cycle.automaticDeferred = true;
        notifyWaiting(cycle, 'tab-hidden');
        return;
      }
      beginAttempt(cycle, 'automatic');
    }, Math.min(maximumTimerDelay, renewed ? renewedDelay : normalDelay));
  }

  function arm(authorization, {expired = false, renewed = false} = {}) {
    if (activeCycle?.auth === authorization && activeCycle.expires === Number(authorization?.expires)
      && activeCycle.expiredRestore === expired) return;

    if (activeCycle) stopCycle(activeCycle);
    if (!authorization || !gate(isEnabled) || !gate(isConnected)) return;

    const expires = Number(authorization.expires);
    if (!Number.isFinite(expires)) return;
    const expiredRestore = expired || expires <= now();
    const cycle = {
      auth: authorization,
      expires,
      generation: ++generation,
      expiredRestore,
      automaticAttempted: false,
      automaticDeferred: false,
      gestureAttempted: false,
      visibilityAttempted: false,
      visibilityRetryAvailable: false,
      visibilityPending: false,
      waiting: false,
      timer: undefined,
      gestureListenersInstalled: false,
      visibilityListenerInstalled: false,
      onGesture: event => handleGesture(cycle, event),
      onVisibilityChange: () => handleVisibilityChange(cycle),
      preparation: undefined,
      tokenIdleCleanup: undefined,
    };
    activeCycle = cycle;
    installVisibilityListener(cycle);

    prepareCycle(cycle);

    if (expiredRestore) {
      notifyWaiting(cycle, 'expired-session');
      return;
    }
    schedule(cycle, renewed);
  }

  function cancel() {
    if (!activeCycle) return;
    stopCycle(activeCycle);
  }

  return {
    arm,
    cancel,
    get isInFlight() { return Boolean(inFlightAttempt); },
    get isWaiting() { return Boolean(activeCycle?.waiting); },
  };
}
