const focusable = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

// Positive tabindex values, when present, precede controls in document order.
export function drawerTabOrder(controls) {
  const enabled = controls.filter(control => control.tabIndex >= 0 && !control.disabled && !control.hidden);
  return enabled.filter(control => {
    if (!control.radioGroup) return true;
    const group = enabled.filter(candidate => candidate.radioGroup === control.radioGroup);
    return control === (group.find(candidate => candidate.checked) ?? group[0]);
  }).sort((first, second) => (first.tabIndex || Infinity) - (second.tabIndex || Infinity));
}

export function drawerTabStop(ordered, active, backwards) {
  const edge = backwards ? ordered[0] : ordered.at(-1);
  if (!ordered.includes(active) || active === edge) return backwards ? ordered.at(-1) : ordered[0];
}

export function drawerFocusTarget(opener, fallback) {
  for (const source of [opener, fallback]) {
    const control = typeof source === 'function' ? source() : source;
    if (control?.isConnected && !control.disabled && !control.hidden
        && !control.closest?.('[hidden], [inert]')) return control;
  }
}

function inside(rect, {clientX, clientY}) {
  return clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
}

export function setupDrawer(dialog, {onDismiss} = {}) {
  const doc = dialog.ownerDocument;
  const heading = doc.getElementById(dialog.getAttribute('aria-labelledby'));
  let returnFocus;
  let backdropPointer;

  function tabStops() {
    const groups = new Map();
    const controls = [...dialog.querySelectorAll(focusable)].map(element => {
      let radioGroup;
      if (element.type === 'radio' && element.name) {
        const owner = element.form ?? dialog;
        if (!groups.has(owner)) groups.set(owner, new Map());
        const names = groups.get(owner);
        if (!names.has(element.name)) names.set(element.name, Symbol());
        radioGroup = names.get(element.name);
      }
      return {
        element,
        radioGroup,
        checked: element.checked,
        tabIndex: element.tabIndex,
        disabled: element.matches(':disabled'),
        hidden: !element.getClientRects().length || Boolean(element.closest('[aria-hidden="true"], [inert]'))
          || doc.defaultView.getComputedStyle(element).visibility !== 'visible',
      };
    });
    return drawerTabOrder(controls).map(control => control.element);
  }

  function open(opener = doc.activeElement, initialFocus = dialog.querySelector('[autofocus]') ?? heading) {
    if (dialog.open) {
      dialog.classList.remove('is-closing');
      return;
    }
    returnFocus = opener;
    dialog.showModal();
    const control = initialFocus?.matches('select[aria-hidden="true"]')
      ? initialFocus.nextElementSibling : initialFocus;
    (control ?? tabStops()[0])?.focus();
  }

  function close() {
    if (!dialog.open || dialog.classList.contains('is-closing')) return;
    dialog.classList.add('is-closing');
    const finish = () => { if (dialog.open && dialog.classList.contains('is-closing')) dialog.close(); };
    const animations = dialog.getAnimations?.().filter(animation => animation.animationName === 'drawer-leave');
    if (animations?.length) void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
    else finish();
  }

  function dismiss() {
    if (onDismiss) onDismiss();
    else close();
  }

  dialog.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Tab') return;
    const stops = tabStops();
    const next = drawerTabStop(stops, doc.activeElement, event.shiftKey);
    if (!next && stops.length) return;
    event.preventDefault();
    (next ?? heading)?.focus();
  });
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-drawer-close]')) dismiss();
  });
  dialog.addEventListener('cancel', event => {
    if (event.defaultPrevented) return;
    event.preventDefault();
    dismiss();
  });
  dialog.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    backdropPointer = event.target === dialog && !inside(dialog.getBoundingClientRect(), event) ? event.pointerId : undefined;
  });
  dialog.addEventListener('pointerup', event => {
    if (event.pointerId !== backdropPointer) return;
    backdropPointer = undefined;
    if (event.target === dialog && !inside(dialog.getBoundingClientRect(), event)) dismiss();
  });
  dialog.addEventListener('pointercancel', () => { backdropPointer = undefined; });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    dialog.classList.remove('is-closing');
    backdropPointer = undefined;
    drawerFocusTarget(returnFocus)?.focus({preventScroll: true});
    returnFocus = undefined;
  });

  return {open, close};
}
