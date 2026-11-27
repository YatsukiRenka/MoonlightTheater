// The moon in the eyepiece. WebGL2 bakes the fixed near side once into a cube map (maria, the ray
// craters, a crater field), then shades it with Lommel–Seeliger reflectance and prints it in the
// cast's tritone: cel bands, a wash, or a 45° halftone. Frames are drawn only while a transition
// or a pointer lean is running; at rest nothing is scheduled. Without WebGL2, or after a context
// loss, the Canvas2D print in moon-surface.mjs draws single frames.
import {program, noise} from './gl-kit.mjs';
import {
  CEL_THRESHOLDS, CRATER_PROFILE, CRATERS, DISC, EARTH_MARE_SHADE, MARE_CHROMA, MARE_INK, MARE_WARPS, MARIA, NIGHT, RAYS,
  SHORE_RANGE, SHORE_WARP, SMALL_MARE_INK, WASH_BLEED, WASH_THRESHOLDS,
  bezier, createCanvasMoon, lunation, printFor, tritone,
} from './moon-surface.mjs';

const FACE = 512;
// A halftone screen needs room: smaller discs (CSS px) use flat ink and paper.
const HALFTONE_MIN = 240;
const easeMech = bezier(.62, 0, .22, 1);
const easeOut = bezier(.2, .7, .1, 1);
const weights = {wash: [1, 0, 0], cel: [0, 1, 0], halftone: [0, 0, 1]};

// The instrument's large phase path and reading label need only settled phase values. The GL
// surface carries the continuous lunation without forcing SVG layout and text work every frame.
export function phaseReadoutIsStable(move) {
  return move?.kind !== 'lunation';
}

const quadVertex = `#version 300 es
layout(location = 0) in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0., 1.); }`;

// One cube face per draw: RGB holds albedo, signed shore distance and wash variation.
// Alpha holds the crater index.
const bakeFragment = `#version 300 es
precision highp float;
uniform int uFace;
uniform float uSize;
uniform vec4 uMare[${MARIA.length}];
uniform vec3 uMareWarp[${MARIA.length}];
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
  vec3 domain = p * ${SHORE_WARP.frequency};
  vec3 warp = ${SHORE_WARP.strength} * vec3(
    ${SHORE_WARP.offsets.map(offset => `vnoise(domain + vec3(${offset.join(', ')}))`).join(',\n    ')}
  );
  float shore = ${SHORE_RANGE};
  float mare = 0.;
  for (int i = 0; i < ${MARIA.length}; i++) {
    vec4 basin = uMare[i];
    float d = length(p - basin.xyz + basin.w * (warp - uMareWarp[i])) - basin.w;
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
  // A screened print reads through dot area, so reduce the maria's albedo modulation.
  float albedo = min(1.25, (1. - .42 * ${MARE_INK} * mare) * (.9 + .12 * grain) + rays);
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
uniform vec3 uNight;
uniform float uPaperNight;
uniform float uDisc;
uniform float uDpr;
uniform float uHalftone;
uniform vec3 uLight;
uniform mat3 uRot;
uniform vec3 uDark;
uniform vec3 uMid;
uniform vec3 uBright;
uniform vec3 uStyle;
out vec4 outColor;
const vec2 CEL_THRESHOLDS = vec2(${CEL_THRESHOLDS.join(', ')});
const vec3 WASH_THRESHOLDS = vec3(${WASH_THRESHOLDS.join(', ')});
const float MARE_INK = ${MARE_INK};
const float MARE_CHROMA = ${MARE_CHROMA};
vec3 softenMareChroma(vec3 color) {
  float toneLuminance = dot(color, vec3(.2126, .7152, .0722));
  float midLuminance = dot(uMid, vec3(.2126, .7152, .0722));
  vec3 toneChroma = color - vec3(toneLuminance);
  float toneChromaLength = length(toneChroma);
  float maxChroma = MARE_CHROMA * length(uMid - vec3(midLuminance));
  float scale = toneChromaLength > 1e-6 ? min(1., maxChroma / toneChromaLength) : 1.;
  return vec3(toneLuminance) + toneChroma * scale;
}
vec3 toned(vec3 shadow, float lit) {
  return lit < .5 ? mix(shadow, uMid, clamp(lit * 2., 0., 1.)) : mix(uMid, uBright, clamp(lit * 2. - 1., 0., 1.));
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
float pigmentPool(float inside, float edge) {
  return smoothstep(0., .4 * edge, inside) * (1. - smoothstep(.4 * edge, 1.45 * edge, inside));
}
float washValue(float incidence, float emission, float irregularity, float edge, bool full) {
  // The reflectance cuts are planes through the sphere. Normalize the planes to keep the
  // softness in lunar radii as the gradients of the cuts change with phase.
  if (full) return 1.;
  vec3 scale = 1. - WASH_THRESHOLDS;
  vec3 nx = scale * uLight.x;
  vec3 nz = scale * uLight.z - WASH_THRESHOLDS;
  vec3 distance = (scale * incidence - WASH_THRESHOLDS * emission) / sqrt(nx * nx + nz * nz);
  vec3 inside = distance + (irregularity - .5) * .016;
  vec3 bands = smoothstep(-edge, edge, inside);
  float pools = max(pigmentPool(inside.x, edge), max(pigmentPool(inside.y, edge), pigmentPool(inside.z, edge)));
  return .25 + .25 * (bands.x + bands.y + bands.z) - .022 * pools;
}
// Fine paper grain is tied to the print in CSS pixels. Broad pigment variation is on the sphere.
float paperGrain(vec2 pixel) {
  vec3 p = fract(vec3(pixel, 37.) * .1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
vec3 reliefInk(vec3 ink, vec3 shadow, float relief) {
  return mix(ink, relief > 0. ? uBright : shadow, abs(relief));
}
void main() {
  vec2 p = (gl_FragCoord.xy - .5 * uRes) / (.5 * uRes.y * uDisc);
  float r = length(p);
  float edge = fwidth(r);
  float cover = 1. - smoothstep(1. - edge, 1. + edge, r);
  vec3 sphere = vec3(p, sqrt(max(0., 1. - dot(p, p))));
  float incidence = dot(sphere, uLight);
  float w = max(.002, .65 * fwidth(incidence));
  // Use the full-phase limit on the antialiased limb, where both cosines can be zero.
  bool full = uLight.z == 1.;
  float reflectance = full ? .5 : (incidence > 0. ? incidence / (incidence + sphere.z) : 0.);
  float bandEdge = max(.0001, .65 * fwidth(reflectance));
  vec3 surface = uRot * sphere;
  vec3 texel = textureLod(uSurface, surface, 0.).rgb;
  float shore = (texel.g - .5) * (2. * ${SHORE_RANGE});
  float shoreAA = clamp(.65 * fwidth(shore), .002, .02);
  if (cover <= 0.) { outColor = vec4(0.); return; }
  float albedo = texel.r * 1.25;
  float softMare = 1. - smoothstep(-.025, .025, shore);
  float rayBreak = 1. - .7 * smoothstep(1., 1.18, albedo);
  float mu = max(.02, sphere.z);
  vec3 shadow = mix(uNight, uDark, .55);
  // Earthshine: the unlit side keeps a faint ashen light tinted by the darkest ink.
  float earthTint = (.1 + .16 * (albedo - ${EARTH_MARE_SHADE} * softMare)) * mix(1., .22, uPaperNight);
  vec3 earth = mix(uNight, uDark, earthTint);
  float day = smoothstep(0., w, incidence);
  float bandDay = full ? 1. : day;
  float baseLight = lommel(incidence, mu);
  float relief = craterRelief(surface, incidence, sphere.z, baseLight);

  // Bleed the wash across the band edges and coastlines, pooling pigment just inside.
  float bleed = max(.5 * ${WASH_BLEED} * mix(.8, 1.2, texel.b), .65 * 2. / (uRes.y * uDisc));
  float wetMare = (1. - smoothstep(-bleed, bleed, shore)) * rayBreak;
  float pools = .025 * rayBreak * pigmentPool(-shore, bleed) + (full ? 0. : .022 * pigmentPool(incidence, 2. * bleed));
  float litWash = washValue(incidence, sphere.z, texel.b, bleed, full) * (1. - .5 * MARE_INK * wetMare) - pools + .22 * relief;
  float grain = paperGrain(floor(gl_FragCoord.xy / uDpr * 1.3));
  float paper = 1. + .03 * (smoothstep(.15, .85, texel.b) - .5) + .012 * (grain - .5);
  float washDay = full ? 1. : smoothstep(0., max(w, 2. * bleed), incidence);
  vec3 wash = min(vec3(1.), toned(shadow, litWash) * paper);
  wash = mix(wash, softenMareChroma(wash), wetMare);

  // Set the three cel bands before overprinting the terrain.
  vec2 bands = smoothstep(CEL_THRESHOLDS - bandEdge, CEL_THRESHOLDS + bandEdge, vec2(reflectance));
  vec3 cel = mix(mix(mix(shadow, uMid, .56), uMid, bands.x), uBright, bands.y);
  float mare = (1. - smoothstep(-shoreAA, shoreAA, shore)) * rayBreak;
  vec3 mareInk = mix(mix(shadow, uDark, bands.x), uMid, bands.y);
  cel = mix(cel, mareInk, MARE_INK * mix(.4, 1., bands.y) * mare);
  cel = reliefInk(cel, shadow, .50 * relief);
  cel = mix(cel, softenMareChroma(cel), mare);

  // Halftone: a 45° screen at large sizes, mid ink on paper when the disc is small.
  float litDot = clamp(baseLight + .75 * relief, 0., 1.) * albedo;
  float cell = 4.2 * uDpr;
  vec2 screen = mat2(.7071, -.7071, .7071, .7071) * gl_FragCoord.xy / cell;
  float dotInk = clamp((sqrt(max(0., litDot)) * .62 - length(fract(screen) - .5)) * cell + .5, 0., 1.);
  vec3 printedDots = reliefInk(mix(uMid, uBright, dotInk), shadow, .35 * min(0., relief));
  vec3 printedFlat = reliefInk(mix(uMid, uBright, 1. - ${SMALL_MARE_INK} * softMare * rayBreak), uMid, .58 * relief);
  printedDots = mix(printedDots, softenMareChroma(printedDots), softMare * rayBreak);
  printedFlat = mix(printedFlat, softenMareChroma(printedFlat), softMare * rayBreak);
  vec3 halftone = mix(mix(earth, printedFlat, bandDay), mix(earth, printedDots, day), uHalftone);

  vec3 color = uStyle.x * mix(earth, wash, washDay) + uStyle.y * mix(earth, cel, bandDay)
    + uStyle.z * halftone;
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
  gl.uniform3fv(u.uMareWarp, MARE_WARPS.flat());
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
    render({phase, tones, style, lean, dpr, diameter, night, paperNight}) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(shade.linked);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, surface);
      const s = shade.uniforms;
      gl.uniform2f(s.uRes, canvas.width, canvas.height);
      gl.uniform3fv(s.uNight, night.map(value => value / 255));
      gl.uniform1f(s.uPaperNight, paperNight ? 1 : 0);
      gl.uniform1f(s.uDisc, DISC);
      gl.uniform1f(s.uDpr, dpr);
      gl.uniform1f(s.uHalftone, diameter * DISC >= HALFTONE_MIN ? 1 : 0);
      gl.uniform3f(s.uLight, Math.sin(phase), 0, -Math.cos(phase));
      // The face turns a little toward the pointer (libration), the light stays put.
      gl.uniformMatrix3fv(s.uRot, false, rotation(-lean.x * .16, lean.y * .16));
      gl.uniform3fv(s.uDark, tones.dark.map(value => value / 255));
      gl.uniform3fv(s.uMid, tones.mid.map(value => value / 255));
      gl.uniform3fv(s.uBright, tones.light.map(value => value / 255));
      gl.uniform3fv(s.uStyle, style);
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
    render({phase, tones, style, dpr, diameter, night, paperNight}) {
      if (!moon.size) moon.build(Math.max(224, canvas.width));
      const print = ['wash', 'cel', 'halftone'][style.indexOf(Math.max(...style))];
      moon.render({phase, tones, print, dpr, night, paperNight, halftone: diameter * DISC >= HALFTONE_MIN});
    },
  };
}

const snapshot = view => ({phase: view.phase, tones: structuredClone(view.tones), style: [...view.style]});
const mixTones = (from, to, amount) => Object.fromEntries(Object.keys(to).map(name =>
  [name, to[name].map((value, channel) => from[name][channel] + (value - from[name][channel]) * amount)]));

// Mount the moon in an eyepiece element holding a <canvas>. `pointer` is the area whose pointer
// leans the moon. show({phase, colors, style}, kind) with kind 'instant' | 'lunation' | 'retint'.
export function mountMoon(aperture, {pointer, onPhase, onFirstFrame} = {}) {
  let canvas = aperture.querySelector('canvas');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const forced = matchMedia('(forced-colors: active)');
  let renderer = null;
  let contextFailed = false;

  const view = {phase: Math.PI, tones: tritone(), style: weights.cel};
  let notifiedPhase = null;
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
  const idleRenderer = {render() {}};

  function notifyPhase() {
    if (!phaseReadoutIsStable(move) || view.phase === notifiedPhase) return;
    notifiedPhase = view.phase;
    onPhase?.(view.phase);
  }

  function notifyWhenSvgIsVisible() {
    if (forced.matches || renderer === idleRenderer) notifyPhase();
  }

  function fallback() {
    // A canvas that held a WebGL context cannot give a 2D one; start from a fresh element.
    const fresh = canvas.cloneNode(false);
    canvas.replaceWith(fresh);
    canvas = fresh;
    const flat = createFlatRenderer(canvas);
    if (flat) aperture.classList?.remove('is-phase-fallback');
    else aperture.classList?.add('is-phase-fallback');
    return flat || idleRenderer;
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
      if (move) {
        view.phase = move.next.phase;
        view.tones = move.next.tones;
        view.style = weights[move.next.print];
        move = null;
      }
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
    const diameter = aperture.clientWidth;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const pixels = Math.max(1, Math.round(diameter * dpr));
    if (canvas.width !== pixels || canvas.height !== pixels) canvas.width = canvas.height = pixels;
    const paperNight = document.documentElement.dataset.theme === 'light';
    renderer.render({...view, lean, dpr, diameter, night: nightColor(aperture), paperNight});
    paintedTheme = document.documentElement.dataset.theme;
  }

  function step(now) {
    if (!move) return;
    const t = Math.min(1, (now - move.start) / move.duration);
    if (move.kind === 'lunation') {
      view.phase = move.from.phase + (move.to - move.from.phase) * easeMech(t);
      // Ink and print change while the disc is dark.
      const past = view.phase >= move.dark;
      view.tones = past ? move.next.tones : move.from.tones;
      view.style = past ? weights[move.next.print] : move.from.style;
    } else {
      const k = easeOut(t);
      view.tones = mixTones(move.from.tones, move.next.tones, k);
      view.style = move.from.style.map((value, index) => value + (weights[move.next.print][index] - value) * k);
    }
    if (t >= 1) {
      view.phase = move.next.phase;
      move = null;
    }
  }

  function settleMove() {
    if (!move) return;
    view.phase = move.next.phase;
    view.tones = move.next.tones;
    view.style = weights[move.next.print];
    target = move.next;
    move = null;
    pendingPaint = true;
    notifyWhenSvgIsVisible();
    wake();
  }

  function updateReducedMotion() {
    if (reduced.matches) settleMove();
  }

  function updateForcedColors() {
    syncRendering();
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
    if (now - lastPaintAt >= frameInterval) {
      initializeRenderer();
      step(now);
      settle();
      paint();
      notifyPhase();
      if (!notifiedFirstFrame) {
        notifiedFirstFrame = true;
        onFirstFrame?.();
      }
      lastPaintAt = now;
      pendingPaint = false;
    }
    wake();
  }

  let target = null;
  const sameInk = (first, second) => first?.print === second.print && JSON.stringify(first.tones) === JSON.stringify(second.tones);

  function show({phase, colors, style}, kind = 'instant') {
    const next = {phase, tones: tritone(colors), print: printFor(style)};
    if (kind === 'retint' && sameInk(target, next)) return;
    const instant = !shown || kind === 'instant' || reduced.matches || forced.matches || renderer?.flat || renderer === idleRenderer;
    if (instant) {
      move = null;
      target = next;
      Object.assign(view, {phase: next.phase, tones: next.tones, style: weights[next.print]});
      shown = true;
      pendingPaint = true;
      notifyWhenSvgIsVisible();
      wake();
      return;
    }
    const from = snapshot(view);
    if (kind === 'lunation') {
      // Interrupted mid-way, the new lunation starts from wherever the moon is now.
      target = next;
      move = {kind, start: performance.now(), duration: 1400, from, next, ...lunation(from.phase, next.phase)};
    } else if (move?.kind === 'lunation') {
      // A lunation in progress simply lands on the new ink.
      target = {...move.next, tones: next.tones, print: next.print};
      move.next = target;
      wake();
      return;
    } else {
      target = {...next, phase: view.phase};
      move = {kind: 'retint', start: performance.now(), duration: 600, from, next: target};
    }
    wake();
  }

  function themeChanged() {
    if (!shown) return;
    paintedTheme = document.documentElement.dataset.theme;
    pendingPaint = true;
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
      wake();
    }).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
  }

  return {show, themeChanged};
}
