// Seeded constellations: the sigil that marks each record in the history.
const minimumAngleGap = 21;

function seedText(seed) {
  return String(seed ?? '');
}

function xmur3(value) {
  let hash = 1779033703 ^ value.length;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 3432918353);
    hash = hash << 13 | hash >>> 19;
  }
  return function nextHash() {
    hash = Math.imul(hash ^ hash >>> 16, 2246822507);
    hash = Math.imul(hash ^ hash >>> 13, 3266489909);
    hash ^= hash >>> 16;
    return hash >>> 0;
  };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

export function seedRandom(seed) {
  return mulberry32(xmur3(seedText(seed))());
}

function numberOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function makeAngularGaps(count, random) {
  const freeDegrees = 360 - minimumAngleGap * count;
  const weights = Array.from({length: count}, () => -Math.log(Math.max(random(), 1e-9)));
  const totalWeight = weights.reduce((total, weight) => total + weight, 0);
  return weights.map(weight => minimumAngleGap + freeDegrees * weight / totalWeight);
}

function distanceBetween(first, second) {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function minimumSpanningLinks(stars) {
  const candidates = [];
  for (let first = 0; first < stars.length; first += 1) {
    for (let second = first + 1; second < stars.length; second += 1) {
      candidates.push({first, second, distance: distanceBetween(stars[first], stars[second])});
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.first - b.first || a.second - b.second);

  const parents = stars.map((star, index) => index);
  const find = index => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  };
  const links = [];
  const neighbors = stars.map(() => []);
  for (const edge of candidates) {
    const firstRoot = find(edge.first);
    const secondRoot = find(edge.second);
    if (firstRoot === secondRoot) continue;
    parents[firstRoot] = secondRoot;
    links.push([edge.first, edge.second]);
    neighbors[edge.first].push(edge.second);
    neighbors[edge.second].push(edge.first);
    if (links.length === stars.length - 1) break;
  }

  if (stars.length >= 8) {
    // A shared tree neighbor closes a three-star loop.
    const extra = candidates.find(({first, second}) =>
      neighbors[first].some(index => neighbors[second].includes(index))
    );
    if (extra) links.push([extra.first, extra.second]);
  }
  return links;
}

export function constellation(seed, options = {}) {
  const inner = numberOr(options.inner, 7);
  const outer = numberOr(options.outer, 25);
  const cx = numberOr(options.cx, 0);
  const cy = numberOr(options.cy, 0);
  const lowRadius = Math.min(inner, outer);
  const highRadius = Math.max(inner, outer);
  const radiusRange = highRadius - lowRadius;
  const radiusMargin = Math.min(0.000001, radiusRange / 4);
  const dotScale = radiusRange / 44;
  const random = seedRandom(seed);
  const count = 6 + Math.floor(random() * 4);
  const gaps = makeAngularGaps(count, random);
  let angle = random() * 360;
  const stars = [];

  for (let index = 0; index < count; index += 1) {
    const radians = angle * Math.PI / 180;
    const radius = radiusRange
      ? lowRadius + radiusMargin + random() * Math.max(0, radiusRange - radiusMargin * 2)
      : lowRadius;
    const size = (1.6 + random() * 1.6) * dotScale;
    stars.push({
      x: cx + Math.cos(radians) * radius,
      y: cy + Math.sin(radians) * radius,
      r: size
    });
    angle += gaps[index];
  }

  return {stars, links: minimumSpanningLinks(stars)};
}

function formattedNumber(value) {
  const rounded = Number(value.toFixed(3));
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

export function sigil(seed) {
  const data = constellation(seed, {inner: 7, outer: 25, cx: 32, cy: 32});
  const links = data.links.map(([firstIndex, secondIndex]) => {
    const first = data.stars[firstIndex];
    const second = data.stars[secondIndex];
    return `<path class="sigil-link" d="M${formattedNumber(first.x)} ${formattedNumber(first.y)}L${formattedNumber(second.x)} ${formattedNumber(second.y)}"/>`;
  }).join('');
  const stars = data.stars.map(star =>
    `<circle class="sigil-star" cx="${formattedNumber(star.x)}" cy="${formattedNumber(star.y)}" r="${formattedNumber(star.r)}"/>`
  ).join('');
  return `<svg class="sigil" viewBox="0 0 64 64" aria-hidden="true" focusable="false"><circle class="sigil-frame" cx="32" cy="32" r="30" fill="none"/>${links}${stars}</svg>`;
}
