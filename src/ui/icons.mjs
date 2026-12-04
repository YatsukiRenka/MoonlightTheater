const paths = {
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-11v6m0-10h.01',
  check: 'm5 12 4 4L19 6',
  warning: 'm12 3 10 18H2L12 3zm0 7v4m0 3h.01',
  left: 'm15 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  cloud: 'M7 18a4.5 4.5 0 0 1-.6-8.96 5.8 5.8 0 0 1 11.05 1.29h.72a3.84 3.84 0 1 1 0 7.67H7Z',
  cloudOff: 'M3 3l18 18m-3-3h.17a3.84 3.84 0 1 0 0-7.67h-.72A5.8 5.8 0 0 0 9.2 6.42M6.4 9.04A4.5 4.5 0 0 0 7 18h6',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  x: 'm6 6 12 12m0-12L6 18',
  down: 'm6 9 6 6 6-6',
  star: 'm12 3 2.8 5.8 6.2.8-4.5 4.4 1.1 6-5.6-3-5.6 3 1.1-6L3 9.6l6.2-.8z',
};

export function icon(id) {
  return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="'
    + (paths[id] || paths.star) + '"/></svg>';
}

// The studio's 1.3px line glyphs on a 16px grid (sized and stroked in CSS).
const glyphPaths={
arrowRight:'<path d="M2.5 8h10.75M9.5 4.25 13.25 8 9.5 11.75"/>',
lock:'<rect x="3.5" y="7.5" width="9" height="6.5" rx="1"/><path class="shackle" d="M5.5 7.5V5.25a2.5 2.5 0 0 1 5 0V7.5"/>',
pin:'<path class="pin-head" d="M5.25 2.5h5.5l-.5 3 2.25 2v1h-9v-1l2.25-2-.5-3z"/><path d="M8 8.5v5.25m0 0-1.75 1.75"/>',
reroll:'<path d="M12.9 8.6A5 5 0 1 1 11.6 4.5"/><path d="M12.3 2.3v2.8H9.5"/>',
copy:'<g class="copy-sheet"><rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></g><path class="copy-check" pathLength="1" d="M3.2 8.6l3.1 3 6.5-7.2"/>',
love:'<path d="M8 13.3S2.6 10.1 2.6 6.3A2.7 2.7 0 0 1 8 5.2a2.7 2.7 0 0 1 5.4 1.1c0 3.8-5.4 7-5.4 7z"/>',
okay:'<path d="M3.5 8h9"/>',
dislike:'<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'};
export function glyph(id){return '<svg class="glyph-'+id+'" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'+(glyphPaths[id]||'')+'</svg>'}
