const STUDIO_GUTTER = 24;
export const STUDIO_SETTINGS_INSET = 24;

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

export function studioPromptState(promptExists, requested, drawerOpen) {
  const open = promptExists && requested;
  return {open, exposed: open && !drawerOpen};
}
