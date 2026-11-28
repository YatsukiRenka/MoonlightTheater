const paths={
info:'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-11v6m0-10h.01',check:'m5 12 4 4L19 6',warning:'m12 3 10 18H2L12 3zm0 7v4m0 3h.01',
imageAdd:'M3 5h13v14H3zM3 15l4-4 4 4 2-2 3 3M20 4v6m-3-3h6M11 8h.1',left:'m15 6-6 6 6 6',right:'m9 6 6 6-6 6',
image:'M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15 8h.1',
cloud:'M7 18a4.5 4.5 0 0 1-.6-8.96 5.8 5.8 0 0 1 11.05 1.29h.72a3.84 3.84 0 1 1 0 7.67H7Z',
cloudOff:'M3 3l18 18m-3-3h.17a3.84 3.84 0 1 0 0-7.67h-.72A5.8 5.8 0 0 0 9.2 6.42M6.4 9.04A4.5 4.5 0 0 0 7 18h6',
sliders:'M4 6h4m4 0h8M4 12h10m4 0h2M4 18h2m4 0h10M8 3v6m6 0v6m-8 0v6',tune:'M5 4v5m0 4v7m7-16v9m0 4v3m7-16v3m0 4v9M2 10h6m1 4h6m1-6h6',book:'M3 4q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 5v15',history:'M3 5v5h5M4 9a8.3 8.3 0 1 1-.2 6m8-9v6l4 2',dice:'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2zM7 7h.1m4.9 5h.1m4.9 5h.1',spark:'m12 2 2.3 6.5L20 11l-5.7 2.4L12 20l-2.4-6.6L4 11l5.6-2.5zM20 2v4m-2-2h4',repeat:'M20 8a8 8 0 0 0-14-2L3 9m0-5v5h5m-4 7a8 8 0 0 0 14 2l3-3m0 5v-5h-5',layers:'m12 3 9 5-9 5-9-5zM3 12l9 5 9-5m-18 4 9 5 9-5',text:'M6 3h9l4 4v14H5V3zm8 0v5h5M8 12h8m-8 4h6',copy:'M9 8h11v13H9zM5 16H3V3h12v2',download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',upload:'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',lock:'M5 10h14v10H5zm3 0V7a4 4 0 0 1 8 0v3',unlock:'M5 10h14v10H5zm3 0V7a4 4 0 0 1 7.7-1.5',x:'m6 6 12 12m0-12L6 18',palette:'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-3.8q-1.5-1.5.5-2.5H17a5 5 0 0 0 4-5c-.5-4.5-5-7-9-6.7zM7 10h.1M10 6.5h.1M15 7h.1M17.5 10.5h.1',hair:'M4 17C3 9 5 3 13 3c7 0 8 8 7 14l-2-3M5 13q6-2 8-7-1 5 6 7M8 14q1 7 5 7 4 0 5-6',face:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0zM8 10h.1m7 0h.1m-7 4q3 4 7 0',outfit:'m8 4-6 4 3 5 3-2v9h8v-9l3 2 3-5-6-4q-4 4-8 0z',pose:'M13 4a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0zM8 11l4-3 4 4h4m-7-4-2 7 5 6m-5-6-5 6',down:'m6 9 6 6 6-6',heart:'M12 20S2 14 3 8c1-5 7-5 9-1 3-4 8-4 9 1 1 5-9 12-9 12z',dot:'M6 12h12',eye:'M2 12q10-15 20 0-10 15-20 0zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0z',star:'m12 3 2.8 5.8 6.2.8-4.5 4.4 1.1 6-5.6-3-5.6 3 1.1-6L3 9.6l6.2-.8z'};
export function icon(id){return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="'+(id==='dice'?2.5:1.65)+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+(paths[id]||paths.star)+'"/></svg>'}
// The studio's 1.3px line glyphs on a 16px grid (sized and stroked in CSS).
const glyphPaths={
arrowRight:'<path d="M2.5 8h10.75M9.5 4.25 13.25 8 9.5 11.75"/>',
lock:'<rect x="3.5" y="7.5" width="9" height="6.5" rx="1"/><path class="shackle" d="M5.5 7.5V5.25a2.5 2.5 0 0 1 5 0V7.5"/>',
reroll:'<path d="M12.9 8.6A5 5 0 1 1 11.6 4.5"/><path d="M12.3 2.3v2.8H9.5"/>',
copy:'<g class="copy-sheet"><rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></g><path class="copy-check" pathLength="1" d="M3.2 8.6l3.1 3 6.5-7.2"/>',
love:'<path d="M8 13.3S2.6 10.1 2.6 6.3A2.7 2.7 0 0 1 8 5.2a2.7 2.7 0 0 1 5.4 1.1c0 3.8-5.4 7-5.4 7z"/>',
okay:'<path d="M3.5 8h9"/>',
dislike:'<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
aperture:'<circle cx="8" cy="8" r="5.6"/><path d="M8 2.4l2.9 4.9M13.5 7.2L8.3 9.9M11.2 12.6L6.6 9.5M4.6 12.4l.7-5.6M2.6 7.1l5.2 1M5.9 2.8l1.6 5.6"/>',
tune:'<path d="M3 4.5h6m3 0h1M3 11.5h1m3 0h6"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/>'};
export function glyph(id){return '<svg class="glyph-'+id+'" viewBox="0 0 16 16" aria-hidden="true" focusable="false">'+(glyphPaths[id]||'')+'</svg>'}
