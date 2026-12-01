export function createPointerReadingState() {
  let targetKey = null;
  let hoveredKey = null;
  let focusedKey = null;
  let source = null;

  function snapshot() {
    const readingKey = source === 'focus' ? focusedKey : source === 'hover' ? hoveredKey : null;
    return {
      targetKey,
      readingKey,
    };
  }

  function hover(key) {
    hoveredKey = key ?? null;
    if (hoveredKey !== null) {
      targetKey = hoveredKey;
      source = 'hover';
    } else if (source === 'hover') {
      source = focusedKey === null ? null : 'focus';
      if (focusedKey !== null) targetKey = focusedKey;
    }
    return snapshot();
  }

  function focus(key) {
    focusedKey = key ?? null;
    if (focusedKey !== null) {
      targetKey = focusedKey;
      source = 'focus';
    } else if (source === 'focus') {
      source = hoveredKey === null ? null : 'hover';
      if (hoveredKey !== null) targetKey = hoveredKey;
    }
    return snapshot();
  }

  function pageChanged() {
    hoveredKey = null;
    focusedKey = null;
    source = null;
    return snapshot();
  }

  function reset() {
    targetKey = null;
    hoveredKey = null;
    focusedKey = null;
    source = null;
    return snapshot();
  }

  return {
    current: snapshot,
    hover,
    focus,
    leave: () => hover(null),
    blur: () => focus(null),
    pageChanged,
    reset,
  };
}
