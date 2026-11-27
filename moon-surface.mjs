// The moon's fixed near side and the arithmetic of its phases, shared by the WebGL2 renderer
// (moon-gl.mjs) and the Canvas2D fallback below. The surface never changes; a cast changes only
// the phase, the ink (a tritone from the palette) and the print process (from the drawing style).
// Coordinates are selenographic and seen from the Earth: x east (right), y north (up), z toward us.

const TAU = Math.PI * 2;
// Dark-theme fallback for the eyepiece field. Renderers use the live CSS moon-night tone.
export const NIGHT = [11, 9, 18];
// The moon's radius as a share of the eyepiece field (instrument.mjs G.moon / G.aperture).
export const DISC = 152 / 170;

const toward = (lat, lon) => {
  const a = lat * Math.PI / 180;
  const b = lon * Math.PI / 180;
  return [Math.cos(a) * Math.sin(b), Math.sin(a), Math.cos(a) * Math.cos(b)];
};

// Maria at their selenographic positions: [latitude, longitude (east +), angular radius, darkness].
export const MARIA = [
  [20, -57, .42, .9], [4, -60, .32, .85], [36, -48, .22, .8], [-8, -40, .2, .75], // Oceanus Procellarum
  [33, -16, .32, 1], [28, 17, .2, 1], [8.5, 31, .25, .95], [17, 59, .15, 1],      // Imbrium, Serenitatis, Tranquillitatis, Crisium
  [-7.8, 51, .2, .85], [-15, 35, .1, .9], [-21, -17, .19, .8], [-24, -39, .11, .9], // Fecunditatis, Nectaris, Nubium, Humorum
  [56, -20, .13, .7], [56, 8, .13, .7], [58, 35, .1, .6], [13, 3.6, .07, .8],       // Frigoris, Vaporum
  [7, -30, .14, .75], [-10, -23, .1, .7],                                           // Insularum, Cognitum
].map(([lat, lon, radius, depth]) => [...toward(lat, lon), radius, depth]);

// Young craters with bright ray systems: Tycho, Copernicus, Aristarchus, Kepler. [x, y, z, reach, gain]
export const RAYS = [[-43, -11, .36, .34], [9.6, -20, .2, .24], [23.7, -47.4, .1, .34], [8, -38, .12, .18]]
  .map(([lat, lon, reach, gain]) => [...toward(lat, lon), reach, gain]);

function mulberry(seed) {
  let a = seed;
  return () => {
    a |= 0;
    a = a + 0x6d2b79f5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// A fixed field of craters on the visible hemisphere: [x, y, z, radius], always the same.
export const CRATERS = (() => {
  const random = mulberry(1969);
  const list = [];
  // The ray craters are craters too: their bowls and rims sit under the rays.
  for (const [x, y, z] of RAYS.slice(0, 3)) list.push([x, y, z, .035]);
  while (list.length < 64) {
    let x;
    let y;
    let z;
    do {
      x = random() * 2 - 1;
      y = random() * 2 - 1;
      z = random();
    } while (x * x + y * y + z * z > 1);
    const length = Math.hypot(x, y, z) || 1;
    list.push([x / length, y / length, z / length, .02 + random() ** 3.4 * .12]);
  }
  return list;
})();

const hex = color => {
  const match = /^#([0-9a-f]{6})$/i.exec(String(color ?? '').trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return [value >> 16 & 255, value >> 8 & 255, value & 255];
};
const luminance = ([red, green, blue]) => .2126 * red + .7152 * green + .0722 * blue;

// Keep the existing shade while reducing maria colour toward its luminance-matched neutral.
export function softenMareChroma(color, midInk) {
  const toneLuminance = luminance(color);
  const midLuminance = luminance(midInk);
  const toneChroma = Math.hypot(...color.map(value => value - toneLuminance));
  const maxChroma = MARE_CHROMA * Math.hypot(...midInk.map(value => value - midLuminance));
  const scale = toneChroma > 0 ? Math.min(1, maxChroma / toneChroma) : 1;
  return color.map(value => toneLuminance + (value - toneLuminance) * scale);
}

// Silver ink for palettes without swatches (manual palettes).
const silver = ['#ece7f4', '#8a8396', '#2a2238'];

// The palette as a tritone sorted by luminance: {dark, mid, light}, each [r, g, b] in 0–255.
export function tritone(colors) {
  let tones = (colors || []).map(hex).filter(Boolean).slice(0, 3);
  if (tones.length < 3) tones = silver.map(hex);
  const [dark, mid, light] = [...tones].sort((first, second) => luminance(first) - luminance(second));
  return {dark, mid, light};
}

// The print process for a drawing style: wash, cel bands or halftone.
export const printFor = style => ({clean_cel: 'cel', soft_pastel: 'wash', graphic_cel: 'halftone'})[style] || 'cel';

// Lommel–Seeliger reflectance is .5 across a full moon. At quarter phase .17 falls
// about one fifth of the way across the lit equator from the terminator.
export const CEL_THRESHOLDS = [.065, .17];
export const WASH_THRESHOLDS = [.045, .105, .17];
export const MARE_INK = .40;
export const SMALL_MARE_INK = .54;
export const MARE_CHROMA = .50;
export const EARTH_MARE_SHADE = .23;
export const SHORE_RANGE = .08;
export const WASH_BLEED = .034;
export const SHORE_WARP = {
  frequency: 6.4,
  strength: .46,
  offsets: [[3.1, 1.3, 5.7], [11.9, -7.4, 2.3], [-3.2, 2.5, 13.6]],
};
export const CRATER_PROFILE = {floor: .32, outer: 1.28, depth: .23, rim: .035};

export function bandReflectance(incidence, emission) {
  return incidence > 0 ? incidence / (incidence + emission) : 0;
}

export function celBandIndex(reflectance) {
  if (reflectance <= 0) return 0;
  const [middle, brightest] = CEL_THRESHOLDS;
  return 1 + Number(reflectance >= middle) + Number(reflectance >= brightest);
}

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = t => t * t * (3 - 2 * t);
const step = (a, b, value) => smooth(clamp((value - a) / (b - a)));
const stepSlope = (a, b, value) => {
  const t = clamp((value - a) / (b - a));
  return 6 * t * (1 - t) / (b - a);
};
const lommel = (incidence, mu) => incidence > 0 ? Math.min(1, 2 * incidence / (incidence + mu)) : 0;

// A reflectance threshold defines a plane through the sphere. Measure its edge in lunar radii.
export function washBandDistances(incidence, emission, lightX, lightZ) {
  if (lightZ === 1) return [1, 1, 1];
  return WASH_THRESHOLDS.map(threshold => {
    const scale = 1 - threshold;
    return (scale * incidence - threshold * emission)
      / Math.hypot(scale * lightX, scale * lightZ - threshold);
  });
}

const washHalfWidth = (irregularity, antialias = 0) => Math.max(antialias, .5 * WASH_BLEED * mix(.8, 1.2, irregularity));
const pigmentPool = (inside, edge) => step(0, .4 * edge, inside) * (1 - step(.4 * edge, 1.45 * edge, inside));

export function washValue(distances, irregularity, edge = washHalfWidth(irregularity)) {
  const drift = (irregularity - .5) * .016;
  let wash = .25;
  let pooled = 0;
  for (const distance of distances) {
    const inside = distance + drift;
    wash += .25 * step(-edge, edge, inside);
    pooled = Math.max(pooled, pigmentPool(inside, edge));
  }
  return wash - .022 * pooled;
}

export function washPaperTone(irregularity, grain) {
  return 1 + .03 * (step(.15, .85, irregularity) - .5) + .012 * (grain - .5);
}

export function craterRelief(x, y, z, lightX, lightZ, [cx, cy, cz, radius], diameter) {
  const incidence = x * lightX + z * lightZ;
  const reveal = step(2.5, 4.5, radius * diameter * Math.sqrt(Math.max(0, z)));
  if (incidence <= 0 || reveal === 0) return 0;
  const facing = x * cx + y * cy + z * cz;
  const qx = (x - facing * cx) / radius;
  const qy = (y - facing * cy) / radius;
  const qz = (z - facing * cz) / radius;
  const distance = Math.hypot(qx, qy, qz);
  const sun = cx * lightX + cz * lightZ;
  const {floor, outer, depth, rim} = CRATER_PROFILE;
  const slope = depth * stepSlope(floor, 1, distance) - rim * stepSlope(1, outer, distance);
  const localLight = incidence - slope * (facing * incidence - sun) / Math.max(radius * distance, 1e-6);

  // Follow the projected solar ray to the sunward rim. At low elevation it intersects the bowl.
  let cast = 0;
  const tangentLight = Math.sqrt(Math.max(0, 1 - sun * sun));
  if (distance < 1 && tangentLight > 1e-4) {
    const along = (qx * lightX + qz * lightZ) / tangentLight;
    const travel = Math.sqrt(Math.max(0, 1 - distance * distance + along * along)) - along;
    const clearance = depth * (1 - step(floor, 1, distance))
      - travel * (incidence / tangentLight + .5 * radius * travel);
    cast = step(-.025, .025, clearance) * step(0, .06, travel) * (1 - step(.89, 1, distance));
  }
  const mu = Math.max(.02, z);
  return reveal * (clamp(lommel(localLight, mu) - lommel(incidence, mu), -.55, .55) - .42 * cast);
}

// Elongation in radians: 0 new, π full. Waxing until π, then waning.
export const illumination = phase => Math.round((1 - Math.cos(phase)) / 2 * 100);

export function phaseIndex(phase) {
  const x = ((phase % TAU) + TAU) % TAU / Math.PI;
  if (x < .4) return 0;
  if (x < .6) return 1;
  if (x < .94) return 2;
  if (x < 1.06) return 3;
  if (x < 1.4) return 4;
  if (x < 1.6) return 5;
  return 6;
}

export const phaseNames = ['蛾眉月', '上弦月', '盈凸月', '满月', '亏凸月', '下弦月', '残月'];

// A lunation runs forward from the current phase through the next new moon to the target phase
// in the next cycle. Just after a new moon the disc is still dark, so the swap happens at once.
// Returns the absolute phase to travel to and the absolute phase of the dark moment.
export function lunation(from, target) {
  const turns = Math.floor(from / TAU);
  const within = from - turns * TAU;
  const effectivelyDark = within <= Math.acos(1 - 2 * .01);
  const start = effectivelyDark ? turns * TAU : (turns + 1) * TAU;
  return {dark: start, to: start + ((target % TAU) + TAU) % TAU};
}

// CSS cubic-bezier timing, for JS-driven motion that must match the CSS easing tokens.
export function bezier(x1, y1, x2, y2) {
  const curve = (a, b) => t => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  const x = curve(x1, x2);
  const y = curve(y1, y2);
  return progress => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    let low = 0;
    let high = 1;
    let t = progress;
    for (let step = 0; step < 24; step++) {
      t = (low + high) / 2;
      if (x(t) < progress) low = t;
      else high = t;
    }
    return y(t);
  };
}

function latticeNoise(at) {
  return (x, y, z) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const zi = Math.floor(z);
    const xf = smooth(x - xi);
    const yf = smooth(y - yi);
    const zf = smooth(z - zi);
    return mix(
      mix(mix(at(xi, yi, zi), at(xi + 1, yi, zi), xf), mix(at(xi, yi + 1, zi), at(xi + 1, yi + 1, zi), xf), yf),
      mix(mix(at(xi, yi, zi + 1), at(xi + 1, yi, zi + 1), xf), mix(at(xi, yi + 1, zi + 1), at(xi + 1, yi + 1, zi + 1), xf), yf),
      zf);
  };
}

function valueNoise(seed) {
  const random = mulberry(seed);
  const order = [...Array(256).keys()];
  for (let index = 255; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [order[index], order[swap]] = [order[swap], order[index]];
  }
  const perm = new Uint8Array(512).map((_, index) => order[index & 255]);
  const values = new Float32Array(256).map(() => random());
  return latticeNoise((x, y, z) => values[perm[perm[perm[x & 255] + (y & 255)] + (z & 255)]]);
}

// Match hash13 in gl-kit.mjs so both renderers use the same anchored coastlines.
const fract = value => value - Math.floor(value);
function surfaceHash(x, y, z) {
  x = fract(x * .1031);
  y = fract(y * .1031);
  z = fract(z * .1031);
  const offset = x * (z + 31.32) + y * (y + 31.32) + z * (x + 31.32);
  return fract((x + y + 2 * offset) * (z + offset));
}

const shoreNoise = latticeNoise(surfaceHash);
function shoreWarp(x, y, z) {
  const {frequency, strength, offsets} = SHORE_WARP;
  return offsets.map(([dx, dy, dz]) => strength * shoreNoise(x * frequency + dx, y * frequency + dy, z * frequency + dz));
}

export const MARE_WARPS = MARIA.map(([x, y, z]) => shoreWarp(x, y, z));

// Subtracting the warp at the centre anchors each landmark. Scaling by its reach keeps small
// maria from being displaced as much as the large basins.
export function mareBoundaryDistance(x, y, z, index, [wx, wy, wz] = shoreWarp(x, y, z)) {
  const [cx, cy, cz, reach] = MARIA[index];
  const [mx, my, mz] = MARE_WARPS[index];
  return Math.hypot(x - cx + reach * (wx - mx), y - cy + reach * (wy - my), z - cz + reach * (wz - mz)) - reach;
}

// Canvas2D fallback uses a fixed terrain map and scales its print to the aperture. The canvas
// covers the eyepiece field; only the disc is painted, the field itself comes from CSS.
export function createCanvasMoon(canvas) {
  const context = canvas.getContext('2d');
  if (!context) return null;
  let size = 0;
  let image;
  let imageWidth = 0;
  let imageHeight = 0;
  let albedo;
  let shoreline;
  let irregularity;
  let craterIndex;
  let normalX;
  let normalY;
  let normalZ;
  let cover;

  function build(requestedSize = 224) {
    if (albedo) return;
    size = Math.min(320, Math.max(1, Math.trunc(requestedSize) || 224));
    const count = size * size;
    albedo = new Float32Array(count);
    shoreline = new Float32Array(count);
    irregularity = new Float32Array(count);
    craterIndex = new Uint8Array(count);
    normalX = new Float32Array(count);
    normalY = new Float32Array(count);
    normalZ = new Float32Array(count);
    cover = new Float32Array(count);
    const half = size / 2;
    const radius = half * DISC;
    const noise = valueNoise(11);
    const fbm = (x, y, z, octaves) => {
      let sum = 0;
      let amplitude = .5;
      let frequency = 1;
      for (let octave = 0; octave < octaves; octave++) {
        sum += amplitude * noise(x * frequency, y * frequency, z * frequency);
        frequency *= 2.03;
        amplitude *= .5;
      }
      return sum / (1 - .5 ** octaves);
    };
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const index = row * size + column;
        const px = column + .5 - half;
        const py = half - row - .5;
        cover[index] = Math.min(1, Math.max(0, radius - Math.hypot(px, py) + .5));
        if (cover[index] <= 0) continue;
        const x = px / radius;
        const y = py / radius;
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        normalX[index] = x;
        normalY[index] = y;
        normalZ[index] = z;
        const warp = shoreWarp(x, y, z);
        let shore = SHORE_RANGE;
        let mare = 0;
        for (let i = 0; i < MARIA.length; i++) {
          const distance = mareBoundaryDistance(x, y, z, i, warp);
          shore = Math.min(shore, distance);
          mare = Math.max(mare, MARIA[i][4] * (1 - step(-.02, .02, distance)));
        }
        let rays = 0;
        for (const [cx, cy, cz, reach, gain] of RAYS) {
          const distance = Math.hypot(x - cx, y - cy, z - cz);
          if (distance < reach) rays = Math.max(rays, gain * (1 - distance / reach) ** 2.2);
        }
        const grain = fbm(x * 11 + 9, y * 11, z * 11, 3);
        // A screened print reads through dot area, so reduce the maria's albedo modulation.
        albedo[index] = Math.min(1.25, (1 - .42 * MARE_INK * mare) * (.9 + .12 * grain) + rays);
        shoreline[index] = shore;
        irregularity[index] = noise(x * 2.6 + 6, y * 2.6 + 2, z * 2.6 + 9);
      }
    }
    const nearest = new Float32Array(count).fill(CRATER_PROFILE.outer);
    for (const [id, [cx, cy, cz, rho]] of CRATERS.entries()) {
      const centreX = cx * radius + half;
      const centreY = half - cy * radius;
      const box = Math.ceil(rho * CRATER_PROFILE.outer * radius) + 2;
      for (let row = Math.max(0, Math.floor(centreY - box)); row < Math.min(size, centreY + box); row++) {
        for (let column = Math.max(0, Math.floor(centreX - box)); column < Math.min(size, centreX + box); column++) {
          const index = row * size + column;
          if (cover[index] <= 0) continue;
          const distance = Math.hypot(normalX[index] - cx, normalY[index] - cy, normalZ[index] - cz) / rho;
          if (distance < nearest[index]) {
            nearest[index] = distance;
            craterIndex[index] = id + 1;
          }
        }
      }
    }
  }

  // phase: elongation in radians. tones: tritone(). print: wash | cel | halftone.
  function render({phase, tones, print, dpr = 1, halftone = true, night = NIGHT, paperNight = false}) {
    if (!albedo) build();
    const width = canvas.width;
    const height = canvas.height;
    if (!width || !height) return;
    if (!image || imageWidth !== width || imageHeight !== height) {
      image = context.createImageData(width, height);
      imageWidth = width;
      imageHeight = height;
    }
    const lightX = Math.sin(phase);
    const lightZ = -Math.cos(phase);
    const full = lightZ === 1;
    const fullPrint = full && (print !== 'halftone' || !halftone);
    const data = image.data;
    const diameter = Math.min(width, height) * DISC;
    const edge = 2 / diameter;
    const cell = 4.2 * dpr;
    const shadow = night.map((value, channel) => mix(value, tones.dark[channel], .55));
    const celTones = [shadow.map((value, channel) => mix(value, tones.mid[channel], .56)), tones.mid, tones.light];
    const mareTones = [shadow, tones.dark, tones.mid];
    for (let row = 0; row < height; row++) {
      const terrainRow = Math.min(size - 1, Math.floor((row + .5) * size / height));
      const py = height / 2 - row - .5;
      for (let column = 0; column < width; column++) {
        const terrainColumn = Math.min(size - 1, Math.floor((column + .5) * size / width));
        const terrainIndex = terrainRow * size + terrainColumn;
        const offset = (row * width + column) * 4;
        const px = column + .5 - width / 2;
        const radius = Math.min(width, height) / 2 * DISC;
        const coverage = Math.min(1, Math.max(0, radius - Math.hypot(px, py) + .5));
        if (coverage <= 0) {
          data[offset + 3] = 0;
          continue;
        }
        const x = px / radius;
        const y = py / radius;
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        const incidence = x * lightX + z * lightZ;
        // At full phase the lit hemisphere also covers the antialiased limb pixels.
        let day = fullPrint ? 1 : step(0, edge, incidence);
        const surface = albedo[terrainIndex];
        const shore = shoreline[terrainIndex];
        const softMare = 1 - step(-.025, .025, shore);
        const earthshine = .1 + .16 * (surface - EARTH_MARE_SHADE * softMare);
        const nightTint = earthshine * (paperNight ? .22 : 1);
        const rayBreak = 1 - .7 * step(1, 1.18, surface);
        const crater = craterIndex[terrainIndex];
        const relief = crater ? craterRelief(x, y, z, lightX, lightZ, CRATERS[crater - 1], diameter / dpr) : 0;
        let base;
        let ink;
        let amount;
        let reliefInk = 0;
        let reliefShade = shadow;
        let paperTone = 1;
        let mareCoverage = softMare * rayBreak;
        if (print === 'wash') {
          const paper = irregularity[terrainIndex];
          const bleed = washHalfWidth(paper, .65 * edge);
          const distances = washBandDistances(incidence, z, lightX, lightZ);
          const wetMare = (1 - step(-bleed, bleed, shore)) * rayBreak;
          mareCoverage = wetMare;
          const pools = .025 * rayBreak * pigmentPool(-shore, bleed) + (full ? 0 : .022 * pigmentPool(incidence, 2 * bleed));
          const lit = washValue(distances, paper, bleed) * (1 - .5 * MARE_INK * wetMare) - pools + .22 * relief;
          day = full ? 1 : step(0, Math.max(edge, 2 * bleed), incidence);
          base = lit < .5 ? shadow : tones.mid;
          ink = lit < .5 ? tones.mid : tones.light;
          amount = clamp(lit * 2 - Number(lit >= .5));
          const paperX = Math.floor((column + .5) / dpr * 1.3);
          const paperY = Math.floor((height - row - .5) / dpr * 1.3);
          paperTone = washPaperTone(paper, surfaceHash(paperX, paperY, 37));
        } else if (print === 'cel') {
          const reflectance = full ? .5 : bandReflectance(incidence, z);
          const band = celBandIndex(reflectance);
          base = celTones[Math.max(0, band - 1)];
          ink = mareTones[Math.max(0, band - 1)];
          const shoreAA = Math.max(.002, .65 * edge);
          mareCoverage = (1 - step(-shoreAA, shoreAA, shore)) * rayBreak;
          amount = MARE_INK * (band === 3 ? 1 : .4) * mareCoverage;
          reliefInk = .50 * relief;
        } else if (!halftone) {
          base = tones.mid;
          ink = tones.light;
          amount = 1 - SMALL_MARE_INK * softMare * rayBreak;
          reliefInk = .58 * relief;
          reliefShade = tones.mid;
        } else {
          const lit = clamp(lommel(incidence, Math.max(.02, z)) + .75 * relief) * surface;
          const u = (column + row) * .7071 / cell;
          const v = (column - row) * .7071 / cell;
          const distance = Math.hypot(u - Math.floor(u) - .5, v - Math.floor(v) - .5);
          base = tones.mid;
          ink = tones.light;
          amount = clamp((Math.sqrt(lit) * .62 - distance) * cell + .5);
          reliefInk = .35 * Math.min(0, relief);
        }
        // ImageData is not premultiplied: the colour stays whole and the edge fades through alpha.
        const reliefTone = reliefInk > 0 ? tones.light : reliefShade;
        const printedTone = [0, 1, 2].map(channel =>
          Math.min(255, mix(mix(base[channel], ink[channel], amount), reliefTone[channel], Math.abs(reliefInk)) * paperTone),
        );
        const reducedMareTone = mareCoverage > 0 ? softenMareChroma(printedTone, tones.mid) : printedTone;
        for (let channel = 0; channel < 3; channel++) {
          const earth = mix(night[channel], tones.dark[channel], nightTint);
          const printed = mix(printedTone[channel], reducedMareTone[channel], mareCoverage);
          data[offset + channel] = mix(earth, printed, day);
        }
        data[offset + 3] = 255 * coverage;
      }
    }
    context.putImageData(image, 0, 0);
  }

  return {build, render, get size() { return size; }};
}
