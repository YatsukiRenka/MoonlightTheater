// A drawn menu in front of a native <select>. The select stays the source of truth:
// choosing an option sets its value and dispatches the bubbling input and change events app code expects.
// Every single-choice select on the page is enhanced, including ones added later (dialogs, editors);
// code that sets .value, .selectedIndex, the options or disabled is mirrored without extra calls.
const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>';
const check = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const enhanced = new Map();
const openMenus = new Set();
const scrollOptions = {passive: true, capture: true};
let counter = 0;
let repositionListening = false;

function place(state) {
  const {trigger, menu} = state;
  const rect = trigger.getBoundingClientRect();
  const visual = globalThis.visualViewport;
  const viewportTop = visual?.offsetTop ?? 0;
  const topEdge = viewportTop + 8;
  const bottomEdge = viewportTop + (visual?.height ?? innerHeight) - 8;
  const belowTop = Math.max(topEdge, rect.bottom + 6);
  const aboveBottom = Math.min(bottomEdge, rect.top - 6);
  const below = Math.max(0, bottomEdge - belowTop);
  const above = Math.max(0, aboveBottom - topEdge);
  menu.style.minWidth = `${Math.min(rect.width, Math.max(0, innerWidth - 16))}px`;
  menu.style.setProperty('--select-available-height', `${Math.max(below, above)}px`);
  const {height} = menu.getBoundingClientRect();
  const openUp = below < height && above > below;
  menu.style.setProperty('--select-available-height', `${openUp ? above : below}px`);
  menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${openUp ? aboveBottom - height : belowTop}px`;
  menu.dataset.side = openUp ? 'up' : 'down';
}

function syncRepositionListeners() {
  if (openMenus.size && !repositionListening) {
    addEventListener('resize', repositionOpenMenus);
    addEventListener('scroll', repositionOpenMenus, scrollOptions);
    globalThis.visualViewport?.addEventListener('resize', repositionOpenMenus);
    globalThis.visualViewport?.addEventListener('scroll', repositionOpenMenus);
    repositionListening = true;
  } else if (!openMenus.size && repositionListening) {
    removeEventListener('resize', repositionOpenMenus);
    removeEventListener('scroll', repositionOpenMenus, scrollOptions);
    globalThis.visualViewport?.removeEventListener('resize', repositionOpenMenus);
    globalThis.visualViewport?.removeEventListener('scroll', repositionOpenMenus);
    repositionListening = false;
  }
}

function options(state) {
  return Array.from(state.menu.querySelectorAll('[role="option"]'));
}

function revealOption(menu, option) {
  const {top, bottom} = option.getBoundingClientRect();
  const visibleTop = menu.getBoundingClientRect().top + menu.clientTop;
  const visibleBottom = visibleTop + menu.clientHeight;
  if (top < visibleTop) menu.scrollTop -= visibleTop - top;
  else if (bottom > visibleBottom) menu.scrollTop += bottom - visibleBottom;
}

function focusOption(state, option) {
  if (!option) return;
  for (const item of options(state)) item.tabIndex = item === option ? 0 : -1;
  option.focus({preventScroll: true});
  revealOption(state.menu, option);
}

function handleTypeAhead(state, event, items, current, focus) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing
    || event.key === ' ' || [...event.key].length !== 1) return false;
  event.preventDefault();
  event.stopPropagation();
  const key = event.key.normalize('NFKC').toLocaleLowerCase();
  const recent = event.timeStamp - (state.typedAt ?? -Infinity) <= 700;
  const previous = recent ? state.typed ?? '' : '';
  const repeated = previous && [...previous].every(letter => letter === key);
  const prefix = !previous || repeated ? key : previous + key;
  state.typed = repeated ? previous : prefix;
  state.typedAt = event.timeStamp;
  const start = Math.max(0, items.indexOf(current) + (!previous || repeated ? 1 : 0));
  const ordered = [...items.slice(start), ...items.slice(0, start)];
  const match = ordered.find(option => option.querySelector('.fs-label').textContent.trim()
    .normalize('NFKC').toLocaleLowerCase().startsWith(prefix));
  if (match) focus(state, match);
  return true;
}

const enabledOptions = state => options(state).filter(item => item.getAttribute('aria-disabled') !== 'true');

function choose(state, option) {
  const {select, trigger, menu} = state;
  if (!option || option.getAttribute('aria-disabled') === 'true') return;
  const changed = select.value !== option.dataset.value;
  select.value = option.dataset.value;
  refresh(select);
  if (menu.matches(':popover-open')) menu.hidePopover();
  trigger.focus();
  if (changed) {
    select.dispatchEvent(new Event('input', {bubbles: true, composed: true}));
    select.dispatchEvent(new Event('change', {bubbles: true}));
  }
}

export function refresh(select) {
  const state = enhanced.get(select);
  if (!state) return;
  const {trigger, menu, value} = state;
  const current = select.options[select.selectedIndex];
  value.textContent = current?.text ?? '';
  trigger.title = value.textContent;
  trigger.disabled = select.disabled;
  const describedBy = select.getAttribute('aria-describedby');
  if (describedBy === null) trigger.removeAttribute('aria-describedby');
  else trigger.setAttribute('aria-describedby', describedBy);
  menu.replaceChildren(...Array.from(select.options, (option, index) => {
    const item = document.createElement('div');
    item.role = 'option';
    item.className = 'fs-option';
    item.dataset.value = option.value;
    item.tabIndex = -1;
    item.style.setProperty('--i', index);
    item.setAttribute('aria-selected', String(option.selected));
    if (option.disabled) item.setAttribute('aria-disabled', 'true');
    item.innerHTML = `<span class="fs-label"></span>${check}`;
    item.querySelector('.fs-label').textContent = option.text;
    return item;
  }));
}

export function disposeSelect(select) {
  const state = enhanced.get(select);
  if (!state) return false;

  state.observer.disconnect();
  openMenus.delete(state);
  syncRepositionListeners();
  state.menu.removeEventListener('toggle', state.onToggle);
  state.menu.removeEventListener('click', state.onMenuClick);
  state.menu.removeEventListener('keydown', state.onMenuKeydown);
  state.trigger.removeEventListener('click', state.onTriggerClick);
  state.trigger.removeEventListener('pointerdown', state.onTriggerPointerdown);
  state.trigger.removeEventListener('keydown', state.onTriggerKeydown);
  select.removeEventListener('invalid', state.onInvalid);
  select.removeEventListener('change', state.onChange);
  state.form?.removeEventListener('reset', state.onFormReset);
  state.label?.removeEventListener('click', state.onLabelClick);
  if (state.menu.matches(':popover-open')) state.menu.hidePopover();

  state.trigger.setAttribute('aria-expanded', 'false');
  state.trigger.classList.remove('is-open');
  state.trigger.remove();
  state.menu.remove();

  if (state.original.tabIndex === null) select.removeAttribute('tabindex');
  else select.setAttribute('tabindex', state.original.tabIndex);
  if (state.original.ariaHidden === null) select.removeAttribute('aria-hidden');
  else select.setAttribute('aria-hidden', state.original.ariaHidden);
  if (!state.original.nativeClass) select.classList.remove('fs-native');
  for (const [key, descriptor] of state.original.properties) {
    if (descriptor) Object.defineProperty(select, key, descriptor);
    else Reflect.deleteProperty(select, key);
  }
  if (state.name) {
    if (state.original.nameId === null) state.name.removeAttribute('id');
    else state.name.setAttribute('id', state.original.nameId);
  }
  if (state.generatedName) state.generatedName.replaceWith(state.generatedText);

  enhanced.delete(select);
  return true;
}

export function disposeDetachedSelects() {
  for (const select of enhanced.keys()) {
    if (select.isConnected === false) disposeSelect(select);
  }
}

function repositionOpenMenus(event) {
  for (const state of openMenus) {
    if (state.select.isConnected === false) {
      disposeSelect(state.select);
    } else if (state.menu.matches(':popover-open')) {
      if (event?.target === state.menu) continue;
      place(state);
      const focused = document.activeElement;
      if (event?.type === 'resize' && focused?.role === 'option' && state.menu.contains(focused)) {
        revealOption(state.menu, focused);
      }
    } else {
      openMenus.delete(state);
    }
  }
  syncRepositionListeners();
}

export function enhanceSelect(select) {
  if (!select || enhanced.has(select) || typeof HTMLElement.prototype.showPopover !== 'function') return;
  const id = `fs${++counter}`;
  const label = select.closest('label');
  let name = label?.querySelector('.fs-name');
  let generatedName;
  let generatedText;
  if (label && !name) {
    name = label.querySelector('.mixed-label');
  }
  if (label && !name) {
    const text = Array.from(label.childNodes).find(node => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim());
    if (text) {
      name = document.createElement('span');
      name.className = 'fs-name';
      text.replaceWith(name);
      name.append(text);
      generatedName = name;
      generatedText = text;
    }
  }
  const originalNameId = name?.getAttribute('id') ?? null;
  if (name) name.id ||= `${id}-name`;

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'fs-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', `${id}-menu`);
  trigger.innerHTML = `<span class="fs-value" id="${id}-value"></span>${chevron}`;
  if (name) trigger.setAttribute('aria-labelledby', `${name.id} ${id}-value`);
  const menu = document.createElement('div');
  menu.id = `${id}-menu`;
  menu.className = 'fs-menu';
  menu.role = 'listbox';
  menu.popover = 'auto';
  if (name) menu.setAttribute('aria-labelledby', name.id);

  const state = {
    select, trigger, menu, label, name, generatedName, generatedText,
    value: trigger.querySelector('.fs-value'),
    original: {
      tabIndex: select.getAttribute('tabindex'),
      ariaHidden: select.getAttribute('aria-hidden'),
      nativeClass: select.classList.contains('fs-native'),
      nameId: originalNameId,
      properties: ['value', 'selectedIndex'].map(key => [key, Object.getOwnPropertyDescriptor(select, key)]),
    },
  };
  select.classList.add('fs-native');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  select.after(trigger, menu);
  enhanced.set(select, state);
  refresh(select);

  state.onLabelClick = event => {
    if (event.target === select || trigger.contains(event.target) || menu.contains(event.target)) return;
    event.preventDefault();
    trigger.focus();
  };
  const open = () => {
    if (trigger.disabled) return;
    menu.showPopover();
    place(state);
    const items = enabledOptions(state);
    focusOption(state, items.find(item => item.getAttribute('aria-selected') === 'true') ?? items[0]);
  };
  state.onTriggerClick = event => {
    const wasDismissedByPointerdown = event.detail > 0 && state.triggerWasOpenOnPointerdown;
    state.triggerWasOpenOnPointerdown = false;
    if (wasDismissedByPointerdown) {
      if (menu.matches(':popover-open')) menu.hidePopover();
      return;
    }
    if (menu.matches(':popover-open')) menu.hidePopover();
    else open();
  };
  state.onTriggerPointerdown = event => {
    state.triggerWasOpenOnPointerdown = event.button === 0 && menu.matches(':popover-open');
  };
  state.onTriggerKeydown = event => {
    const items = enabledOptions(state);
    if (handleTypeAhead(state, event, items, items.find(item => item.getAttribute('aria-selected') === 'true'), choose)) return;
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
      event.preventDefault();
      open();
    }
  };
  state.onToggle = event => {
    const isOpen = event.newState === 'open';
    trigger.setAttribute('aria-expanded', String(isOpen));
    trigger.classList.toggle('is-open', isOpen);
    if (isOpen) {
      openMenus.add(state);
      syncRepositionListeners();
    } else {
      openMenus.delete(state);
      syncRepositionListeners();
    }
  };
  state.onMenuClick = event => choose(state, event.target.closest('[role="option"]'));
  state.onMenuKeydown = event => {
    const items = enabledOptions(state);
    if (handleTypeAhead(state, event, items, document.activeElement, focusOption)) return;
    const index = items.indexOf(document.activeElement);
    const move = {ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1}[event.key];
    if (move !== undefined) {
      event.preventDefault();
      focusOption(state, items[Math.max(0, Math.min(items.length - 1, move))]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(state, document.activeElement.closest('[role="option"]'));
    } else if (event.key === 'Tab') {
      menu.hidePopover();
    } else if (event.key === 'Escape') {
      trigger.focus();
    }
  };
  state.onInvalid = () => trigger.focus();
  state.onChange = () => refresh(select);
  state.form = select.form;
  state.onFormReset = () => setTimeout(() => refresh(select), 0);

  label?.addEventListener('click', state.onLabelClick);
  trigger.addEventListener('click', state.onTriggerClick);
  trigger.addEventListener('pointerdown', state.onTriggerPointerdown);
  trigger.addEventListener('keydown', state.onTriggerKeydown);
  menu.addEventListener('toggle', state.onToggle);
  menu.addEventListener('click', state.onMenuClick);
  menu.addEventListener('keydown', state.onMenuKeydown);
  select.addEventListener('invalid', state.onInvalid);
  select.addEventListener('change', state.onChange);
  state.form?.addEventListener('reset', state.onFormReset);
  for (const key of ['value', 'selectedIndex']) {
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, key);
    Object.defineProperty(select, key, {
      configurable: true,
      get() { return native.get.call(this); },
      set(next) { native.set.call(this, next); refresh(this); },
    });
  }
  state.observer = new MutationObserver(() => refresh(select));
  state.observer.observe(select, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'selected', 'label', 'aria-describedby']});
  if (select.autofocus || document.activeElement === select) trigger.focus();
}

const eligible = select => !select.multiple && !(select.size > 1) && !select.closest('[data-native-select]');

export function enhanceAll(root = document) {
  for (const select of root.querySelectorAll('select')) if (eligible(select)) enhanceSelect(select);
}

if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  enhanceAll();
  new MutationObserver(records => {
    if (records.some(record => record.removedNodes.length)) disposeDetachedSelects();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches('select')) { if (eligible(node)) enhanceSelect(node); } else enhanceAll(node);
      }
    }
  }).observe(document.body, {childList: true, subtree: true});
}
