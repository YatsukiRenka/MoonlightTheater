import {icon} from './icons.mjs';

const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();

export function filterCastChoices(choices, query, displayText = choice => choice.zh, englishText = choice => choice.en) {
  const needle = normalize(query);
  if (!needle) return [...choices];
  return choices.filter(choice => [choice.zh, choice.en, choice.ja, displayText(choice), englishText(choice)]
    .some(text => normalize(text).includes(needle)));
}

export function moveCastEditorActive(index, count, key) {
  if (!count) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return index < 0 ? 0 : (index + 1) % count;
  if (key === 'ArrowUp') return index < 0 ? count - 1 : (index - 1 + count) % count;
  return index >= 0 && index < count ? index : -1;
}

export function castEditorKeyAction(event) {
  if (event.key === 'Escape') return 'close';
  if (event.key === 'Tab') return 'leave';
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 'ignore';
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return 'move';
  if (event.key === 'Enter') return 'activate';
  return 'ignore';
}

export function castSheetTabWrap(controls, active, backwards) {
  const first = controls[0];
  const last = controls.at(-1);
  if (backwards && active === first) return last;
  if (!backwards && active === last) return first;
}

export function castSheetTabOrder(languageButtons, closeButton, search, manualControls, manualOpen) {
  return [closeButton, ...languageButtons, ...(manualOpen ? manualControls : [search])];
}

export function castSheetLanguageOptions(activeLanguage) {
  return [
    {code: 'zh', endonym: '中文', lang: 'zh-CN'},
    {code: 'en', endonym: 'English', lang: 'en'},
    {code: 'ja', endonym: '日本語', lang: 'ja'},
  ].map(option => ({...option, pressed: option.code === activeLanguage}));
}

export function castSheetBottomInset(layoutHeight, visualHeight, visualOffset) {
  return Math.max(0, layoutHeight - visualHeight - visualOffset);
}

export function prefillManualEditor(choice, language, englishText = item => item?.en || '') {
  const english = String(englishText(choice) ?? '').trim();
  const englishHasHan = /\p{Script=Han}/u.test(english);
  const englishHasLatin = /\p{Script=Latin}/u.test(english);
  return {
    value: language === 'zh' ? choice?.zh ?? '' : englishHasHan && !englishHasLatin ? '' : english,
    english: language === 'zh' && choice?.manual && choice.en !== choice.zh ? choice.en : ''
  };
}

let editorSequence = 0;

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function isCoarsePointer() {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
}

function selectedChoice(choice, current, isAuto) {
  if (choice.auto) return isAuto;
  if (isAuto) return false;
  return choice.id === current?.id;
}

export function mountCastEditor({
  trigger,
  row,
  key,
  label = key,
  choices,
  current,
  isAuto = false,
  language = 'zh',
  getLanguage = () => language,
  getLabel = () => label,
  onLanguageChange = () => {},
  t = text => text,
  displayText = choice => choice.zh,
  englishText = choice => choice?.en || '',
  weightLabel = choice => choice.weightLabel || '',
  manualTextLimit = 240,
  onChoose = () => {},
  onManual = () => {},
  onError = error => error?.message || String(error),
  onClose = () => {}
}) {
  const panelId = `cast-editor-${++editorSequence}`;
  const listboxId = `${panelId}-options`;
  const optionChoices = [...choices];
  const manualOption = {manualAction: true};
  const coarse = isCoarsePointer();
  const panel = makeElement(coarse ? 'dialog' : 'section', 'cast-editor');
  panel.id = panelId;
  let activeLanguage = getLanguage();
  const title = t('设置{label}', {label: getLabel()});
  panel.dataset.key = key;
  let closeButton;
  let languageControls;
  if (coarse) {
    panel.dataset.sheet = 'true';
    panel.setAttribute('closedby', 'any');
    const header = makeElement('div', 'cast-editor__sheet-header');
    const heading = makeElement('h2', 'cast-editor__sheet-title', title);
    heading.id = `${panelId}-title`;
    panel.setAttribute('aria-labelledby', heading.id);
    closeButton = makeElement('button', 'icon-btn cast-editor__close');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', t('关闭'));
    closeButton.innerHTML = icon('x');
    header.append(heading, closeButton);
    panel.append(header);
    languageControls = makeElement('div', 'langs cast-editor__languages');
    languageControls.setAttribute('role', 'group');
    languageControls.setAttribute('aria-label', t('页面语言'));
    for (const {code, endonym, lang, pressed} of castSheetLanguageOptions(activeLanguage)) {
      const button = makeElement('button', '', endonym);
      button.type = 'button';
      button.dataset.uiLang = code;
      button.setAttribute('lang', lang);
      button.setAttribute('aria-label', endonym);
      button.setAttribute('aria-pressed', String(pressed));
      languageControls.append(button);
    }
    panel.append(languageControls);
  } else {
    panel.setAttribute('aria-label', title);
  }
  const searchLabel = makeElement('label', 'field cast-editor__search-label');
  const searchHint = makeElement('span', 'vh', t('搜索素材'));
  searchHint.id = `${panelId}-search-label`;
  const search = makeElement('input', 'cast-editor__search');
  search.type = 'search';
  search.autofocus = coarse;
  search.autocomplete = 'off';
  search.placeholder = t('搜索素材');
  search.setAttribute('role', 'combobox');
  search.setAttribute('aria-autocomplete', 'list');
  search.setAttribute('aria-expanded', 'true');
  search.setAttribute('aria-controls', listboxId);
  search.setAttribute('aria-haspopup', 'listbox');
  searchLabel.append(searchHint, search);
  const listbox = makeElement('div', 'cast-editor__options');
  listbox.id = listboxId;
  listbox.setAttribute('role', 'listbox');
  listbox.setAttribute('aria-labelledby', searchHint.id);
  const emptyState = makeElement('p', 'cast-editor__empty', t('无匹配素材'));
  emptyState.hidden = true;

  const manualForm = makeElement('form', 'cast-editor__manual');
  manualForm.hidden = true;
  manualForm.noValidate = true;
  const manualTitle = makeElement('h3', 'cast-editor__manual-title', t('手动填写'));
  const backButton = makeElement('button', 'cast-editor__back', t('从素材中选择'));
  backButton.type = 'button';
  const valueLabel = makeElement('label', 'settinglabel');
  valueLabel.append(document.createTextNode(t('手动输入')));
  const valueInput = makeElement('input');
  valueInput.type = 'text';
  valueInput.required = true;
  valueInput.maxLength = manualTextLimit;
  const englishLabel = makeElement('label', 'settinglabel');
  englishLabel.append(document.createTextNode(t('英文（选填）')));
  const englishInput = makeElement('input');
  englishInput.type = 'text';
  englishInput.maxLength = manualTextLimit;
  englishInput.placeholder = t('留空使用输入的文字');
  valueLabel.append(valueInput);
  englishLabel.append(englishInput);
  const manualSubmit = makeElement('button', 'copy', t('使用手动输入'));
  manualSubmit.type = 'submit';
  const manualError = makeElement('p', 'note cast-editor__error');
  manualError.setAttribute('role', 'alert');
  manualError.setAttribute('aria-live', 'assertive');
  manualError.hidden = true;
  manualForm.append(manualTitle, backButton, valueLabel, englishLabel, manualSubmit);
  panel.append(searchLabel, listbox, emptyState, manualError, manualForm);

  const listeners = new AbortController();
  if (languageControls) {
    languageControls.addEventListener('click', event => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest('button[data-ui-lang]');
      if (button && languageControls.contains(button)) onLanguageChange(button.dataset.uiLang);
    }, {signal: listeners.signal});
  }
  let rowObserver;
  const anchor = coarse ? document.body : trigger.closest('.c-val') || trigger.parentElement || row;
  anchor.append(panel);
  trigger.setAttribute('aria-haspopup', coarse ? 'dialog' : 'listbox');
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', coarse ? panelId : listboxId);

  let visibleChoices = [];
  let activeIndex = -1;
  let manualChoice = current;
  let manualLanguage = activeLanguage;
  let closed = false;
  let openingFrame = 0;

  const updateActive = () => {
    const active = listbox.children[activeIndex];
    if (active) search.setAttribute('aria-activedescendant', active.id);
    else search.removeAttribute('aria-activedescendant');
    for (const [index, option] of [...listbox.children].entries()) {
      option.classList.toggle('is-active', index === activeIndex);
    }
    if (active) {
      const optionBounds = active.getBoundingClientRect();
      const listBounds = listbox.getBoundingClientRect();
      const optionTop = optionBounds.top - listBounds.top + listbox.scrollTop;
      const optionBottom = optionTop + active.offsetHeight;
      const visibleTop = listbox.scrollTop;
      const visibleBottom = visibleTop + listbox.clientHeight;
      if (optionTop < visibleTop) listbox.scrollTop = optionTop;
      else if (optionBottom > visibleBottom) listbox.scrollTop = optionBottom - listbox.clientHeight;
    }
  };

  const renderChoices = () => {
    visibleChoices = filterCastChoices(optionChoices, search.value, displayText, englishText);
    listbox.replaceChildren();
    emptyState.hidden = visibleChoices.length > 0;
    const selectedIndex = visibleChoices.findIndex(choice => selectedChoice(choice, current, isAuto));
    activeIndex = selectedIndex >= 0 ? selectedIndex : 0;

    visibleChoices.forEach((choice, index) => {
      const option = makeElement('div', 'cast-editor__option');
      option.id = `${listboxId}-option-${index}`;
      option.dataset.index = String(index);
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(selectedChoice(choice, current, isAuto)));
      const name = makeElement('span', 'cast-editor__option-name', displayText(choice));
      const share = weightLabel(choice);
      option.append(name);
      if (share) {
        if (share.endsWith('%')) option.append(makeElement('span', 'vh', t('权重占比')));
        option.append(makeElement('span', 'cast-editor__weight', share));
      }
      listbox.append(option);
    });

    const manual = makeElement('div', 'cast-editor__option cast-editor__manual-option', t('手动填写'));
    manual.id = `${listboxId}-manual`;
    manual.dataset.manual = 'true';
    manual.setAttribute('role', 'option');
    manual.setAttribute('aria-selected', 'false');
    visibleChoices.push(manualOption);
    listbox.append(manual);
  };

  const positionSheet = () => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const bottom = castSheetBottomInset(window.innerHeight, viewport.height, viewport.offsetTop);
    panel.style.setProperty('--keyboard-inset', `${bottom}px`);
    panel.style.setProperty('--sheet-viewport-height', `${viewport.height}px`);
  };

  const positionPopover = event => {
    if (closed) return;
    if (event?.target instanceof Node && panel.contains(event.target)) return;
    if (!trigger.isConnected || !row.isConnected) {
      close();
      return;
    }
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const rowBounds = row.getBoundingClientRect();
    const masthead = document.querySelector('.masthead');
    const mastheadStyle = masthead ? window.getComputedStyle(masthead) : null;
    const stickyTop = mastheadStyle && ['sticky', 'fixed'].includes(mastheadStyle.position)
      ? masthead.getBoundingClientRect().height
      : 0;
    if (rowBounds.bottom <= stickyTop || rowBounds.top >= viewportHeight
      || rowBounds.right <= 0 || rowBounds.left >= viewportWidth) {
      closeForHiddenRow();
      return;
    }
    const bounds = trigger.getBoundingClientRect();
    const below = Math.max(0, viewportHeight - bounds.bottom - 8);
    const above = Math.max(0, bounds.top - stickyTop - 8);
    const available = Math.min(520, Math.max(below, above));
    panel.style.maxHeight = `${available}px`;
    const panelBounds = panel.getBoundingClientRect();
    const placeAbove = below < panelBounds.height && above > below;
    const top = placeAbove ? bounds.top - panelBounds.height : bounds.bottom;
    const left = Math.max(8, Math.min(bounds.left, viewportWidth - panelBounds.width - 8));
    panel.style.top = `${Math.max(stickyTop + 8, top)}px`;
    panel.style.left = `${left}px`;
  };

  const positionPanel = coarse ? positionSheet : positionPopover;

  const close = ({restoreFocus = coarse} = {}) => {
    if (closed) return;
    closed = true;
    if (openingFrame) window.cancelAnimationFrame(openingFrame);
    rowObserver?.disconnect();
    listeners.abort();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    if (coarse && panel.open) panel.close();
    panel.remove();
    onClose();
    if (restoreFocus && trigger.isConnected) trigger.focus({preventScroll: true});
  };

  const closeForHiddenRow = () => {
    const hadFocus = panel.contains(document.activeElement);
    close();
    if (hadFocus) row.closest('main')?.focus({preventScroll: true});
  };

  const openManual = choice => {
    manualChoice = choice;
    manualLanguage = activeLanguage;
    const prefill = prefillManualEditor(choice, activeLanguage, englishText);
    valueInput.value = prefill.value;
    englishInput.value = prefill.english;
    valueInput.removeAttribute('aria-invalid');
    englishInput.removeAttribute('aria-invalid');
    manualError.hidden = true;
    delete manualError.dataset.errorMessage;
    manualForm.hidden = false;
    searchLabel.hidden = true;
    listbox.hidden = true;
    emptyState.hidden = true;
    positionPanel();
    valueInput.focus({preventScroll: true});
  };

  const applyChoice = choice => {
    try {
      const result = onChoose(choice);
      if (result === false) return;
      close({restoreFocus: true});
    } catch (error) {
      showManualError(error);
    }
  };

  function showManualError(error) {
    manualError.dataset.errorMessage = (typeof error === 'string' ? error : error?.message) || '操作失败，请重试。';
    manualError.hidden = false;
    manualError.textContent = onError(error);
  }

  const onDocumentClick = event => {
    if (event.target instanceof Element && event.target.closest('[data-ui-lang]')) return;
    if (!panel.contains(event.target) && !trigger.contains(event.target)) close();
  };

  const onPanelKeydown = event => {
    const action = castEditorKeyAction(event);
    if (action === 'close') {
      event.preventDefault();
      close({restoreFocus: true});
      return;
    }
    if (action === 'leave') {
      if (coarse) {
        const controls = manualForm.hidden
          ? castSheetTabOrder([...languageControls.querySelectorAll('button')], closeButton, search, [], false)
          : castSheetTabOrder([...languageControls.querySelectorAll('button')], closeButton, search,
            [backButton, valueInput, englishInput, manualSubmit], true);
        const next = castSheetTabWrap(controls, event.target, event.shiftKey);
        if (next) {
          event.preventDefault();
          next.focus();
        }
      } else if (manualForm.hidden && event.target === search) {
        window.setTimeout(() => close(), 0);
      }
      return;
    }
    if (event.target !== search || manualForm.hidden === false) return;
    if (action === 'move') {
      event.preventDefault();
      activeIndex = moveCastEditorActive(activeIndex, visibleChoices.length, event.key);
      updateActive();
    } else if (action === 'activate') {
      event.preventDefault();
      const choice = visibleChoices[activeIndex];
      if (choice?.manualAction) openManual(current);
      else if (choice) applyChoice(choice);
    }
  };

  const onPanelFocusout = event => {
    if (event.relatedTarget instanceof Element && event.relatedTarget.closest('[data-ui-lang]')) return;
    if (!manualForm.hidden && event.relatedTarget && !panel.contains(event.relatedTarget)) close();
  };

  const refreshChoices = () => {
    manualError.hidden = true;
    renderChoices();
    positionPanel();
    if (!closed) updateActive();
  };

  function refreshLanguage() {
    activeLanguage = getLanguage();
    const nextTitle = t('设置{label}', {label: getLabel()});
    if (coarse) {
      panel.querySelector('.cast-editor__sheet-title').textContent = nextTitle;
      closeButton.setAttribute('aria-label', t('关闭'));
      languageControls.setAttribute('aria-label', t('页面语言'));
      for (const {code, pressed} of castSheetLanguageOptions(activeLanguage)) {
        languageControls.querySelector(`[data-ui-lang="${code}"]`)?.setAttribute('aria-pressed', String(pressed));
      }
    } else {
      panel.setAttribute('aria-label', nextTitle);
    }
    searchHint.textContent = t('搜索素材');
    search.placeholder = t('搜索素材');
    emptyState.textContent = t('无匹配素材');
    manualTitle.textContent = t('手动填写');
    backButton.textContent = t('从素材中选择');
    valueLabel.firstChild.nodeValue = t('手动输入');
    englishLabel.firstChild.nodeValue = t('英文（选填）');
    englishInput.placeholder = t('留空使用输入的文字');
    manualSubmit.textContent = t('使用手动输入');
    if (!manualError.hidden && manualError.dataset.errorMessage) {
      manualError.textContent = onError(new Error(manualError.dataset.errorMessage));
    }
    renderChoices();
    if (!manualForm.hidden) emptyState.hidden = true;
    positionPanel();
    updateActive();
  }

  search.addEventListener('input', refreshChoices);
  listbox.addEventListener('click', event => {
    const option = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
    if (!option || !listbox.contains(option)) return;
    if (option.dataset.manual === 'true') openManual(current);
    else applyChoice(visibleChoices[Number(option.dataset.index)]);
  });
  backButton.addEventListener('click', () => {
    manualForm.hidden = true;
    searchLabel.hidden = false;
    listbox.hidden = false;
    refreshChoices();
    search.focus({preventScroll: true});
  });
  manualForm.addEventListener('submit', event => {
    event.preventDefault();
    try {
      if (!valueInput.value.trim()) valueInput.setAttribute('aria-invalid', 'true');
      else valueInput.removeAttribute('aria-invalid');
      const result = onManual({
        value: valueInput.value,
        english: englishInput.value,
        language: manualLanguage,
        choice: manualChoice
      });
      if (result === false) return;
      close({restoreFocus: true});
    } catch (error) {
      valueInput.setAttribute('aria-invalid', 'true');
      showManualError(error);
    }
  });
  valueInput.addEventListener('input', () => {
    valueInput.removeAttribute('aria-invalid');
    manualError.hidden = true;
    delete manualError.dataset.errorMessage;
  });
  englishInput.addEventListener('input', () => {
    englishInput.removeAttribute('aria-invalid');
    manualError.hidden = true;
    delete manualError.dataset.errorMessage;
  });
  panel.addEventListener('keydown', onPanelKeydown);
  const {signal} = listeners;
  window.addEventListener('resize', positionPanel, {signal});
  window.visualViewport?.addEventListener('resize', positionPanel, {signal});
  window.visualViewport?.addEventListener('scroll', positionPanel, {signal});

  if (coarse) {
    closeButton.addEventListener('click', () => close());
    panel.addEventListener('cancel', event => {
      event.preventDefault();
      close();
    });
    panel.addEventListener('close', () => close());
    if (!('closedBy' in panel)) {
      // Backdrop pointer events are retargeted to the dialog.
      const outside = event => {
        const {left, right, top, bottom} = panel.getBoundingClientRect();
        return event.target === panel && (event.clientX < left || event.clientX >= right
          || event.clientY < top || event.clientY >= bottom);
      };
      let backdropPointer;
      panel.addEventListener('pointerdown', event => {
        if (event.isPrimary && event.button === 0) backdropPointer = outside(event) ? event.pointerId : undefined;
      });
      panel.addEventListener('pointerup', event => {
        if (event.pointerId !== backdropPointer) return;
        backdropPointer = undefined;
        if (outside(event)) close();
      });
      panel.addEventListener('pointercancel', event => {
        if (event.pointerId === backdropPointer) backdropPointer = undefined;
      });
    }
    renderChoices();
    positionSheet();
    panel.showModal();
    updateActive();
    return {close, refreshLanguage};
  }

  panel.addEventListener('focusout', onPanelFocusout);
  document.addEventListener('click', onDocumentClick, {capture: true, signal});
  document.addEventListener('scroll', positionPanel, {capture: true, passive: true, signal});
  if (typeof IntersectionObserver === 'function') {
    const masthead = document.querySelector('.masthead');
    const mastheadStyle = masthead ? window.getComputedStyle(masthead) : null;
    const topInset = mastheadStyle && ['sticky', 'fixed'].includes(mastheadStyle.position)
      ? Math.ceil(masthead.getBoundingClientRect().height)
      : 0;
    rowObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) closeForHiddenRow();
    }, {rootMargin: `-${topInset}px 0px 0px 0px`});
    rowObserver.observe(row);
  }

  refreshChoices();
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const showPanel = () => {
    if (closed) return;
    panel.classList.add('is-open');
    search.focus({preventScroll: true});
    positionPanel();
    if (!closed) updateActive();
  };
  if (reduceMotion) showPanel();
  else openingFrame = window.requestAnimationFrame(showPanel);

  return {close, refreshLanguage};
}
