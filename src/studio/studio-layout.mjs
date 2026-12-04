import {rowsFor} from '../engine/engine.mjs';

const STUDIO_GUTTER = 24;
export const STUDIO_SETTINGS_INSET = 24;
export const COMPACT_QUERY = '(max-width: 59.999em)';
export const COMPACT_SHORT_QUERY = '(max-width: 59.999em) and (orientation: landscape) and (max-height: 29.999em)';

export function studioRowSections(rows, groups) {
  if (groups) return groups.map(({id, label}) => ({id, label, rows: rows.filter(row => row.group === id)}));

  const firstGroupedRow = rows.findIndex(row => !row.lead);
  if (firstGroupedRow === -1) return [{id: null, label: '', rows}];
  return [
    {id: null, label: '', rows: rows.slice(0, firstGroupedRow)},
    {id: '', label: '其余设定', rows: rows.slice(firstGroupedRow)},
  ];
}

export function studioSettingSections(library, stored = library) {
  const currentRows = rowsFor(library, 'studio');
  const sections = studioRowSections(currentRows, library.schemaVersion === 2 ? library.groups : null);
  if (stored === library) return sections;

  // Saved casts can still have editable legacy rows, including locks the user must release.
  const currentIds = new Set(currentRows.map(row => row.id));
  const historical = studioRowSections(rowsFor(stored, 'studio'), stored.schemaVersion === 2 ? stored.groups : null);
  for (const section of historical) {
    const rows = section.rows.filter(row => !currentIds.has(row.id));
    if (!rows.length) continue;
    const current = sections.find(group => group.id === section.id);
    if (current) current.rows = [...current.rows, ...rows];
    else sections.push({...section, rows});
  }
  return sections;
}

// Pixel counterpart to the compact shell and moon seat in the mobile amendment.
// `rem` is the root font size over 16, matching the wide studio mirror below.
export function compactStudioLayout(width, rem = 1, layout = 'compact') {
  const compactShort = layout === 'compact-short';
  const margin = compactShort
    ? 16 * rem
    : Math.max(16 * rem, (width - 640 * rem) / 2);
  const bar = 56 * rem;
  return {
    layout: compactShort ? 'compact-short' : 'compact',
    margin,
    seat: {
      x: compactShort ? 44 * rem : margin,
      y: bar + (compactShort ? 4 * rem : 0),
      size: (compactShort ? 136 : 168) * rem,
    },
    bar,
  };
}

export function promptFocusDestination({open, compact, focusInControls, focusInPrompt}) {
  if (open && compact && focusInControls) return 'close';
  if (!open && focusInPrompt) return 'generate';
  return null;
}

// Pixel counterpart to the desktop tracks in studio.css, used by the sky pose.
// `rem` is the root font size over 16: the page's rem lengths shrink with it on small windows.
export function studioZones(width, promptOpen, rem = 1) {
  const margin = Math.min(72 * rem, Math.max(20 * rem, width * .04));
  const right = width - margin;
  const gutter = promptOpen ? STUDIO_GUTTER * rem : 0;
  const trackWidth = right - margin - gutter;
  const moonWidth = trackWidth * (promptOpen ? .2 : .4);
  const settingsStart = margin + moonWidth;
  const promptStart = promptOpen ? right - trackWidth * .4 : right;
  return {
    margin,
    moon: {x: margin, width: moonWidth},
    settings: {x: settingsStart, width: promptStart - gutter - settingsStart},
    prompt: {x: promptStart, width: right - promptStart},
  };
}

export function studioZonesAt(width, progress, rem = 1) {
  const closed = studioZones(width, false, rem);
  const open = studioZones(width, true, rem);
  const blend = (a, b) => a + (b - a) * progress;
  const track = name => ({
    x: blend(closed[name].x, open[name].x),
    width: blend(closed[name].width, open[name].width),
  });
  return {margin: closed.margin, moon: track('moon'), settings: track('settings'), prompt: track('prompt')};
}

export function isPromptLockEffective(preference, compact) {
  return preference === true && !compact;
}

export function studioPromptState(promptExists, requested, drawerOpen, locked = false) {
  const open = promptExists && (requested || locked);
  return {open, exposed: open && !drawerOpen};
}

export function initialStudioPromptRequest(promptExists, compact) {
  return Boolean(promptExists) && !compact;
}

export function restoredStudioPromptRequest(promptExists, requested, compact) {
  return Boolean(promptExists) && (!compact || requested);
}

export function generatePromptButtonLabel(promptExists, compact) {
  return compact && promptExists ? '查看提示词' : '生成';
}
