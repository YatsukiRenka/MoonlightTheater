export const MASK_REDRAW_TEXT_LIMIT = 200;

export function availableMaskRedrawRows(rows = []) {
  return rows.filter(row => row && typeof row.id === 'string' && row.id
    && typeof row.label === 'string' && row.label.trim()
    && typeof row.value === 'string' && row.value.trim()
    && typeof row.prompt === 'string' && row.prompt.trim());
}

export function normalizeMaskRedrawSelection(selection = {}, rows = []) {
  const selectedIds = new Set(Array.isArray(selection.rowIds) ? selection.rowIds : []);
  const availableRows = availableMaskRedrawRows(rows);
  return {
    rowIds: availableRows.filter(row => selectedIds.has(row.id)).map(row => row.id),
    text: typeof selection.text === 'string' ? selection.text.slice(0, MASK_REDRAW_TEXT_LIMIT) : '',
  };
}

export function maskRedrawSummary(selection, rows, t) {
  const normalized = normalizeMaskRedrawSelection(selection, rows);
  const labels = availableMaskRedrawRows(rows)
    .filter(row => normalized.rowIds.includes(row.id))
    .map(row => row.label);
  return labels.length
    ? t('重画内容：{items}', {items: labels.join(t('、'))})
    : normalized.text.trim()
      ? t('重画内容：{items}', {items: t('补充说明')})
      : t('重画内容：未选择');
}

export function mountMaskRedrawContent(root, {t, onChange} = {}) {
  if (!root) throw new TypeError('Mask redraw content root is required');

  const documentObject = root.ownerDocument ?? globalThis.document;
  const groups = documentObject.createElement('div');
  groups.className = 'mask-redraw-groups';
  const supplement = documentObject.createElement('label');
  supplement.className = 'mask-redraw-supplement';
  const supplementLabel = documentObject.createElement('span');
  supplementLabel.className = 'field-label';
  supplementLabel.textContent = t('补充说明');
  const supplementInput = documentObject.createElement('input');
  supplementInput.type = 'text';
  supplementInput.maxLength = MASK_REDRAW_TEXT_LIMIT;
  supplementInput.autocomplete = 'off';
  supplementInput.className = 'mask-redraw-supplement-input';
  supplement.append(supplementLabel, supplementInput);
  root.replaceChildren(groups, supplement);

  let rows = [];
  let selection = {rowIds: [], text: ''};
  let optionInputs = [];

  function collectSelection() {
    return normalizeMaskRedrawSelection({
      rowIds: optionInputs.filter(({input}) => input.checked).map(({row}) => row.id),
      text: supplementInput.value,
    }, rows);
  }

  function emitChange() {
    selection = collectSelection();
    onChange?.(selection);
  }

  function setSelection(nextSelection = {}) {
    selection = normalizeMaskRedrawSelection(nextSelection, rows);
    const selected = new Set(selection.rowIds);
    for (const {row, input} of optionInputs) input.checked = selected.has(row.id);
    if (supplementInput.value !== selection.text) supplementInput.value = selection.text;
  }

  function setRows(nextRows = []) {
    rows = availableMaskRedrawRows(nextRows);
    optionInputs = [];
    supplementLabel.textContent = t('补充说明');
    groups.replaceChildren();
    let currentGroup;
    let previousGroupKey = Symbol('initial-group');

    for (const row of rows) {
      const groupKey = row.groupId === undefined || row.groupId === null
        ? `label:${row.group ?? ''}` : `id:${row.groupId}`;
      if (groupKey !== previousGroupKey) {
        currentGroup = documentObject.createElement('fieldset');
        currentGroup.className = 'mask-redraw-group';
        if (row.group) {
          const legend = documentObject.createElement('legend');
          legend.textContent = row.group;
          currentGroup.append(legend);
        }
        groups.append(currentGroup);
        previousGroupKey = groupKey;
      }

      const label = documentObject.createElement('label');
      label.className = 'mask-redraw-option';
      const input = documentObject.createElement('input');
      input.type = 'checkbox';
      input.value = row.id;
      input.addEventListener('change', emitChange);
      const rowText = documentObject.createElement('span');
      rowText.className = 'mask-redraw-row-text';
      rowText.textContent = t('{label}：{value}', {label: row.label, value: row.value});
      label.append(input, rowText);
      currentGroup.append(label);
      optionInputs.push({row, input});
    }

    setSelection(selection);
  }

  supplementInput.addEventListener('input', emitChange);

  return {
    setRows,
    setSelection,
  };
}
