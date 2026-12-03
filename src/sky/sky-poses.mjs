import {STUDIO_SETTINGS_INSET, compactStudioLayout, studioZonesAt} from '../studio/studio-layout.mjs';

// One instrument: the old astrolabe at page scale. The moon sits at the plate's zenith, so the
// circles of equal altitude always ring it. A pose places the moon; the plate follows.
// Reference pixels at 1440 × 900; angles are clockwise screen degrees. The instrument scales with
// the window (`unit`); lengths that mirror the page's rem lengths scale with `rem`, the root font
// size over 16.
export const SKY_TUNING = {
  viewport: {width: 1440, height: 900, shellBar: 72},
  radii: {face: 110, orbit: 165, m: 178, limb: 1500},
  // The old plate's own units: its limb's outer radius and the zenith's distance from the pole.
  plate: {limbOut: 496, limbIn: 440, zenith: 230},
  // How far the limb's rim lies inside the window corner it clips.
  sliver: 110,
  clearance: {text: 24, parallax: 6, controls: 32, edge: 2},
  studioClosedY: .4,
  // `corner` is the window corner the limb clips.
  poses: {
    studioClosed: {scale: 1, corner: 'se'},
    studioOpen: {scale: .68, corner: 'se'},
    library: {scale: .5, corner: 'sw'},
    history: {scale: .5, corner: 'ne'},
    settings: {scale: .5, corner: 'se'},
  },
  // The rete turns against the plate. At idle the bezel and the rete each turn once in five minutes.
  reteGearing: -1.6,
  idle: {bezel: 300_000, rete: 300_000},
  parallax: {ease: .16, stop: .025},
  duration: {page: 900, prompt: 600, instant: 0},
  ease: [.62, 0, .22, 1], // --ease-mech
  settleFacePower: 3,
};

const {viewport, radii, clearance, plate} = SKY_TUNING;
const fullTurn = 360;
const radians = Math.PI / 180;
const mix = (start, end, progress) => start + (end - start) * progress;
const shortestTurn = angle => ((angle + 180) % fullTurn + fullTurn) % fullTurn - 180;
const compactEdgeClearance = (bezel, rem) => bezel + (clearance.parallax + clearance.text) * rem;

function viewportUnit(width, height) {
  return Math.min(width / viewport.width, height / viewport.height);
}

export const plateScale = unit => radii.limb * unit / plate.limbOut;
export const zenithDistance = unit => plate.zenith * plateScale(unit);

export function pageMoonInset(unit, rem = 1, layout) {
  if (layout) return 0;
  const {library, history, settings} = SKY_TUNING.poses;
  return 2 * radii.m * Math.max(library.scale, history.scale, settings.scale) * unit
    + (2 * clearance.parallax + clearance.text + clearance.edge) * rem;
}

// The plate's turn that puts its centre `zenithDistance` from the moon and its rim `sliver`
// inside the chosen window corner. Turn 0 has the zenith straight above the plate's centre.
function plateTurn(center, preset, width, height, unit) {
  const corner = {x: preset.corner.includes('e') ? width : 0, y: preset.corner.includes('s') ? height : 0};
  const reach = zenithDistance(unit);
  const dx = corner.x - center.x;
  const dy = corner.y - center.y;
  const span = Math.hypot(dx, dy);
  // The plate's centre is `reach` from the moon and `far` from the corner.
  const far = Math.min(span + reach, Math.max(Math.abs(span - reach), radii.limb * unit + SKY_TUNING.sliver * unit));
  const along = (reach ** 2 - far ** 2 + span ** 2) / (2 * span);
  const across = Math.sqrt(Math.max(0, reach ** 2 - along ** 2));
  // Two centres fit. Take the one that keeps the rest of the window deepest inside the limb.
  const corners = [{x: 0, y: 0}, {x: width, y: 0}, {x: 0, y: height}, {x: width, y: height}]
    .filter(other => other.x !== corner.x || other.y !== corner.y);
  const [pole] = [across, -across].map(side => ({
    x: center.x + (along * dx - side * dy) / span,
    y: center.y + (along * dy + side * dx) / span,
  })).map(point => ({point, worst: Math.max(...corners.map(other => Math.hypot(other.x - point.x, other.y - point.y)))}))
    .sort((a, b) => a.worst - b.worst).map(({point}) => point);
  return Math.atan2(center.x - pole.x, pole.y - center.y) / radians;
}

function compactPlateTurn(center, preferredCorner, width, height, unit) {
  const corners = [
    {name: 'nw', x: 0, y: 0}, {name: 'ne', x: width, y: 0},
    {name: 'sw', x: 0, y: height}, {name: 'se', x: width, y: height},
  ];
  const fallbacks = {nw: ['se', 'ne', 'sw'], ne: ['sw', 'nw', 'se'],
    sw: ['ne', 'nw', 'se'], se: ['nw', 'sw', 'ne']};
  const fallback = fallbacks[preferredCorner] ?? ['se', 'nw', 'ne', 'sw'];
  const reach = zenithDistance(unit);
  const radius = radii.limb * unit;
  const targetDepth = SKY_TUNING.sliver * unit;
  for (const name of [preferredCorner, ...fallback]) {
    const corner = corners.find(candidate => candidate.name === name);
    const dx = corner.x - center.x;
    const dy = corner.y - center.y;
    const span = Math.hypot(dx, dy);
    if (span === 0) continue;
    const low = Math.max(Math.abs(span - reach), radius + 1e-6);
    const high = span + reach;
    if (high < low) continue;
    const desiredFar = Math.min(high, Math.max(low, radius + targetDepth));
    let best = null;

    for (let step = 0; step <= 320; step++) {
      const far = step === 0 ? desiredFar : low + (high - low) * step / 320;
      const along = (reach ** 2 - far ** 2 + span ** 2) / (2 * span);
      const across = Math.sqrt(Math.max(0, reach ** 2 - along ** 2));
      for (const side of [across, -across]) {
        const pole = {
          x: center.x + (along * dx - side * dy) / span,
          y: center.y + (along * dy + side * dx) / span,
        };
        const worst = Math.max(...corners.filter(candidate => candidate.name !== name)
          .map(candidate => Math.hypot(candidate.x - pole.x, candidate.y - pole.y)));
        if (worst > radius + 1e-7) continue;
        const depth = far - radius;
        const difference = Math.abs(depth - targetDepth);
        if (!best || difference < best.difference) best = {pole, depth, difference};
        if (difference < 1e-7) {
          return {
            corner: name,
            angle: Math.atan2(center.x - pole.x, pole.y - center.y) / radians,
            depth,
          };
        }
      }
    }
    if (best) {
      return {
        corner: name,
        angle: Math.atan2(center.x - best.pole.x, best.pole.y - center.y) / radians,
        depth: best.depth,
      };
    }
  }

  const corner = corners.find(candidate => candidate.name === preferredCorner) ?? corners[3];
  const span = Math.hypot(corner.x - center.x, corner.y - center.y);
  const angle = span > 0 ? plateTurn(center, {corner: preferredCorner}, width, height, unit) : 0;
  const safeAngle = Number.isFinite(angle) ? angle : 0;
  const pole = {
    x: center.x - reach * Math.sin(safeAngle * radians),
    y: center.y + reach * Math.cos(safeAngle * radians),
  };
  return {
    corner: corner.name,
    angle: safeAngle,
    depth: Math.max(0, Math.hypot(corner.x - pole.x, corner.y - pole.y) - radius),
  };
}

export function poseFor(page, promptOpen, width, height, rem = 1, layout) {
  if (!(width > 0) || !(height > 0)) throw new RangeError('Viewport dimensions must be positive');
  const name = ['library', 'history', 'tools', 'settings'].includes(page) ? page : 'studio';
  const open = name === 'studio' && Boolean(promptOpen);
  const preset = name === 'tools' ? SKY_TUNING.poses.settings
    : SKY_TUNING.poses[name === 'studio' ? (open ? 'studioOpen' : 'studioClosed') : name];
  const compact = layout === 'compact' || layout === 'compact-short';
  const compactLayout = compact ? layout : undefined;
  const unit = compact
    ? Math.min(.8, Math.max(.45, Math.min(width, height) / 650))
    : viewportUnit(width, height);
  const studioMix = Number(open);
  let center;
  let scale = preset.scale;
  let corner = preset.corner;
  let plateAngle;
  let clipDepth;
  if (compact) {
    const mirror = compactStudioLayout(width, rem, compactLayout);
    const bezel = mirror.seat.size / 2 - 8 * rem;
    const edge = compactEdgeClearance(bezel, rem);
    scale = bezel / (radii.m * unit);
    if (name === 'studio') {
      center = {
        x: mirror.seat.x + mirror.seat.size / 2 - (open ? width : 0),
        y: mirror.seat.y + mirror.seat.size / 2,
      };
    } else {
      const offLeft = name === 'history';
      const y = name === 'library' ? mirror.seat.y + mirror.seat.size / 2 : height * .6;
      center = {x: offLeft ? -edge : width + edge, y};
    }
    const zenith = {x: Math.max(center.x, -edge), y: center.y};
    const plate = compactPlateTurn(zenith, corner, width, height, unit);
    corner = plate.corner;
    plateAngle = plate.angle;
    clipDepth = plate.depth;
  } else {
    const {moon} = studioZonesAt(width, studioMix, rem);
    const bar = viewport.shellBar * rem;
    const middle = moon.x + moon.width / 2;
    const bezel = radii.m * preset.scale * unit;
    const edge = bezel + (clearance.parallax + clearance.edge) * rem;
    const top = bar + bezel + (clearance.text + clearance.parallax) * rem;
    center = name === 'studio'
      ? {x: middle, y: open ? bar + middle : height * SKY_TUNING.studioClosedY}
      : {x: name === 'library' ? width - edge : edge, y: name === 'history' ? height - top : top};
    plateAngle = plateTurn(center, preset, width, height, unit);
  }
  const pose = {page: name, promptOpen: open, width, height, unit, rem, center, studioMix, scale, plateAngle};
  return compact ? {...pose, layout: compactLayout, corner, clipDepth} : pose;
}

// Screen geometry of the instrument for a state: the moon wheel and the plate it sits on.
export function skyParts({center, scale, unit, plateAngle, layout, rem}) {
  const reach = zenithDistance(unit);
  const angle = plateAngle * radians;
  const bezel = radii.m * scale * unit;
  // Once the moon has cleared the edge, hold the plate's zenith there to keep the engraving onscreen.
  const zenithX = layout ? Math.max(center.x, -compactEdgeClearance(bezel, rem)) : center.x;
  return {
    moon: {
      center,
      radius: bezel,
      faceRadius: radii.face * scale * unit,
      orbitRadius: radii.orbit * scale * unit,
    },
    plate: {
      center: {x: zenithX - reach * Math.sin(angle), y: center.y + reach * Math.cos(angle)},
      radius: radii.limb * unit,
    },
  };
}

export function restingSky(pose) {
  return {...pose, reteAngle: 0, bezelAngle: 0, faceAngle: 0};
}

function bezier(a, b, t) {
  return 3 * t * (1 - t) * ((1 - t) * a + t * b) + t ** 3;
}

function mechanicalEase(time, [x1, y1, x2, y2]) {
  if (time <= 0 || time >= 1) return Math.min(1, Math.max(0, time));
  let low = 0;
  let high = 1;
  for (let i = 0; i < 20; i++) {
    const t = (low + high) / 2;
    if (bezier(x1, x2, t) < time) low = t;
    else high = t;
  }
  return bezier(y1, y2, (low + high) / 2);
}

export function skyMotion(from, to, duration, {sheet = false, ease = SKY_TUNING.ease} = {}) {
  const dx = to.center.x - from.center.x;
  const dy = to.center.y - from.center.y;
  const direction = Math.sign(Math.abs(dx) >= Math.abs(dy) ? dx : dy);
  // The moon turns like a wheel rolling the length of its path.
  const roll = direction * Math.hypot(dx, dy) / (radii.m * to.unit * radians);
  const plateTurnBy = shortestTurn(to.plateAngle - from.plateAngle);
  const faceSettle = to.page === 'studio' ? shortestTurn(-from.faceAngle - roll) : 0;
  return {from, to, duration, roll, plateTurnBy, faceSettle, sheet, ease};
}

export function sampleSky({from, to, duration, roll, plateTurnBy, faceSettle, sheet, ease}, elapsed) {
  const progress = duration > 0 ? elapsed / duration : 1;
  const t = mechanicalEase(progress, ease);
  const travel = to.layout && !sheet ? mechanicalEase(progress / .9, ease) : t;
  if (t === 0) return from;
  return {
    ...to,
    center: {x: mix(from.center.x, to.center.x, travel), y: mix(from.center.y, to.center.y, travel)},
    scale: mix(from.scale, to.scale, travel),
    studioMix: mix(from.studioMix, to.studioMix, travel),
    plateAngle: from.plateAngle + plateTurnBy * t,
    // The rete is geared to the plate; the bezel is geared to the moon's roll.
    reteAngle: from.reteAngle + SKY_TUNING.reteGearing * plateTurnBy * t,
    bezelAngle: from.bezelAngle + roll * travel,
    // The textured face and the star orbit settle together on the cast's upright frame.
    faceAngle: from.faceAngle + roll * travel + faceSettle * travel ** SKY_TUNING.settleFacePower,
  };
}

export function moonControlsTop(state) {
  if (state.layout) {
    const {seat} = compactStudioLayout(state.width, state.rem, state.layout);
    return seat.y + seat.size;
  }
  return state.center.y + radii.m * state.scale * state.unit + clearance.controls * state.rem;
}

export function pageTextRegions(state, page = state.page) {
  const {width, height, unit, rem} = state;
  if (state.layout) {
    if (page === 'studio' && !state.promptOpen) return [];
    const y = compactStudioLayout(width, rem, state.layout).bar;
    return [{x: 0, y, width, height: Math.max(0, height - y)}];
  }
  const y = viewport.shellBar * rem;
  const settingsInset = STUDIO_SETTINGS_INSET * rem;
  const mainHeight = height - y * 2;
  const zones = studioZonesAt(width, state.studioMix, rem);
  if (page === 'studio') {
    return [
      {x: zones.settings.x + settingsInset, y,
        width: width - zones.settings.x - settingsInset, height: mainHeight},
      {x: zones.moon.x, y: moonControlsTop(state), width: zones.moon.width,
        height: Math.max(0, height - y - moonControlsTop(state))},
    ];
  }
  const inset = pageMoonInset(unit, rem);
  const x = page === 'library' ? zones.margin : inset;
  return [{x, y, width: width - inset - zones.margin, height: mainHeight}];
}

export function moonClearsText(state, regions) {
  const {x, y} = state.center;
  const minimum = radii.m * state.scale * state.unit + (clearance.parallax + clearance.text) * state.rem;
  return regions.every(region => {
    const dx = Math.max(region.x - x, x - (region.x + region.width), 0);
    const dy = Math.max(region.y - y, y - (region.y + region.height), 0);
    return Math.hypot(dx, dy) >= minimum - 1e-8;
  });
}
