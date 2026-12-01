import {icon} from '../ui/icons.mjs';
import {localizedText, pool, replaceColorPlaceholders, rowShortName} from '../engine/engine.mjs';
import {matchesBuiltInText} from '../engine/ephemeris.mjs';
import {materialText} from '../ui/i18n.mjs';

const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const languages = ['zh', 'en', 'ja'];

export function filterCastChoices(
  choices,
  query,
  displayText = choice => choice.zh,
  englishText = choice => choice.en,
  descriptionText = () => '',
) {
  const needle = normalize(query);
  if (!needle) return [...choices];
  return choices.filter(choice => [
    choice.zh,
    choice.en,
    choice.ja,
    ...languages.map(language => displayText(choice, language)),
    ...languages.map(language => descriptionText(choice, language)),
    englishText(choice),
  ].some(text => normalize(text).includes(needle)));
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
  if (event.isComposing || event.keyCode === 229) return 'ignore';
  if (event.key === 'Escape') return 'close';
  if (event.key === 'Tab') return 'leave';
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 'ignore';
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

export function castSheetTabOrder(closeButton, search, manualControls, manualOpen) {
  return [closeButton, ...(manualOpen ? manualControls : [search])];
}

export function castSheetBottomInset(layoutHeight, visualHeight, visualOffset) {
  return Math.max(0, layoutHeight - visualHeight - visualOffset);
}

export function prefillManualEditor(
  choice,
  language,
  displayText = item => item?.[language] || item?.zh || '',
  englishText = item => item?.en || ''
) {
  const languageValue = choice?.[language];
  const value = typeof languageValue === 'string' && languageValue.trim()
    ? languageValue
    : String(displayText(choice) ?? '');
  const english = language !== 'en' && choice?.manual
    ? String(englishText(choice) ?? '').trim()
    : '';
  return {value, english: english && english !== value.trim() ? english : ''};
}

export function paletteChoicePresentation(choice, language, description = item => item?.[language] || '') {
  if (!choice?.colors || typeof choice.colors !== 'object') return null;
  const name = localizedText(choice.name, language);
  const detail = description(choice, language);
  return {
    name: name || detail,
    description: detail,
    inks: ['main', 'sub', 'accent'].map(role => choice.colors[role]?.hex ?? 'transparent'),
  };
}

export function namedChoicePresentation(
  choice,
  language,
  description = (item, activeLanguage) => materialText(item, activeLanguage),
) {
  const name = localizedText(choice?.name, language);
  if (!name.trim()) return null;
  return {name, description: description(choice, language)};
}

export function castWeightLabel(row, share, fixedLabel = '') {
  return row?.weighted ? share ?? fixedLabel : '';
}

export function castEntryText({key, selection, entry, profile, manual, language, preferName = false, schemaOneBase}) {
  if (!entry) return '';
  let value = materialText(entry, language);
  if (preferName && (profile.schemaVersion === 2 || schemaOneBase
    && matchesBuiltInText(entry, pool(schemaOneBase, key, selection)?.find(choice => choice.id === entry.id)))) {
    value = rowShortName(profile, key, entry, language) || value;
  }
  return replaceColorPlaceholders(profile, selection, value, language, manual);
}

export function swatches(inks) {
  const strip = document.createElement('span');
  strip.className = 'swatches';
  for (const ink of inks) {
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.backgroundColor = ink;
    strip.append(swatch);
  }
  return strip;
}

function choiceCopy(name, presentation) {
  const {description} = presentation;
  const copy = document.createElement('span');
  copy.className = 'cast-editor__palette-copy';
  copy.append(name);
  if (description && description !== presentation.name) {
    const detail = document.createElement('span');
    detail.className = 'cast-editor__palette-description';
    detail.textContent = description;
    copy.append(detail);
  }
  return copy;
}

function prepareChoiceDescription(option, presentation) {
  if (!presentation) return false;
  option.classList.add('cast-editor__option--palette');
  option.title = presentation.description;
  if (presentation.description) option.setAttribute('aria-description', presentation.description);
  return true;
}

export function renderNamedChoice(option, name, presentation) {
  if (!prepareChoiceDescription(option, presentation)) return false;
  option.append(choiceCopy(name, presentation));
  return true;
}

export function renderPaletteChoice(option, name, presentation) {
  if (!prepareChoiceDescription(option, presentation)) return false;
  const colors = swatches(presentation.inks);
  colors.setAttribute('aria-hidden', 'true');
  option.append(colors, choiceCopy(name, presentation));
  return true;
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

export function castPopoverViewport(viewportHeight, mainBounds, viewportTop = 0) {
  const viewportBottom = viewportTop + viewportHeight;
  return {
    top: Math.max(viewportTop, mainBounds?.top ?? viewportTop),
    bottom: Math.min(viewportBottom, mainBounds?.bottom ?? viewportBottom),
  };
}

export function castPopoverHorizontalBounds(viewportWidth, settingsBounds) {
  const left = Math.max(8, settingsBounds?.left ?? 0);
  const right = Math.min(viewportWidth - 8, settingsBounds?.right ?? viewportWidth);
  return {left, right, width: Math.max(0, right - left)};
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
  t = text => text,
  displayText = choice => choice.zh,
  renderChoice,
  englishText = choice => choice?.en || '',
  descriptionText = () => '',
  manualFallbackText = displayText,
  weightLabel = choice => choice.weightLabel || '',
  manualTextLimit = 240,
  getHorizontalBoundary = () => null,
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
  const usePopover = !coarse && typeof panel.showPopover === 'function';
  if (usePopover) panel.popover = 'manual';
  panel.id = panelId;
  let activeLanguage = getLanguage();
  const title = t('设置{label}', {label: getLabel()});
  panel.dataset.key = key;
  let closeButton;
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
  let rowObserver;
  const main = row.closest('main');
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

  const revealActive = () => {
    const active = listbox.children[activeIndex];
    if (!active || listbox.hidden) return;
    const optionBounds = active.getBoundingClientRect();
    const listBounds = listbox.getBoundingClientRect();
    const optionTop = optionBounds.top - listBounds.top + listbox.scrollTop;
    const optionBottom = optionTop + active.offsetHeight;
    const visibleTop = listbox.scrollTop;
    const visibleBottom = visibleTop + listbox.clientHeight;
    if (optionTop < visibleTop) listbox.scrollTop = optionTop;
    else if (optionBottom > visibleBottom) listbox.scrollTop = optionBottom - listbox.clientHeight;
  };

  const updateActive = () => {
    const active = listbox.children[activeIndex];
    if (active) search.setAttribute('aria-activedescendant', active.id);
    else search.removeAttribute('aria-activedescendant');
    for (const [index, option] of [...listbox.children].entries()) {
      option.classList.toggle('is-active', index === activeIndex);
    }
    revealActive();
  };

  const renderChoices = () => {
    visibleChoices = filterCastChoices(optionChoices, search.value, displayText, englishText, descriptionText);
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
      if (!renderChoice?.(choice, activeLanguage, option, name)) option.append(name);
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
    const viewportWidth = window.innerWidth;
    const rowBounds = row.getBoundingClientRect();
    const visual = window.visualViewport;
    const viewport = castPopoverViewport(visual?.height ?? window.innerHeight, main?.getBoundingClientRect(), visual?.offsetTop);
    const horizontal = castPopoverHorizontalBounds(viewportWidth, getHorizontalBoundary());
    if (rowBounds.bottom <= viewport.top || rowBounds.top >= viewport.bottom
      || rowBounds.right <= 0 || rowBounds.left >= viewportWidth || horizontal.width === 0) {
      closeForHiddenRow();
      return;
    }
    const bounds = trigger.getBoundingClientRect();
    const topEdge = viewport.top + 8;
    const bottomEdge = viewport.bottom - 8;
    const belowTop = Math.max(topEdge, bounds.bottom);
    const aboveBottom = Math.min(bottomEdge, bounds.top);
    const below = Math.max(0, bottomEdge - belowTop);
    const above = Math.max(0, aboveBottom - topEdge);
    panel.style.setProperty('--cast-editor-available-height', `${Math.max(below, above)}px`);
    panel.style.maxWidth = `${horizontal.width}px`;
    const panelBounds = panel.getBoundingClientRect();
    const placeAbove = below < panelBounds.height && above > below;
    panel.style.setProperty('--cast-editor-available-height', `${placeAbove ? above : below}px`);
    const top = placeAbove ? aboveBottom - panelBounds.height : belowTop;
    const left = Math.max(horizontal.left, Math.min(bounds.left, horizontal.right - panelBounds.width));
    panel.style.top = `${top}px`;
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
    if (hadFocus) main?.focus({preventScroll: true});
  };

  const openManual = choice => {
    manualChoice = choice;
    manualLanguage = activeLanguage;
    const prefill = prefillManualEditor(choice, activeLanguage, manualFallbackText, englishText);
    valueInput.value = prefill.value;
    englishInput.value = prefill.english;
    englishLabel.hidden = manualLanguage === 'en';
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
    positionPanel();
    if (!closed) revealActive();
  }

  const onDocumentClick = event => {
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
          ? castSheetTabOrder(closeButton, search, [], false)
          : castSheetTabOrder(closeButton, search, [backButton, valueInput, englishInput, manualSubmit], true);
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
  const resizePanel = () => {
    positionPanel();
    if (!closed) revealActive();
  };
  window.addEventListener('resize', resizePanel, {signal});
  window.visualViewport?.addEventListener('resize', resizePanel, {signal});
  window.visualViewport?.addEventListener('scroll', positionPanel, {signal});

  if (coarse) {
    let composing = false;
    panel.addEventListener('compositionstart', () => { composing = true; });
    panel.addEventListener('compositionend', () => { composing = false; });
    closeButton.addEventListener('click', () => close());
    panel.addEventListener('cancel', event => {
      event.preventDefault();
      if (!composing) close();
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
    rowObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) closeForHiddenRow();
    });
    rowObserver.observe(row);
  }

  if (usePopover) panel.showPopover();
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
