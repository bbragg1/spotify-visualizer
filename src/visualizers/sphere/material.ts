import { AdditiveBlending, Color, DoubleSide, ShaderMaterial, Vector2, Vector3 } from 'three';
import { BAND_NAMES, SPECTRUM_SIZE } from '../../audio/bands';
import { PALETTE_SLOTS, PATCH_ANCHORS } from '../../color/palette';

/** How many points can be grabbed and stretched at once (one per finger). */
export const GRAB_SLOTS = 4;

/** Uniforms shared by every material in the sphere (one object, mutated each frame). */
export function createSharedUniforms() {
  return {
    uTime: { value: 0 },
    uBeat: { value: 0 },
    uEnergy: { value: 0 },
    uBands: { value: new Float32Array(BAND_NAMES.length) },
    uSpectrum: { value: new Float32Array(SPECTRUM_SIZE) },
    // Album palette: one blended patch per slot, sized by its weight.
    uPalette: { value: Array.from({ length: PALETTE_SLOTS }, () => new Color()) },
    uPaletteW: { value: new Float32Array(PALETTE_SLOTS) },
    uAnchors: { value: PATCH_ANCHORS.map(([x, y, z]) => new Vector3(x, y, z)) },
    uRadius: { value: 1 },
    // Settings (1 = default)
    uBassGain: { value: 1 },
    uMidGain: { value: 1 },
    uTrebleGain: { value: 1 },
    uBeatGain: { value: 1 },
    uWobbleGain: { value: 1 },
    uActivity: { value: 1 }, // 0 while moving: music/noise reactions paused
    uPulse: { value: 0 }, // music-gesture feedback: whole-sphere swell + glow (0..1)
    // Fat lines
    uResolution: { value: new Vector2(1, 1) }, // drawing-buffer pixels
    uLineWidth: { value: 1.5 }, // drawing-buffer pixels
  };
}
export type SharedUniforms = ReturnType<typeof createSharedUniforms>;

// Ashima Arts / Stefan Gustavson 3D simplex noise (MIT).
const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x - floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
`;


const COMMON = /* glsl */ `
uniform float uTime;
uniform float uBeat;
uniform float uEnergy;
uniform float uBands[${BAND_NAMES.length}];
uniform float uSpectrum[${SPECTRUM_SIZE}];
uniform float uRadius;
uniform float uBassGain;
uniform float uMidGain;
uniform float uTrebleGain;
uniform float uBeatGain;
uniform float uWobbleGain;
uniform float uActivity;
uniform float uPulse;
uniform vec3 uPalette[${PALETTE_SLOTS}];
uniform float uPaletteW[${PALETTE_SLOTS}];
uniform vec3 uAnchors[${PALETTE_SLOTS}];

// Color at sphere direction n: every palette color owns a patch around its
// anchor (bigger weight = bigger patch) and patches fade into each other.
// The pattern drifts slowly so it feels alive.
vec3 paletteColor(vec3 n) {
  float a = uTime * 0.03;
  float c = cos(a), s = sin(a);
  n = vec3(c * n.x + s * n.z, n.y, -s * n.x + c * n.z);
  vec3 col = vec3(0.0);
  float total = 1e-6;
  for (int i = 0; i < ${PALETTE_SLOTS}; i++) {
    float w = uPaletteW[i] * exp(9.0 * dot(n, uAnchors[i]));
    col += w * uPalette[i];
    total += w;
  }
  return col / total;
}

float spectrumAt(float x) {
  float f = clamp(x, 0.0, 1.0) * ${SPECTRUM_SIZE - 1}.0;
  int i0 = int(floor(f));
  int i1 = min(i0 + 1, ${SPECTRUM_SIZE - 1});
  return mix(uSpectrum[i0], uSpectrum[i1], fract(f));
}

// Response curve: everyday levels stay small, only extremes (near 1) push far.
// 0.35 -> 0.12, 0.6 -> 0.25, 0.8 -> 0.51, 1.0 -> 1.0
float shapeLvl(float v) {
  v = clamp(v, 0.0, 1.0);
  return v * (0.25 + 0.75 * v * v);
}
`;

/**
 * How the sphere reacts. |latitude| picks the frequency:
 *   equator  -> sub/bass : swells
 *   mid-lats -> mids     : organic noise bending (the "wobbly strands" look)
 *   poles    -> treble   : small, fast shimmering ripples
 * plus the spectrum for detail, a whole-sphere breathe with loudness, a kick on
 * beats, and the elastic stretch toward the cursor while dragging.
 */
const LINE_VERTEX = /* glsl */ `
${COMMON}
${NOISE}
uniform vec3 uGrabDir[${GRAB_SLOTS}];
uniform vec3 uGrabPull[${GRAB_SLOTS}];
uniform vec2 uResolution;
uniform float uLineWidth;
attribute vec3 iStart;
attribute vec3 iEnd;
attribute float iLine;
varying float vGlow;
varying vec3 vColor;
varying float vFacing;
varying float vEdge;
varying float vHalf;

vec3 displace(vec3 n, float line, out float glow) {
  float disp = 0.0;
  float global = 0.0;
  float treb = 0.0;

  // uActivity drops to 0 while the sphere is being moved: skip all of the
  // music/noise work then, leaving only the idle spin and the stretch.
  if (uActivity > 0.001) {
    float a = abs(n.y);
    float az = atan(n.z, n.x);

    float bassW = 1.0 - smoothstep(0.05, 0.5, a);
    float midW  = smoothstep(0.15, 0.45, a) * (1.0 - smoothstep(0.6, 0.85, a));
    float trebW = smoothstep(0.55, 0.85, a);

    float bassLvl = shapeLvl(uBands[0] * 0.45 + uBands[1] * 0.55) * uBassGain;
    float midLvl  = shapeLvl(uBands[2] * 0.4 + uBands[3] * 0.6) * uMidGain;
    float trebLvl = shapeLvl(uBands[4] * 0.4 + uBands[5] * 0.6) * uTrebleGain;

    float bass = bassLvl * bassW * (0.8 + 0.2 * sin(az * 2.0 + uTime * 1.1));
    float nz = snoise(n * 1.7 + vec3(0.0, uTime * 0.35, uTime * 0.12));
    float mid = midLvl * midW * (0.35 + 0.65 * nz);
    float ripple = sin(az * 22.0 + n.y * 28.0 - uTime * 9.0) * (0.5 + 0.5 * snoise(n * 5.0 + uTime * 1.4));
    treb = trebLvl * trebW * ripple;

    // Spectrum detail: equator = low freqs, poles = high; azimuth jitter avoids banding.
    float fx = a * 0.92 + 0.05 * sin(az * 3.0 + line * 6.2831 + uTime * 0.4);
    float specGain = a < 0.35 ? uBassGain : (a < 0.7 ? uMidGain : uTrebleGain);
    float spec = shapeLvl(spectrumAt(fx)) * specGain;

    // Whole sphere breathes with loudness so it stays round.
    global = 0.05 * shapeLvl(uEnergy) * (uBassGain + uMidGain) * 0.5;
    float wob = snoise(n * 1.2 + vec3(uTime * 0.12)) * (0.018 + 0.02 * uEnergy) * uWobbleGain;

    disp = (global + 0.13 * bass + 0.08 * mid + 0.03 * treb + 0.05 * spec + wob + 0.035 * uBeat * uBeatGain) * uActivity;
    global *= uActivity;
    treb *= uActivity;
  }
  vec3 p = n * uRadius * (1.0 + disp + 0.07 * uPulse);

  // Elastic stretch: a soft cone around each grabbed point (one per finger)
  // follows its pointer.
  float grabGlow = 0.0;
  for (int i = 0; i < ${GRAB_SLOTS}; i++) {
    float ang = acos(clamp(dot(n, uGrabDir[i]), -1.0, 1.0));
    float w = exp(-ang * ang / 0.3);
    p += uGrabPull[i] * w;
    grabGlow += length(uGrabPull[i]) * w;
  }

  glow = max(disp - global, 0.0) * 2.2 + abs(treb) * 0.8 + uBeat * uBeatGain * 0.18 * uActivity + grabGlow * 0.7 + uPulse * 0.6;
  return p;
}

void main() {
  vec3 n0 = normalize(iStart);
  vec3 n1 = normalize(iEnd);
  float g0;
  float g1;
  vec3 p0 = displace(n0, iLine, g0);
  vec3 p1 = displace(n1, iLine, g1);

  mat4 mvp = projectionMatrix * modelViewMatrix;
  vec4 c0 = mvp * vec4(p0, 1.0);
  vec4 c1 = mvp * vec4(p1, 1.0);

  // Extrude the segment sideways in screen pixels.
  vec2 halfRes = 0.5 * uResolution;
  vec2 s0 = (c0.xy / c0.w) * halfRes;
  vec2 s1 = (c1.xy / c1.w) * halfRes;
  vec2 d = s1 - s0;
  float len = length(d);
  vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  vec2 side = vec2(-dir.y, dir.x);
  float halfW = 0.5 * uLineWidth + 1.0; // +1px for antialiasing

  bool isEnd = position.x > 0.5;
  vec4 c = isEnd ? c1 : c0;
  c.xy += side * position.y * halfW / halfRes * c.w;
  gl_Position = c;

  vEdge = position.y * halfW;
  vHalf = 0.5 * uLineWidth;
  vec3 n = isEnd ? n1 : n0;
  vGlow = isEnd ? g1 : g0;
  vColor = paletteColor(n);
  vec3 viewN = normalize(normalMatrix * n);
  vFacing = clamp(viewN.z * 0.5 + 0.5, 0.0, 1.0);
}
`;

const LINE_FRAGMENT = /* glsl */ `
uniform float uOpacity;
uniform float uEnergy;
varying float vGlow;
varying vec3 vColor;
varying float vFacing;
varying float vEdge;
varying float vHalf;

void main() {
  // Pixel-accurate soft edge (also dims sub-pixel widths naturally).
  float aa = clamp(vHalf + 0.5 - abs(vEdge), 0.0, 1.0);
  if (aa <= 0.0) discard;
  vec3 col = vColor;
  float b = (0.4 + 0.12 * uEnergy + vGlow) * mix(0.25, 1.0, vFacing);
  b *= mix(1.0, 0.6, smoothstep(1.5, 6.0, vHalf * 2.0)); // thick lines don't need to be as bright
  gl_FragColor = vec4(col * b * aa * uOpacity, 1.0);
}
`;

export function createLineMaterial(shared: SharedUniforms): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      ...shared,
      uOpacity: { value: 1 },
      // Drag-to-stretch, per mesh (each style is tilted differently): where the
      // surface was grabbed (unit dir) and how far it is pulled, in mesh space.
      uGrabDir: { value: Array.from({ length: GRAB_SLOTS }, () => new Vector3(0, 0, 1)) },
      uGrabPull: { value: Array.from({ length: GRAB_SLOTS }, () => new Vector3()) },
    },
    vertexShader: LINE_VERTEX,
    fragmentShader: LINE_FRAGMENT,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: DoubleSide,
    blending: AdditiveBlending,
  });
}

const DUST_VERTEX = /* glsl */ `
${COMMON}
uniform float uPixelRatio;
attribute float aSeed;
varying float vTwinkle;
varying vec3 vColor;

void main() {
  float bassy = (uBands[0] * 0.6 + uBands[1] * 0.4) * uBassGain;
  vec3 p = position * uRadius * (1.0 + 0.12 * bassy + 0.06 * uBeat * uBeatGain + 0.07 * uPulse);
  // Slow drift.
  float ang = uTime * (0.05 + aSeed * 0.08);
  p.xz = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * p.xz;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float sparkle = spectrumAt(aSeed);
  vTwinkle = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 3.0) + aSeed * 40.0)) + sparkle;
  vColor = paletteColor(normalize(position + vec3(1e-4)));
  gl_PointSize = (1.2 + 2.2 * aSeed * aSeed + sparkle * 2.0) * uPixelRatio * (3.5 / -mv.z);
}
`;

const DUST_FRAGMENT = /* glsl */ `
uniform float uOpacity;
varying float vTwinkle;
varying vec3 vColor;

void main() {
  float d = length(gl_PointCoord - 0.5);
  float alpha = smoothstep(0.5, 0.0, d);
  vec3 col = vColor;
  gl_FragColor = vec4(col * alpha * vTwinkle * 0.35 * uOpacity, 1.0);
}
`;

export function createDustMaterial(shared: SharedUniforms): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...shared, uOpacity: { value: 1 }, uPixelRatio: { value: Math.min(window.devicePixelRatio, 2) } },
    vertexShader: DUST_VERTEX,
    fragmentShader: DUST_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
}
