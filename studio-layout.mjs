const STUDIO_GUTTER = 24;
export const STUDIO_ORBIT_GAP = 28;

// Pixel counterpart to the desktop tracks in studio.css, used by the sky pose.
export function studioZones(width, promptOpen, drawerWidth = 0) {
  const margin = Math.min(72, Math.max(20, width * .04));
  const right = width - margin;
  const compact = promptOpen || drawerWidth > 0;
  const gutter = compact ? STUDIO_GUTTER : 0;
  const trackWidth = right - margin - gutter;
  const moonWidth = trackWidth * (compact ? .2 : .4);
  const settingsStart = margin + moonWidth;
  const promptStart = drawerWidth > 0 ? width * (1 - drawerWidth / 100)
    : promptOpen ? right - trackWidth * .4 : right;
  return {
    margin,
    moon: {x: margin, width: moonWidth},
    settings: {x: settingsStart, width: promptStart - gutter - settingsStart},
    prompt: {x: promptStart, width: right - promptStart},
  };
}

export function studioPromptState(promptExists, requested, drawerOpen) {
  const open = promptExists && requested;
  return {open, exposed: open && !drawerOpen, nextStep: !promptExists};
}
