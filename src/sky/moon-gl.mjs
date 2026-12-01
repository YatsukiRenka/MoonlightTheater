// WebGL2 bakes the fixed lunar terrain once, then shades it under a tilted light with a palette
// wash. Frames run only during a transition or pointer lean. Canvas2D and SVG draw single frames.
import {program, noise, washNoise} from './gl-kit.mjs';
import {
  CRATER_PROFILE, CRATERS, DISC, EARTH_MARE_SHADE, MARE_TANGENTS, MARIA, NIGHT, NIGHT_HATCH,
  MOON_MARE_STRENGTH, MOON_RELIEF_STRENGTH, RAYS, SHORE_RANGE, SHORE_TURN, SHORE_WARP, SHORE_WARP_LIMIT,
  TERMINATOR_HALF_WIDTH, WASH_GRAIN_FREQUENCY, WASH_GRAIN_STRENGTH, WASH_POOL_CORE, WASH_POOL_EDGE,
  WASH_POOL_OPACITY, WASH_TERMINATOR_BLEED,
  bezier, createCanvasMoon, lunation, moonInks, moonLight, tritone, washPools,
} from './moon-surface.mjs';

const FACE = 512;
const easeMech = bezier(.62, 0, .22, 1);
const easeOut = bezier(.2, .7, .1, 1);

// The instrument's large phase path and reading label need only settled phase values. The GL
// surface carries the continuous lunation without forcing SVG layout and text work every frame.
export function phaseReadoutIsStable(move) {
  return move?.kind !== 'lunation';
}

export function moonFramePacing(now, lastPaintAt, frameInterval = 1000 / 60) {
  if (!Number.isFinite(lastPaintAt)) return {paint: true, lastPaintAt: now};

  // Allow 1 ms for early frames and one microsecond for timestamp rounding.
  const tolerance = 1.001;
  const elapsed = now - lastPaintAt;
  if (elapsed < frameInterval - tolerance) return {paint: false, lastPaintAt};

  // Advance an early frame to its next cadence slot, so the tolerance does not cause bursts.
  return {
    paint: true,
    lastPaintAt: now + tolerance - ((elapsed + tolerance) % frameInterval),
  };
}

const quadVertex = `#version 300 es
layout(location = 0) in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0., 1.); }`;

// One cube face per draw: RGB holds albedo, signed shore distance and edge variation.
// Alpha holds the crater index.
const bakeFragment = `#version 300 es
precision highp float;
uniform int uFace;
uniform float uSize;
uniform vec4 uMare[${MARIA.length}];
uniform vec3 uMareEast[${MARIA.length}];
uniform float uDepth[${MARIA.length}];
uniform vec4 uRay[${RAYS.length}];
uniform float uGain[${RAYS.length}];
uniform vec4 uCrater[${CRATERS.length}];
out vec4 outColor;
${noise}
vec3 faceDir(int face, vec2 st) {
  vec2 c = st * 2. - 1.;
  if (face == 0) return vec3(1., -c.y, -c.x);
  if (face == 1) return vec3(-1., -c.y, c.x);
  if (face == 2) return vec3(c.x, 1., c.y);
  if (face == 3) return vec3(c.x, -1., -c.y);
  if (face == 4) return vec3(c.x, -c.y, 1.);
  return vec3(-c.x, -c.y, -1.);
}
void main() {
  vec3 p = normalize(faceDir(uFace, gl_FragCoord.xy / uSize));
  float shore = ${SHORE_RANGE};
  float mare = 0.;
  for (int i = 0; i < ${MARIA.length}; i++) {
    vec4 basin = uMare[i];
    float distance = length(p - basin.xyz);
    if (distance > basin.w * (1. + ${SHORE_WARP_LIMIT}) + ${SHORE_RANGE}) continue;
    vec3 east = uMareEast[i];
    vec3 north = cross(basin.xyz, east);
    float x = dot(p, east);
    float angle = atan(dot(p, north), x == 0. ? 1e-7 : x) + float(i) * ${SHORE_TURN};
    float warp = ${SHORE_WARP.map(([frequency, amplitude, phase]) =>
      `${amplitude} * cos(${frequency}. * angle + ${phase.toFixed(2)})`).join(' +\n      ')};
    float d = distance - basin.w * (1. + warp);
    shore = min(shore, d);
    mare = max(mare, uDepth[i] * (1. - smoothstep(-.02, .02, d)));
  }
  float rays = 0.;
  for (int i = 0; i < ${RAYS.length}; i++) {
    vec3 c = uRay[i].xyz;
    vec3 dv = p - c;
    float d = length(dv) / uRay[i].w;
    if (d >= 1.) continue;
    vec3 t1 = normalize(cross(c, vec3(.31, .95, .12)));
    float az = atan(dot(dv, cross(c, t1)), dot(dv, t1));
    float streak = smoothstep(.3, .8, vnoise(vec3(cos(az) * 6., sin(az) * 6., float(i) * 7.3)));
    rays = max(rays, uGain[i] * pow(1. - d, 2.2) * mix(1., .25 + 1.1 * streak, smoothstep(.06, .2, d)));
  }
  float grain = fbm(p * 11. + vec3(9., 0., 0.));
  float albedo = min(1.25, (1. - .17 * mare) * (.9 + .12 * grain) + rays);
  float crater = 0.;
  float nearest = ${CRATER_PROFILE.outer};
  for (int i = 0; i < ${CRATERS.length}; i++) {
    float distance = length(p - uCrater[i].xyz) / uCrater[i].w;
    if (distance < nearest) {
      nearest = distance;
      crater = float(i + 1) / 255.;
    }
  }
  float irregularity = vnoise(p * 2.6 + vec3(6., 2., 9.));
  outColor = vec4(albedo / 1.25, clamp(.5 + shore / (2. * ${SHORE_RANGE}), 0., 1.), irregularity, crater);
}`;

const moonFragment = `#version 300 es
precision highp float;
uniform highp samplerCube uSurface;
uniform highp samplerCube uCraterIndex;
uniform vec4 uCrater[${CRATERS.length}];
uniform vec2 uRes;
uniform float uPaperNight;
uniform float uDisc;
uniform float uDpr;
uniform vec3 uLight;
uniform mat3 uRot;
uniform vec3 uPool[3];
uniform vec3 uPoolInk[3];
uniform vec3 uHighland;
uniform vec3 uNightGround;
uniform vec3 uNightInk;
uniform vec3 uTerminator;
out vec4 outColor;
${washNoise}

// Frequencies and displacements are measured in lunar radii.
const float WARP_FREQUENCY = 2.7;
const float WARP_AMOUNT = .25;
const float GRAIN_FREQUENCY = ${WASH_GRAIN_FREQUENCY.toFixed(1)};
const vec3 POOL_OPACITY = vec3(${WASH_POOL_OPACITY.join(', ')});

vec3 srgbFromOklab(vec3 lab) {
  float l = lab.x + .3963377774 * lab.y + .2158037573 * lab.z;
  float m = lab.x - .1055613458 * lab.y - .0638541728 * lab.z;
  float s = lab.x - .0894841775 * lab.y - 1.2914855480 * lab.z;
  vec3 lms = vec3(l * l * l, m * m * m, s * s * s);
  vec3 linearRgb = clamp(vec3(
    dot(lms, vec3(4.0767416621, -3.3077115913, .2309699292)),
    dot(lms, vec3(-1.2684380046, 2.6097574011, -.3413193965)),
    dot(lms, vec3(-.0041960863, -.7034186147, 1.7076147010))
  ), 0., 1.);
  return mix(1.055 * pow(linearRgb, vec3(1. / 2.4)) - .055, 12.92 * linearRgb, lessThanEqual(linearRgb, vec3(.0031308)));
}
float lommel(float incidence, float mu) {
  return incidence > 0. ? min(1., 2. * incidence / (incidence + mu)) : 0.;
}
float stepSlope(float a, float b, float value) {
  float t = clamp((value - a) / (b - a), 0., 1.);
  return 6. * t * (1. - t) / (b - a);
}
float craterRelief(vec3 p, float incidence, float z, float baseLight) {
  if (incidence <= 0.) return 0.;
  // Indices must never be interpolated across neighbouring texels.
  int index = int(textureLod(uCraterIndex, p, 0.).a * 255. + .5) - 1;
  if (index < 0) return 0.;
  vec4 crater = uCrater[index];
  float diameter = uRes.y * uDisc / uDpr;
  float reveal = smoothstep(2.5, 4.5, crater.w * diameter * sqrt(z));
  if (reveal <= 0.) return 0.;
  vec3 light = uRot * uLight;
  float facing = dot(p, crater.xyz);
  vec3 q = (p - facing * crater.xyz) / crater.w;
  float distance = length(q);
  float sun = dot(crater.xyz, light);
  const float floorRadius = ${CRATER_PROFILE.floor};
  const float depth = ${CRATER_PROFILE.depth};
  float slope = depth * stepSlope(floorRadius, 1., distance)
    - ${CRATER_PROFILE.rim} * stepSlope(1., ${CRATER_PROFILE.outer}, distance);
  float localLight = incidence - slope * (facing * incidence - sun) / max(crater.w * distance, 1e-6);

  float castShadow = 0.;
  float tangentLight = sqrt(max(0., 1. - sun * sun));
  if (distance < 1. && tangentLight > 1e-4) {
    float along = dot(q, light) / tangentLight;
    float travel = sqrt(max(0., 1. - distance * distance + along * along)) - along;
    float clearance = depth * (1. - smoothstep(floorRadius, 1., distance))
      - travel * (incidence / tangentLight + .5 * crater.w * travel);
    castShadow = smoothstep(-.025, .025, clearance) * smoothstep(0., .06, travel)
      * (1. - smoothstep(.89, 1., distance));
  }
  return reveal * (clamp(lommel(localLight, max(.02, z)) - baseLight, -.55, .55) - .42 * castShadow);
}
float hatchIntegral(float position) {
  return floor(position) * ${NIGHT_HATCH.coverage} + min(fract(position), ${NIGHT_HATCH.coverage});
}
void main() {
  vec2 p = (gl_FragCoord.xy - .5 * uRes) / (.5 * uRes.y * uDisc);
  float r = length(p);
  float edge = fwidth(r);
  float cover = 1. - smoothstep(1. - edge, 1. + edge, r);
  vec3 sphere = vec3(p, sqrt(max(0., 1. - dot(p, p))));
  float incidence = dot(sphere, uLight);
  // Use the full-phase limit on the antialiased limb, where both cosines can be zero.
  bool full = uLight.z == 1.;
  vec3 surface = uRot * sphere;
  vec3 texel = textureLod(uSurface, surface, 0.).rgb;
  float shore = (texel.g - .5) * (2. * ${SHORE_RANGE});
  if (cover <= 0.) { outColor = vec4(0.); return; }
  float pixel = 2. / (uRes.y * uDisc);
  // Signed screen distance to the projected terminator. Taper into the limb and
  // leave room for both hemispheres when one is a thin crescent. The terrain has its own basis.
  vec2 acrossLight = uLight.xy / max(1e-7, length(uLight.xy));
  float along = dot(p, acrossLight);
  float across = dot(p, vec2(-acrossLight.y, acrossLight.x));
  float span = sqrt(max(0., 1. - across * across));
  float normal = span / max(.001, length(vec2(span, uLight.z * across)));
  float distance = (along + uLight.z * span) * normal;
  float wetEdge = min(${WASH_TERMINATOR_BLEED}, .17 * (1. - abs(uLight.z))) * span * normal;
  float softness = max(.5 * pixel, wetEdge);
  float day = full ? 1. : uLight.z == -1. ? 0.
    : smoothstep(-softness, softness, distance + (texel.b - .5) * wetEdge * .7);
  float bandWidth = min(${TERMINATOR_HALF_WIDTH} * pixel * uDpr * span, .25 * (1. - abs(uLight.z)) * span * normal);
  float band = bandWidth > 0. ? smoothstep(0., .45, span) * (1. - smoothstep(0., bandWidth, abs(distance))) : 0.;
  float albedo = texel.r * 1.25;
  float softMare = 1. - smoothstep(-.025, .025, shore);
  float earthshine = .1 + .16 * (albedo - ${EARTH_MARE_SHADE} * softMare);
  vec3 earth = mix(uNightGround, uNightInk, earthshine);
  if (uPaperNight > 0. && day < 1.) {
    // Integrate the fine hatch over a device pixel to retain its ink coverage at 1× DPR.
    float hatchStep = .7071067812 / (${NIGHT_HATCH.period} * uDpr);
    float hatch = (gl_FragCoord.x - gl_FragCoord.y) * hatchStep;
    float coverage = (hatchIntegral(hatch + hatchStep) - hatchIntegral(hatch - hatchStep)) / (2. * hatchStep);
    earth = mix(uNightGround, uNightInk, coverage);
    earth.x += .035 * earthshine * (1. - coverage);
  }
  vec3 daylight = uHighland;
  if (day > 0.) {
    // Warp the radial fields twice at low frequencies for soft, irregular overlaps.
    vec2 pigmentPoint = p * WARP_FREQUENCY + vec2(11., 4.);
    vec2 warp = pigmentNoise(pigmentPoint) - .5;
    vec2 detail = pigmentNoise(pigmentPoint * 1.8 + warp * 3.8) - .5;
    vec2 warped = p + WARP_AMOUNT * (warp + .36 * detail);
    for (int i = 0; i < 3; i++) {
      vec3 pool = uPool[i];
      float reach = length(warped - pool.xy) / pool.z;
      float strength = POOL_OPACITY[i] * (1. - smoothstep(${WASH_POOL_CORE}, ${WASH_POOL_EDGE}, reach));
      daylight = mix(daylight, uPoolInk[i], strength);
    }
    float grain = pigmentHash(floor(p * GRAIN_FREQUENCY)).x - .5;
    float grainFade = 1. - smoothstep(.65, 1.2, pixel * GRAIN_FREQUENCY);
    float rayBreak = 1. - .7 * smoothstep(1., 1.18, albedo);
    float baseLight = lommel(incidence, max(.02, sphere.z));
    float relief = craterRelief(surface, incidence, sphere.z, baseLight);
    daylight.x += .05 * ((full ? 1. : baseLight) - 1.) + ${WASH_GRAIN_STRENGTH} * grain * grainFade + .06 * (albedo - .95)
      - ${MOON_MARE_STRENGTH} * softMare * rayBreak + ${MOON_RELIEF_STRENGTH} * relief;
  }
  vec3 color = srgbFromOklab(mix(mix(earth, daylight, day), uTerminator, band));
  outColor = vec4(color * cover, cover);
}`;

function rotation(yaw, pitch) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  // R = Rx(pitch) · Ry(yaw), column-major for WebGL.
  return new Float32Array([cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]);
}

function nightColor(aperture) {
  const value = getComputedStyle(aperture).getPropertyValue('--moon-night').trim();
  const hex = /^#([\da-f]{6})$/i.exec(value);
  if (hex) {
    const color = Number.parseInt(hex[1], 16);
    return [color >> 16 & 255, color >> 8 & 255, color & 255];
  }
  const rgb = /^rgb\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/i.exec(value);
  return rgb ? rgb.slice(1).map(Number) : NIGHT;
}

function createGLRenderer(canvas) {
  const gl = canvas.getContext('webgl2', {premultipliedAlpha: true, antialias: false, alpha: true});
  if (!gl) return null;
  let shade;
  let bake;
  try {
    shade = program(gl, quadVertex, moonFragment);
    bake = program(gl, quadVertex, bakeFragment);
  } catch (error) {
    console.warn('Moon shader unavailable', error);
    return null;
  }
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.bindVertexArray(gl.createVertexArray());
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // The near side never changes, so it is baked once.
  const surface = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, surface);
  for (let face = 0; face < 6; face++) {
    gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, 0, gl.RGBA8, FACE, FACE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const craterSampler = gl.createSampler();
  gl.samplerParameteri(craterSampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.samplerParameteri(craterSampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) {
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, axis, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(craterSampler, axis, gl.CLAMP_TO_EDGE);
  }
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_CUBE_MAP, surface);
  gl.bindSampler(1, craterSampler);
  const framebuffer = gl.createFramebuffer();
  gl.useProgram(bake.linked);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.viewport(0, 0, FACE, FACE);
  gl.disable(gl.BLEND);
  gl.disable(gl.DITHER);
  const u = bake.uniforms;
  gl.uniform1f(u.uSize, FACE);
  gl.uniform4fv(u.uMare, MARIA.flatMap(([x, y, z, reach]) => [x, y, z, reach]));
  gl.uniform3fv(u.uMareEast, MARE_TANGENTS.flatMap(([east]) => east));
  gl.uniform1fv(u.uDepth, MARIA.map(entry => entry[4]));
  gl.uniform4fv(u.uRay, RAYS.flatMap(([x, y, z, reach]) => [x, y, z, reach]));
  gl.uniform1fv(u.uGain, RAYS.map(entry => entry[4]));
  const craterData = new Float32Array(CRATERS.flat());
  gl.uniform4fv(u.uCrater, craterData);
  for (let face = 0; face < 6; face++) {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, surface, 0);
    gl.uniform1i(u.uFace, face);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(framebuffer);
  gl.deleteProgram(bake.linked);
  gl.useProgram(shade.linked);
  gl.uniform1i(shade.uniforms.uSurface, 0);
  gl.uniform1i(shade.uniforms.uCraterIndex, 1);
  gl.uniform4fv(shade.uniforms.uCrater, craterData);

  return {
    render({phase, tilt, pools, tones, lean, dpr, night, paperNight}) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(shade.linked);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, surface);
      const s = shade.uniforms;
      const inks = moonInks(tones, night, paperNight);
      gl.uniform2f(s.uRes, canvas.width, canvas.height);
      gl.uniform1f(s.uPaperNight, paperNight ? 1 : 0);
      gl.uniform1f(s.uDisc, DISC);
      gl.uniform1f(s.uDpr, dpr);
      gl.uniform3fv(s.uLight, moonLight(phase, tilt));
      // The face turns a little toward the pointer (libration), the light stays put.
      gl.uniformMatrix3fv(s.uRot, false, rotation(-lean.x * .16, lean.y * .16));
      gl.uniform3fv(s.uHighland, inks.highland);
      if (pools.length) gl.uniform3fv(s.uPool, pools.flat());
      gl.uniform3fv(s.uPoolInk, inks.pools.flat());
      gl.uniform3fv(s.uNightGround, inks.nightGround);
      gl.uniform3fv(s.uNightInk, inks.nightInk);
      gl.uniform3fv(s.uTerminator, inks.terminator);
      gl.disable(gl.BLEND);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

function createFlatRenderer(canvas) {
  const moon = createCanvasMoon(canvas);
  if (!moon) return null;
  return {
    flat: true,
    render(view) {
      if (!moon.size) moon.build(Math.max(224, canvas.width));
      moon.render(view);
    },
  };
}

const mixTones = (from, to, amount) => Object.fromEntries(Object.keys(to).map(name =>
  [name, to[name].map((value, channel) => from[name][channel] + (value - from[name][channel]) * amount)]));

// Mount the moon in an eyepiece element holding a <canvas>. `pointer` is the area whose pointer
// leans the moon. show({phase, tilt, seed, colors}, kind) takes 'instant' | 'lunation' | 'retint'.
export function mountMoon(aperture, {pointer, onPhase, onFirstFrame, onFallback} = {}) {
  let canvas = aperture.querySelector('canvas');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const forced = matchMedia('(forced-colors: active)');
  let renderer = null;
  let contextFailed = false;

  const view = {phase: Math.PI, tilt: 0, seed: '', tones: tritone()};
  let notifiedPhase;
  let notifiedTilt;
  let notifiedFirstFrame = false;
  let shown = false;
  let move = null;
  const lean = {x: 0, y: 0};
  const leanTo = {x: 0, y: 0};
  let frame = 0;
  let inViewport = typeof IntersectionObserver !== 'function';
  let renderable = false;
  let suspendedAt = performance.now();
  let suspendedMove = null;
  let pendingPaint = false;
  let lastPaintAt = -Infinity;
  let paintedTheme = document.documentElement.dataset.theme;

  const frameInterval = 1000 / 60;
  const svgRenderer = {flat: true};

  function notifyPhase() {
    if (!phaseReadoutIsStable(move) || (view.phase === notifiedPhase && view.tilt === notifiedTilt)) return;
    notifiedPhase = view.phase;
    notifiedTilt = view.tilt;
    onPhase?.(view.phase, view.tilt);
  }

  function paintSvgIfVisible() {
    if (!shown || move || (!forced.matches && renderer !== svgRenderer)) return;
    paint();
    notifyPhase();
    pendingPaint = false;
  }

  function fallback() {
    // A canvas that held a WebGL context cannot give a 2D one; start from a fresh element.
    const fresh = canvas.cloneNode(false);
    canvas.replaceWith(fresh);
    canvas = fresh;
    const flat = createFlatRenderer(canvas);
    if (flat) aperture.classList?.remove('is-phase-fallback');
    else aperture.classList?.add('is-phase-fallback');
    return flat || svgRenderer;
  }

  function contextLost(event) {
    event.preventDefault();
    contextFailed = true;
    renderer = null;
    pendingPaint = true;
    wake();
  }

  function initializeRenderer() {
    if (renderer) return;
    if (!contextFailed) renderer = createGLRenderer(canvas);
    if (!renderer) {
      renderer = fallback();
      if (move) finishMove();
      lean.x = leanTo.x = 0;
      lean.y = leanTo.y = 0;
      return;
    }
    canvas.addEventListener('webglcontextlost', contextLost, {once: true});
  }

  function canRender() {
    return inViewport && aperture.clientWidth > 0 && !forced.matches && document.visibilityState === 'visible';
  }

  function hasLean() {
    return Math.abs(leanTo.x - lean.x) + Math.abs(leanTo.y - lean.y) >= .002;
  }

  function wake() {
    if (frame || !renderable || !shown || (!pendingPaint && !move && !hasLean())) return;
    frame = requestAnimationFrame(tick);
  }

  function syncRendering() {
    const allowed = canRender();
    if (allowed === renderable) return;
    if (!allowed) {
      renderable = false;
      suspendedAt = performance.now();
      suspendedMove = move;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      return;
    }

    const now = performance.now();
    if (move) {
      if (move === suspendedMove) move.start += now - suspendedAt;
      else move.start = now;
    }
    suspendedAt = 0;
    suspendedMove = null;
    renderable = true;
    pendingPaint = shown;
    wake();
  }

  function paint() {
    paintedTheme = document.documentElement.dataset.theme;
    const paperNight = paintedTheme === 'light';
    const night = nightColor(aperture);
    const renderView = {...view, pools: washPools(view.seed, view.phase, view.tilt)};
    if (forced.matches || renderer === svgRenderer) {
      onFallback?.(renderView, night, paperNight);
      return;
    }
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pixels = Math.max(1, Math.round(aperture.clientWidth * dpr));
    if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels;
    renderer.render({...renderView, lean, dpr, night, paperNight});
  }

  function step(now) {
    if (!move) return;
    const t = Math.max(0, Math.min(1, (now - move.start) / move.duration));
    if (t >= 1) {
      finishMove();
      return;
    }
    if (move.kind === 'lunation') {
      const k = easeMech(t);
      view.phase = move.from.phase + (move.to - move.from.phase) * k;
      view.tilt = move.from.tilt + (move.next.tilt - move.from.tilt) * k;
      // Switch pigment and pool positions while the disc is dark.
      const source = view.phase >= move.dark ? move.next : move.from;
      view.tones = source.tones;
      view.seed = source.seed;
    } else {
      view.tones = mixTones(move.from.tones, move.next.tones, easeOut(t));
    }
  }

  function finishMove() {
    Object.assign(view, move.next);
    move = null;
  }

  function updateReducedMotion() {
    if (!reduced.matches || !move) return;
    finishMove();
    pendingPaint = true;
    paintSvgIfVisible();
    wake();
  }

  function updateForcedColors() {
    syncRendering();
    if (forced.matches) paintSvgIfVisible();
  }

  function settle() {
    lean.x += (leanTo.x - lean.x) * .14;
    lean.y += (leanTo.y - lean.y) * .14;
    if (!hasLean()) {
      lean.x = leanTo.x;
      lean.y = leanTo.y;
    }
  }

  function tick(now) {
    frame = 0;
    if (!canRender()) {
      syncRendering();
      return;
    }
    const pacing = moonFramePacing(now, lastPaintAt, frameInterval);
    if (pacing.paint) {
      initializeRenderer();
      step(now);
      settle();
      paint();
      notifyPhase();
      if (!notifiedFirstFrame) {
        notifiedFirstFrame = true;
        onFirstFrame?.();
      }
      lastPaintAt = pacing.lastPaintAt;
      pendingPaint = false;
    }
    wake();
  }

  let target = null;
  const sameInk = (first, second) => JSON.stringify(first?.tones) === JSON.stringify(second.tones);

  function show({phase, tilt = 0, seed = '', colors}, kind = 'instant') {
    const next = {phase, tilt, seed, tones: tritone(colors)};
    if (kind === 'retint' && sameInk(target, next)) return;
    const instant = !shown || kind === 'instant' || reduced.matches || forced.matches || renderer?.flat;
    if (instant) {
      move = null;
      target = next;
      Object.assign(view, next);
      shown = true;
      pendingPaint = true;
      paintSvgIfVisible();
      wake();
      return;
    }
    const from = {...view};
    if (kind === 'lunation') {
      // Interrupted mid-way, the new lunation starts from wherever the moon is now.
      target = next;
      move = {kind, start: performance.now(), duration: 1400, from, next, ...lunation(from.phase, next.phase)};
    } else if (move?.kind === 'lunation') {
      // A lunation in progress simply lands on the new ink.
      target = {...move.next, tones: next.tones};
      move.next = target;
      wake();
      return;
    } else {
      target = {...view, tones: next.tones};
      move = {kind: 'retint', start: performance.now(), duration: 600, from, next: target};
    }
    wake();
  }

  function themeChanged() {
    if (!shown) return;
    paintedTheme = document.documentElement.dataset.theme;
    pendingPaint = true;
    if (forced.matches) {
      paintSvgIfVisible();
      return;
    }
    if (renderer && renderable) {
      paint();
      lastPaintAt = performance.now();
      pendingPaint = false;
      return;
    }
    wake();
  }

  if (pointer) {
    pointer.addEventListener('pointermove', event => {
      if (!renderable || renderer?.flat || reduced.matches || !fine.matches || event.pointerType === 'touch') return;
      const box = aperture.getBoundingClientRect();
      const reach = pointer.getBoundingClientRect().width / 2 || 1;
      leanTo.x = Math.max(-1, Math.min(1, (event.clientX - box.left - box.width / 2) / reach));
      leanTo.y = Math.max(-1, Math.min(1, (event.clientY - box.top - box.height / 2) / reach));
      wake();
    });
    pointer.addEventListener('pointerleave', () => {
      leanTo.x = 0;
      leanTo.y = 0;
      if (lean.x || lean.y) wake();
    });
  }

  new ResizeObserver(() => {
    pendingPaint = true;
    syncRendering();
    wake();
  }).observe(aperture);

  if (typeof IntersectionObserver === 'function') {
    new IntersectionObserver(entries => {
      inViewport = Boolean(entries[0]?.isIntersecting && entries[0].intersectionRatio > 0);
      syncRendering();
    }).observe(aperture);
  }
  if (typeof forced.addEventListener === 'function') forced.addEventListener('change', updateForcedColors);
  else if (typeof forced.addListener === 'function') forced.addListener(updateForcedColors);
  if (typeof reduced.addEventListener === 'function') reduced.addEventListener('change', updateReducedMotion);
  else if (typeof reduced.addListener === 'function') reduced.addListener(updateReducedMotion);
  document.addEventListener('visibilitychange', syncRendering);
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      const theme = document.documentElement.dataset.theme;
      if (theme === paintedTheme) return;
      paintedTheme = theme;
      pendingPaint = true;
      if (forced.matches) paintSvgIfVisible();
      wake();
    }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
  }

  return {show, themeChanged};
}
