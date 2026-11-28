import {STUDIO_SETTINGS_INSET, studioZonesAt} from './studio-layout.mjs';

// Reference pixels at 1440 × 900; angles are clockwise screen degrees.
export const SKY_TUNING = {
  viewport: {width: 1440, height: 900, shellBar: 72},
  radii: {face: 110, orbit: 165, m: 178, w1: 150, w2: 250, w3: 90, r: 2300},
  gap: 14,
  get links() {
    const {m, w1, w2, w3, r} = this.radii;
    return [m + w1 + this.gap, w1 + w2 + this.gap, w2 + w3 + this.gap, r - w3 - this.gap];
  },
  clearance: {text: 24, parallax: 6, controls: 32, edge: 2},
  studioClosedY: .4,
  poses: {
    studioClosed: {scale: 1, directions: [35, -25, 60, 200]},
    studioOpen: {scale: .68, directions: [28, -30, 57, 245]},
    library: {scale: .5, directions: [112, -157, 109, 224]},
    history: {scale: .5, directions: [6, -10, -5, 229]},
    settings: {scale: .5, directions: [69, -29, 43, 232]},
  },
  idlePeriod: 240_000,
  parallax: {ease: .16, stop: .025},
  duration: {page: 900, prompt: 600, instant: 0},
  ease: [.62, 0, .22, 1], // --ease-mech
  settleFacePower: 3,
};

export const GEAR_NAMES = ['m', 'w1', 'w2', 'w3', 'r'];
const {viewport, radii, clearance, links} = SKY_TUNING;
const fullTurn = 360;
const radians = Math.PI / 180;
const zeroRotation = [0, 0, 0, 0, 0];
const mix = (start, end, progress) => start + (end - start) * progress;
const shortestTurn = angle => ((angle + 180) % fullTurn + fullTurn) % fullTurn - 180;

const pitch = [radii.m];
for (let i = 0; i < links.length - 1; i++) pitch.push(links[i] - pitch[i]);
pitch.push(links.at(-1) + pitch.at(-1));

function viewportUnit(width, height) {
  return Math.min(width / viewport.width, height / viewport.height);
}

export function pageMoonInset(unit) {
  const {library, history, settings} = SKY_TUNING.poses;
  return 2 * radii.m * Math.max(library.scale, history.scale, settings.scale) * unit
    + 2 * clearance.parallax + clearance.text + clearance.edge;
}

export function poseFor(page, promptOpen, width, height) {
  if (!(width > 0) || !(height > 0)) throw new RangeError('Viewport dimensions must be positive');
  const name = ['library', 'history', 'settings'].includes(page) ? page : 'studio';
  const open = name === 'studio' && Boolean(promptOpen);
  const preset = SKY_TUNING.poses[name === 'studio' ? (open ? 'studioOpen' : 'studioClosed') : name];
  const unit = viewportUnit(width, height);
  const studioMix = Number(open);
  const {moon} = studioZonesAt(width, studioMix);
  const middle = moon.x + moon.width / 2;
  const bezel = radii.m * preset.scale * unit;
  const edge = bezel + clearance.parallax + clearance.edge;
  const top = viewport.shellBar + bezel + clearance.text + clearance.parallax;
  const center = name === 'studio'
    ? {x: middle, y: open ? viewport.shellBar + middle : height * SKY_TUNING.studioClosedY}
    : {x: name === 'library' ? width - edge : edge, y: name === 'history' ? height - top : top};
  return {page: name, promptOpen: open, width, height, unit, center, studioMix, ...preset};
}

export function trainParts({center, scale, unit, directions}) {
  const parts = [{
    center,
    radius: radii.m * scale * unit,
    faceRadius: radii.face * scale * unit,
    orbitRadius: radii.orbit * scale * unit,
    pitchRadius: pitch[0] * unit,
  }];
  for (let i = 0; i < links.length; i++) {
    const previous = parts[i].center;
    const angle = directions[i] * radians;
    const length = links[i] * unit;
    parts.push({
      center: {x: previous.x + length * Math.cos(angle), y: previous.y + length * Math.sin(angle)},
      radius: radii[GEAR_NAMES[i + 1]] * unit,
      pitchRadius: pitch[i + 1] * unit,
    });
  }
  return parts;
}

// Angular deltas in degrees, including the internal mesh at the final link.
export function rollingDeltas(driver, directionDeltas) {
  const rotations = [driver];
  for (let i = 0; i < links.length; i++) {
    const ratio = pitch[i] / pitch[i + 1];
    const signedRatio = i === links.length - 1 ? ratio : -ratio;
    rotations.push(signedRatio * rotations[i] + (1 - signedRatio) * directionDeltas[i]);
  }
  return rotations;
}

export function idleSpeeds() {
  return rollingDeltas(fullTurn / SKY_TUNING.idlePeriod, [0, 0, 0, 0]);
}

export function restingTrain(pose) {
  return {...pose, rotations: [...zeroRotation], faceAngle: 0};
}

function bezier(a, b, t) {
  return 3 * t * (1 - t) * ((1 - t) * a + t * b) + t ** 3;
}

function mechanicalEase(time) {
  if (time <= 0 || time >= 1) return Math.min(1, Math.max(0, time));
  const [x1, y1, x2, y2] = SKY_TUNING.ease;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const t = (low + high) / 2;
    if (bezier(x1, x2, t) < time) low = t;
    else high = t;
  }
  return bezier(y1, y2, (low + high) / 2);
}

export function trainMotion(from, to, duration) {
  const directionDeltas = to.directions.map((direction, i) => shortestTurn(direction - from.directions[i]));
  const dx = to.center.x - from.center.x;
  const dy = to.center.y - from.center.y;
  const direction = Math.sign(Math.abs(dx) >= Math.abs(dy) ? dx : dy);
  const roll = direction * Math.hypot(dx, dy) / (pitch[0] * to.unit * radians);
  const faceSettle = to.page === 'studio' ? shortestTurn(-from.faceAngle - roll) : 0;
  return {from, to, duration, directionDeltas, roll, faceSettle};
}

export function sampleTrain({from, to, duration, directionDeltas, roll, faceSettle}, elapsed) {
  const t = duration > 0 ? mechanicalEase(elapsed / duration) : 1;
  if (t === 0) return from;
  const driver = roll * t;
  const deltas = directionDeltas.map(delta => delta * t);
  const rotations = rollingDeltas(driver, deltas).map((delta, i) => from.rotations[i] + delta);
  return {
    ...to,
    center: {x: mix(from.center.x, to.center.x, t), y: mix(from.center.y, to.center.y, t)},
    scale: mix(from.scale, to.scale, t),
    studioMix: mix(from.studioMix, to.studioMix, t),
    directions: from.directions.map((direction, i) => direction + deltas[i]),
    rotations,
    // The textured face and the star orbit settle together on the cast's upright frame.
    faceAngle: from.faceAngle + driver + faceSettle * t ** SKY_TUNING.settleFacePower,
  };
}

export function moonControlsTop(state) {
  return state.center.y + radii.m * state.scale * state.unit + clearance.controls;
}

export function chromeTextRegions({width, height}) {
  const bar = viewport.shellBar;
  return [
    {x: 0, y: 0, width, height: bar},
    {x: 0, y: height - bar, width, height: bar},
  ];
}

export function pageTextRegions(state, page = state.page) {
  const {width, height, unit} = state;
  const y = viewport.shellBar;
  const mainHeight = height - y * 2;
  const zones = studioZonesAt(width, state.studioMix);
  if (page === 'studio') {
    return [
      {x: zones.settings.x + STUDIO_SETTINGS_INSET, y,
        width: width - zones.settings.x - STUDIO_SETTINGS_INSET, height: mainHeight},
      {x: zones.moon.x, y: moonControlsTop(state), width: zones.moon.width,
        height: Math.max(0, height - y - moonControlsTop(state))},
    ];
  }
  const inset = pageMoonInset(unit);
  const x = page === 'library' ? zones.margin : inset;
  return [{x, y, width: width - inset - zones.margin, height: mainHeight}];
}

export function moonClearsText(state, regions) {
  const {x, y} = state.center;
  const minimum = radii.m * state.scale * state.unit + clearance.parallax + clearance.text;
  return regions.every(region => {
    const dx = Math.max(region.x - x, x - (region.x + region.width), 0);
    const dy = Math.max(region.y - y, y - (region.y + region.height), 0);
    return Math.hypot(dx, dy) >= minimum - 1e-8;
  });
}
