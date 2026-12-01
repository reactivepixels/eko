/**
 * Cymatics visualizer — GPGPU Chladni nodal-line particles ported from
 * concepts/viz-cymatics.html.
 *
 * 512×512 = 262,144 particles simulated on the GPU each frame (ping-pong FBOs).
 * Particles descend the gradient of |s(x,y)| — the Chladni plate displacement —
 * settling onto nodal lines where s≈0, exactly where sand collects on a real
 * Chladni plate.  Mode integers (n,m) are driven by a locally-derived spectral
 * centroid (dominant-pitch proxy) computed from features.bands, so brighter/
 * higher passages produce more intricate figures.
 *
 * Feature mapping
 *   features.smEnergy    → uEnergy (overall vibration amplitude)
 *   features.smLow       → mode-m offset (bass shifts which figure variant is chosen)
 *   features.smHigh      → contributes to mode-m offset (treble adds complexity)
 *   features.reactLow    → scatter impulse threshold (kick → dissolve + reform)
 *   features.onset       → not used directly; scatter derived from reactLow
 *   features.t           → uTime (continuous clock for jitter noise)
 *   features.beatPhase   → not used (cymatics doesn't drive a galaxy orbit)
 *   features.bands       → spectral texture upload + local centroid derivation
 *   features.react       → spectral texture upload (g channel, used by jitter shader)
 *
 * Derived signals computed locally (NOT in audioFeatures.ts):
 *   centroid    — energy-weighted mean band index (0..1) from features.bands each
 *                 frame; smoothed with a 0.45 s time-constant.
 *   modeN/modeM — Chladni plate mode integers derived from centroid + energy;
 *                 crossfaded over D.modeSmooth seconds; held for D.modeHold seconds.
 *   scatterImpulse — triggered when features.reactLow > D.scatterThr and at least
 *                 0.18 s have elapsed since the last scatter event.
 *
 * LIVE path only — the offline whole-song pre-analysis is not ported.
 */

import type { AudioFeatures } from "../../audio/audioFeatures";
import type { Visualizer, VisualizerDef } from "./types";

// ── Tuned defaults (baked from the concept's DEFAULTS) ──────────────────────
const D = {
  // Settling / vibration
  settle: 3.36,
  vibration: 0.0,
  jitterFloor: 0.03,
  damping: 4.2,
  // Mode selection from music
  modeLo: 1,
  modeHi: 14,
  modeSmooth: 0.55,
  modeHold: 1.6,
  asym: 1.0,
  // Beat / onset
  scatter: 0.06,
  scatterThr: 0.55,
  // Look
  pointScale: 1.05,
  glow: 0.72,
  density: 1.0,
  zoom: 1.0,
  // Colour
  saturation: 1.0,
  brightness: 1.0,
  hueOffset: 0.0,
  hueRange: 1.0,
  speedTint: 0.55,
  // Background
  vignette: 1.0,
};

const NB = 32;
const TEX = 512; // 512×512 = 262,144 particles
const COUNT = TEX * TEX;

// ── GLSL sources ─────────────────────────────────────────────────────────────

const SIM_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a;
void main(){ gl_Position=vec4(a,0.0,1.0); }`;

const SIM_HEAD = `#version 300 es
precision highp float;
uniform sampler2D uPos, uVel, uSpectrum;
uniform vec2 uTexSize;
uniform float uTime,uDt;
uniform float uEnergy,uLow,uMid,uHigh;
uniform float uSettle,uVibration,uJitterFloor,uDamping;
// Chladni plate modes: we crossfade from (uNPrev,uMPrev) to (uN,uM) by uBlend (0..1).
uniform float uN,uM,uNPrev,uMPrev,uBlend,uAsym;
// onset SCATTER: re-energise impulse + seed (selects which particles get kicked).
uniform float uScatter,uScatterSeed,uScatterAmt;
// uExtent = half-range of the visible plate each axis must cover (for full-bleed fill).
uniform vec2 uExtent;
out vec4 outColor;

float band(float x){ return texture(uSpectrum, vec2(clamp(x,0.0,1.0),0.5)).r; }
float bandReact(float x){ return texture(uSpectrum, vec2(clamp(x,0.0,1.0),0.5)).g; }
float hash21(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }
vec2 hash22(vec2 p){ vec3 p3=fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973)); p3+=dot(p3,p3.yzx+33.33); return fract((p3.xx+p3.yz)*p3.zy)*2.0-1.0; }

// --- Chladni plate displacement ---
// s(x,y) = cos(nπx)cos(mπy) ± cos(mπx)cos(nπy), with (x,y) in [-1,1].
// NODAL LINES are where s==0; particles collect there (the sand pattern).
#define PI 3.14159265359
float chladni(vec2 p, float n, float m, float asym){
  float a = cos(n*PI*p.x)*cos(m*PI*p.y);
  float b = cos(m*PI*p.x)*cos(n*PI*p.y);
  return a + asym*b;
}
// crossfaded field between the previous and current mode pair -> graceful snap-and-reform.
float plate(vec2 p){
  float s0 = chladni(p, uNPrev, uMPrev, uAsym);
  float s1 = chladni(p, uN,     uM,     uAsym);
  return mix(s0, s1, uBlend);
}
// analytic-ish gradient of |s| via central differences (cheap, robust across the crossfade).
vec2 gradAbsS(vec2 p){
  float e=0.006;
  float sx0=abs(plate(p-vec2(e,0.0))), sx1=abs(plate(p+vec2(e,0.0)));
  float sy0=abs(plate(p-vec2(0.0,e))), sy1=abs(plate(p+vec2(0.0,e)));
  return vec2(sx1-sx0, sy1-sy0)/(2.0*e);
}
`;

const VEL_FS =
  SIM_HEAD +
  `
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec2 pos=P.xy; vec2 vel=V.xy; float seed=V.w;

  // --- DESCEND |s| toward the nearest nodal line ---
  vec2 g = gradAbsS(pos);
  float sval = plate(pos);
  float gl2 = length(g)+1e-4;
  vec2 dir = -g/gl2;
  float closeness = smoothstep(0.0, 0.35, abs(sval));   // 0 ON the line, 1 far from it
  vel += dir * uSettle * (0.15 + 0.85*closeness) * uDt;

  // --- AUDIO-DRIVEN JITTER (the vibration of the plate) ---
  float exc = bandReact(clamp(abs(sval),0.0,1.0));
  float jitAmp = uJitterFloor + (uEnergy*0.7 + exc*1.3)*uVibration;
  jitAmp *= (0.25 + 0.75*closeness);
  vec2 r = hash22(pos*53.0 + seed*97.0 + uTime*vec2(11.0,13.0));
  vel += r * jitAmp * uDt * 9.0;

  // --- SCATTER on a big beat: re-energise so the figure dissolves & reforms ---
  float roll = hash21(gl_FragCoord.xy*0.071 + vec2(uScatterSeed, uScatterSeed*1.7));
  if(uScatter > 0.0001 && roll < uScatter*0.9){
    vec2 kr = hash22(pos*31.0 + uScatterSeed*3.0);
    vel += kr * (3.5 + uScatter*4.0) * uScatterAmt;
  }

  // damping -> particles lose energy and snap onto the lines & hold.
  vel *= (1.0 - uDt*uDamping);
  float vmax = 6.0;
  float vlen=length(vel); if(vlen>vmax) vel*=vmax/vlen;

  outColor=vec4(vel, 0.0, seed);
}`;

const POS_FS =
  SIM_HEAD +
  `
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec2 pos=P.xy; float life=P.w; float seed=V.w;

  pos += V.xy * uDt;

  // clamp to the VISIBLE plate extent so particles fill edge-to-edge.
  pos = clamp(pos, -uExtent, uExtent);

  // slow life cycling -> occasional respawn keeps the cloud breathing.
  life -= uDt*(0.018 + 0.02*hash21(gl_FragCoord.xy*0.013));
  if(life <= 0.0){
    vec2 h=gl_FragCoord.xy*0.0179 + uTime*0.137 + seed*7.0;
    pos = hash22(h) * uExtent;
    life = 0.7 + 0.45*hash21(h+2.2);
  }
  outColor=vec4(pos, 0.0, life);
}`;

const RENDER_VS = `#version 300 es
precision highp float;
uniform sampler2D uPos, uVel, uSpectrum;
uniform vec2 uTexSize, uRes;
uniform float uTime,uDpr,uEnergy,uPalette,uTheme;
uniform float uPointScale,uSat,uBright,uHueOff,uHueRange,uSpeedTint,uZoom,uGlow;
uniform float uN,uM,uNPrev,uMPrev,uBlend,uAsym;
uniform vec3 uAccent;
out vec3 vCol;
out float vGlow;
flat out int vDark;

vec3 hsv2rgb(vec3 c){ vec4 K=vec4(1.,2./3.,1./3.,3.); vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www); return c.z*mix(K.xxx,clamp(p-K.xxx,0.,1.),c.y); }
float hash21(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }
#define PI 3.14159265359
float chladni(vec2 p, float n, float m, float asym){
  return cos(n*PI*p.x)*cos(m*PI*p.y) + asym*cos(m*PI*p.x)*cos(n*PI*p.y);
}
float plate(vec2 p){ return mix(chladni(p,uNPrev,uMPrev,uAsym), chladni(p,uN,uM,uAsym), uBlend); }

void main(){
  int id=gl_VertexID;
  int tw=int(uTexSize.x);
  ivec2 c=ivec2(id % tw, id / tw);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec2 pos=P.xy; float life=P.w; float seed=V.w;
  float speed=length(V.xy);

  // plate [-1,1] -> clip, COVER the full viewport (no letterbox).
  float mn = min(uRes.x, uRes.y);
  vec2 clip = pos * uZoom * vec2(mn/uRes.x, mn/uRes.y);
  gl_Position=vec4(clip, 0.0, 1.0);

  vec2 uvp=vec2(c)/uTexSize;
  float sparkle=hash21(uvp+seed*3.1);
  float settled = 1.0 - clamp(speed*1.4, 0.0, 1.0);
  float sval = plate(pos);
  float onLine = 1.0 - smoothstep(0.0, 0.30, abs(sval));

  float baseSize = (1.4 + uEnergy*0.5 + settled*0.9) * uDpr * uPointScale;
  gl_PointSize = clamp(baseSize, 1.0, 22.0*uDpr);

  float rad = length(pos);
  float angC = 0.5 + 0.5*(pos.x*pos.y);
  if(uPalette>0.5){
    float hue = fract(0.58 + uHueOff + (rad*0.34)*uHueRange + angC*0.10 + sval*0.07 + seed*0.015);
    float sat = clamp((0.82 + onLine*0.10) * uSat, 0.0, 1.0);
    float val = 0.42 + settled*0.5 + onLine*0.25;
    vec3 col = hsv2rgb(vec3(hue,sat,val));
    col = mix(col, uAccent*1.35, (1.0-settled)*uSpeedTint*0.55);
    col = mix(col, vec3(1.0,0.97,0.92), settled*onLine*0.25);
    vCol=col;
  } else {
    float l = 0.28 + settled*0.7 + onLine*0.25;
    vec3 col = vec3(l)*vec3(0.95,0.96,1.0);
    col = mix(col, uAccent*1.2, (1.0-settled)*uSpeedTint*0.4);
    vCol=col;
  }

  float bright = (0.20 + settled*0.65 + onLine*0.30);
  bright *= (0.7 + 0.6*sparkle);
  bright *= smoothstep(0.0,0.15,life);
  bright *= uBright;

  if(uTheme<0.5){
    // light theme: ink grains on white. settled on a line = darkest (crisp sand line).
    vec3 ink = mix(vec3(0.30,0.32,0.38), vec3(0.06,0.065,0.085), settled*onLine);
    ink = mix(ink, uAccent*0.5, (1.0-settled)*uSpeedTint*0.25);
    vCol = ink;
    bright = clamp((0.30 + settled*0.55 + onLine*0.25)*uBright, 0.0, 0.92);
    bright *= smoothstep(0.0,0.15,life);
  }
  vDark = (uTheme<0.5)?1:0;
  vGlow = bright;
}`;

const RENDER_FS = `#version 300 es
precision highp float;
in vec3 vCol; in float vGlow;
flat in int vDark;
uniform float uGlow;
out vec4 fragColor;
void main(){
  vec2 d=gl_PointCoord-0.5;
  float r=length(d);
  if(r>0.5){ discard; }
  float steep = 14.0 / max(uGlow,0.2);
  float a = exp(-r*r*steep);
  a += exp(-r*r*70.0)*0.7;
  a = clamp(a, 0.0, 1.0);
  if(vDark==1){
    vec3 col=vCol*vGlow*a;
    fragColor=vec4(col, a*vGlow);
  } else {
    fragColor=vec4(vCol, clamp(a*vGlow*2.0, 0.0, 0.94));
  }
}`;

const BG_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a; out vec2 vUv;
void main(){ vUv=a*0.5+0.5; gl_Position=vec4(a,0.0,1.0); }`;

const BG_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform vec2 uRes; uniform vec3 uBg,uAccent; uniform float uEnergy,uTheme,uPalette,uVignette;
void main(){
  vec2 p=(gl_FragCoord.xy-0.5*uRes)/min(uRes.x,uRes.y);
  float r=length(p);
  vec3 bg=uBg;
  if(uTheme>0.5){
    // dark: a faint cool central glow + vignette so the plate feels backlit.
    vec3 glowCol = uPalette>0.5 ? mix(vec3(0.06,0.08,0.16),uAccent,0.35) : uAccent*0.5;
    bg += glowCol*exp(-r*r*2.2)*(0.06+uEnergy*0.10);
    bg *= mix(1.0, smoothstep(1.4,0.15,r), clamp(uVignette,0.0,2.0));
  }
  fragColor=vec4(bg,1.0);
}`;

// ── Helpers ──────────────────────────────────────────────────────────────────

function hash(x: number): number {
  const s = Math.sin(x) * 43758.5453;
  return s - Math.floor(s);
}

function sh(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error("Shader compile error:\n" + gl.getShaderInfoLog(s));
    return null;
  }
  return s;
}

function buildProg(gl: WebGL2RenderingContext, vsrc: string, fsrc: string): WebGLProgram | null {
  const v = sh(gl, gl.VERTEX_SHADER, vsrc);
  const f = sh(gl, gl.FRAGMENT_SHADER, fsrc);
  if (!v || !f) return null;
  const p = gl.createProgram()!;
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    console.error("Program link error:\n" + gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

/** Cached uniform location getter. */
function makeU(gl: WebGL2RenderingContext, p: WebGLProgram) {
  const cache: Record<string, WebGLUniformLocation | null> = {};
  return (name: string): WebGLUniformLocation | null => {
    if (!(name in cache)) cache[name] = gl.getUniformLocation(p, name);
    return cache[name];
  };
}

// ── Cymatics Visualizer ───────────────────────────────────────────────────────

class CymaticsVisualizer implements Visualizer {
  private readonly gl: WebGL2RenderingContext;
  private readonly _theme: () => "dark" | "light";
  private readonly _accent: () => [number, number, number];

  // GL objects
  private readonly _quad: WebGLVertexArrayObject;
  private readonly _emptyVAO: WebGLVertexArrayObject;
  private readonly _specTex: WebGLTexture;
  private readonly _specPix = new Uint8Array(NB * 4);

  // Float texture support
  private readonly _floatOk: boolean;

  private _posA: WebGLTexture;
  private _posB: WebGLTexture;
  private _velA: WebGLTexture;
  private _velB: WebGLTexture;
  private readonly _fboS: WebGLFramebuffer;

  private readonly _progBg: WebGLProgram;
  private readonly _progRender: WebGLProgram;
  private readonly _progPos: WebGLProgram;
  private readonly _progVel: WebGLProgram;
  private readonly _uBg: (n: string) => WebGLUniformLocation | null;
  private readonly _uR: (n: string) => WebGLUniformLocation | null;
  private readonly _uP: (n: string) => WebGLUniformLocation | null;
  private readonly _uV: (n: string) => WebGLUniformLocation | null;

  // Sizing
  private _w = 1;
  private _h = 1;
  private _dpr = 1;

  // ── Locally-derived Chladni mode state ──────────────────────────────────
  // Spectral centroid smoothed over ~0.45 s (dominant-pitch proxy).
  private _smCentroid = 0.5;
  // Current and previous mode integers + crossfade blend.
  private _modeN = 4;
  private _modeM = 3;
  private _modeNPrev = 4;
  private _modeMPrev = 3;
  private _modeBlend = 1.0;
  private _lastModeChange = -99.0;
  // Scatter (beat-driven dissolve + reform) state.
  private _scatterImpulse = 0.0;
  private _scatterSeed = 0;
  private _lastScatter = -1.0;

  constructor(
    gl: WebGL2RenderingContext,
    opts: {
      theme: () => "dark" | "light";
      accent: () => [number, number, number];
    },
  ) {
    this.gl = gl;
    this._theme = opts.theme;
    this._accent = opts.accent;

    // Float texture support
    const extCBF = gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("OES_texture_float_linear");
    this._floatOk = Boolean(extCBF);

    // Quad VAO for fullscreen triangle passes
    this._quad = gl.createVertexArray()!;
    gl.bindVertexArray(this._quad);
    const qb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // Empty VAO for the particle draw (gl_VertexID only)
    this._emptyVAO = gl.createVertexArray()!;

    // Spectrum texture 32×1
    this._specTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, NB, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this._specPix);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Seed particle state
    const { posA, posB, velA, velB } = this._seedState();
    this._posA = posA;
    this._posB = posB;
    this._velA = velA;
    this._velB = velB;

    this._fboS = gl.createFramebuffer()!;

    // Build shader programs
    this._progBg = buildProg(gl, BG_VS, BG_FS)!;
    this._progRender = buildProg(gl, RENDER_VS, RENDER_FS)!;
    this._progVel = buildProg(gl, SIM_VS, VEL_FS)!;
    this._progPos = buildProg(gl, SIM_VS, POS_FS)!;

    this._uBg = makeU(gl, this._progBg);
    this._uR = makeU(gl, this._progRender);
    this._uV = makeU(gl, this._progVel);
    this._uP = makeU(gl, this._progPos);
  }

  resize(w: number, h: number, dpr: number): void {
    this._w = w;
    this._h = h;
    this._dpr = dpr;
  }

  frame(f: AudioFeatures, dtMs: number): void {
    const dt = Math.min(dtMs / 1000, 0.05);
    const gl = this.gl;

    this._updateModeState(f, dt);
    this._uploadSpec(f);
    this._simStep(f, dt);
    this._drawScreen(f, dt);

    const e = gl.getError();
    if (e !== gl.NO_ERROR) {
      console.warn("Cymatics GL error:", e);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this._specTex);
    gl.deleteTexture(this._posA);
    gl.deleteTexture(this._posB);
    gl.deleteTexture(this._velA);
    gl.deleteTexture(this._velB);
    gl.deleteFramebuffer(this._fboS);
    gl.deleteProgram(this._progBg);
    gl.deleteProgram(this._progRender);
    gl.deleteProgram(this._progVel);
    gl.deleteProgram(this._progPos);
    gl.deleteVertexArray(this._quad);
    gl.deleteVertexArray(this._emptyVAO);
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private _makeStateTex(data: Float32Array): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (this._floatOk) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, TEX, TEX, 0, gl.RGBA, gl.FLOAT, data);
    } else {
      // fallback: encode as RGBA8 (reduced precision but still functional)
      const u8 = new Uint8Array(data.length);
      for (let i = 0; i < data.length; i++)
        u8[i] = Math.max(0, Math.min(255, (data[i] * 0.5 + 0.5) * 255));
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, TEX, TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, u8);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private _seedState() {
    const pos = new Float32Array(COUNT * 4);
    const vel = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      // uniform scatter across plate [-1.9, 1.9] so the field is full-bleed from frame 1
      const px = (hash(i * 0.131 + 1.0) * 2.0 - 1.0) * 1.9;
      const py = (hash(i * 7.13 + 2.0) * 2.0 - 1.0) * 1.9;
      pos[i * 4 + 0] = px;
      pos[i * 4 + 1] = py;
      pos[i * 4 + 2] = 0;
      pos[i * 4 + 3] = hash(i * 1.7 + 9.0); // life phase 0..1
      vel[i * 4 + 0] = 0;
      vel[i * 4 + 1] = 0;
      vel[i * 4 + 2] = 0;
      vel[i * 4 + 3] = hash(i * 0.911 + 13.0); // per-particle seed
    }
    return {
      posA: this._makeStateTex(pos),
      posB: this._makeStateTex(pos),
      velA: this._makeStateTex(vel),
      velB: this._makeStateTex(vel),
    };
  }

  /**
   * Derive spectral centroid from features.bands, update mode integers and
   * scatter impulse.  This is local state that would normally be computed in
   * updateFeatures() of the concept — here it lives in the visualizer since
   * AudioFeatures does not expose centroid or Chladni mode fields.
   */
  private _updateModeState(f: AudioFeatures, dt: number): void {
    // ── spectral centroid (0..1): energy-weighted mean band index ──────────
    let wSum = 0;
    let wCent = 0;
    for (let b = 0; b < NB; b++) {
      wSum += f.bands[b];
      wCent += f.bands[b] * (b / (NB - 1));
    }
    const rawCentroid = wSum > 1e-4 ? wCent / wSum : this._smCentroid;
    // smooth with ~0.45 s time-constant (concept value) so mode is stable
    this._smCentroid += (rawCentroid - this._smCentroid) * (1 - Math.exp(-dt / 0.45));

    // ── mode integers from centroid + energy ──────────────────────────────
    // The centroid of real music typically sits in ~0.12..0.55; remap that
    // working band onto full 0..1 complexity range.
    const cNorm = Math.min(1, Math.max(0, (this._smCentroid - 0.12) / 0.4));
    const complexity = Math.min(1, Math.max(0, cNorm * 0.85 + f.smEnergy * 0.25));
    const span = Math.max(0, D.modeHi - D.modeLo);
    const nTarget = Math.round(D.modeLo + complexity * span);
    // m derived from n with an offset driven by bass/high balance
    const mOff = Math.round(1 + f.smLow * 2.2 + f.smHigh * 1.5);
    let mTarget = nTarget - mOff;
    if (mTarget < 1) mTarget = 1 + (nTarget % 2);

    // hold figure for at least modeHold seconds before reforming
    const elapsed = f.t - this._lastModeChange;
    if (
      (nTarget !== this._modeN || mTarget !== this._modeM) &&
      elapsed > D.modeHold &&
      this._modeBlend > 0.6
    ) {
      this._modeNPrev = this._modeN;
      this._modeMPrev = this._modeM;
      this._modeN = nTarget;
      this._modeM = mTarget;
      this._modeBlend = 0.0;
      this._lastModeChange = f.t;
    }
    // ease crossfade toward new pattern
    this._modeBlend += (1.0 - this._modeBlend) * (1 - Math.exp(-dt / Math.max(0.05, D.modeSmooth)));

    // ── scatter trigger from reactLow (mirrors concept's scatterImpulse) ──
    this._scatterImpulse = 0;
    if (f.reactLow > D.scatterThr && f.t - this._lastScatter > 0.18) {
      this._scatterImpulse = Math.min(
        1,
        (f.reactLow - D.scatterThr) / Math.max(0.05, 1.0 - D.scatterThr),
      );
      this._scatterSeed = (this._scatterSeed + 1) % 9973;
      this._lastScatter = f.t;
    }
  }

  private _uploadSpec(f: AudioFeatures): void {
    const gl = this.gl;
    const px = this._specPix;
    for (let b = 0; b < NB; b++) {
      const v = Math.max(0, Math.min(255, f.bands[b] * 255)) | 0;
      const rx = Math.max(0, Math.min(255, f.react[b] * 255)) | 0;
      px[b * 4 + 0] = v;
      px[b * 4 + 1] = rx;
      px[b * 4 + 2] = v;
      px[b * 4 + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, NB, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  }

  /** half-range of the visible plate so particles fill the whole viewport edge-to-edge. */
  private _plateExtent(): [number, number] {
    const W = this._w * this._dpr;
    const H = this._h * this._dpr;
    const mn = Math.min(W, H);
    return [(W / mn / D.zoom) * 1.04, (H / mn / D.zoom) * 1.04];
  }

  private _setModeUniforms(u: (n: string) => WebGLUniformLocation | null): void {
    const gl = this.gl;
    gl.uniform1f(u("uN"), this._modeN);
    gl.uniform1f(u("uM"), this._modeM);
    gl.uniform1f(u("uNPrev"), this._modeNPrev);
    gl.uniform1f(u("uMPrev"), this._modeMPrev);
    gl.uniform1f(u("uBlend"), this._modeBlend);
    gl.uniform1f(u("uAsym"), D.asym);
  }

  private _simStep(f: AudioFeatures, dt: number): void {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this._quad);
    gl.viewport(0, 0, TEX, TEX);

    const [extX, extY] = this._plateExtent();

    // --- velocity pass: read posA, velA -> write velB ---
    gl.useProgram(this._progVel);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fboS);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._velB, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._posA);
    gl.uniform1i(this._uV("uPos"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._velA);
    gl.uniform1i(this._uV("uVel"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.uniform1i(this._uV("uSpectrum"), 2);
    gl.uniform2f(this._uV("uTexSize"), TEX, TEX);
    gl.uniform1f(this._uV("uTime"), f.t);
    gl.uniform1f(this._uV("uDt"), dt);
    gl.uniform1f(this._uV("uEnergy"), f.smEnergy);
    gl.uniform1f(this._uV("uLow"), f.smLow);
    gl.uniform1f(this._uV("uMid"), f.smMid);
    gl.uniform1f(this._uV("uHigh"), f.smHigh);
    gl.uniform1f(this._uV("uSettle"), D.settle);
    gl.uniform1f(this._uV("uVibration"), D.vibration);
    gl.uniform1f(this._uV("uJitterFloor"), D.jitterFloor);
    gl.uniform1f(this._uV("uDamping"), D.damping);
    this._setModeUniforms(this._uV);
    gl.uniform1f(this._uV("uScatter"), this._scatterImpulse);
    gl.uniform1f(this._uV("uScatterSeed"), this._scatterSeed);
    gl.uniform1f(this._uV("uScatterAmt"), D.scatter);
    gl.uniform2f(this._uV("uExtent"), extX, extY);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // --- position pass: read posA, velB -> write posB ---
    gl.useProgram(this._progPos);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._posB, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._posA);
    gl.uniform1i(this._uP("uPos"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._velB);
    gl.uniform1i(this._uP("uVel"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.uniform1i(this._uP("uSpectrum"), 2);
    gl.uniform2f(this._uP("uTexSize"), TEX, TEX);
    gl.uniform1f(this._uP("uTime"), f.t);
    gl.uniform1f(this._uP("uDt"), dt);
    this._setModeUniforms(this._uP);
    gl.uniform2f(this._uP("uExtent"), extX, extY);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // swap ping-pong
    let tmp = this._posA;
    this._posA = this._posB;
    this._posB = tmp;
    tmp = this._velA;
    this._velA = this._velB;
    this._velB = tmp;
  }

  private _drawScreen(f: AudioFeatures, dt: number): void {
    const gl = this.gl;
    const theme = this._theme();
    const accent = this._accent();
    const isDark = theme === "dark";

    // dark: near-black | light: near-white (concept's themeColors())
    const bgR = isDark ? 6 / 255 : 245 / 255;
    const bgG = isDark ? 7 / 255 : 246 / 255;
    const bgB = isDark ? 10 / 255 : 248 / 255;
    const palette = isDark ? 1.0 : 0.0; // 1 = spectral (dark), 0 = ink (light)

    const W = this._w * this._dpr;
    const H = this._h * this._dpr;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);

    // --- background ---
    gl.disable(gl.BLEND);
    gl.useProgram(this._progBg);
    gl.bindVertexArray(this._quad);
    gl.uniform2f(this._uBg("uRes"), W, H);
    gl.uniform3f(this._uBg("uBg"), bgR, bgG, bgB);
    gl.uniform3f(this._uBg("uAccent"), accent[0], accent[1], accent[2]);
    gl.uniform1f(this._uBg("uEnergy"), f.smEnergy);
    gl.uniform1f(this._uBg("uTheme"), isDark ? 1.0 : 0.0);
    gl.uniform1f(this._uBg("uPalette"), palette);
    gl.uniform1f(this._uBg("uVignette"), D.vignette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // --- particles ---
    gl.enable(gl.BLEND);
    if (isDark) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // additive → glowing grains on dark
    } else {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); // ink dust on light
    }
    gl.useProgram(this._progRender);
    gl.bindVertexArray(this._emptyVAO);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._posA);
    gl.uniform1i(this._uR("uPos"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._velA);
    gl.uniform1i(this._uR("uVel"), 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.uniform1i(this._uR("uSpectrum"), 2);
    gl.uniform2f(this._uR("uTexSize"), TEX, TEX);
    gl.uniform2f(this._uR("uRes"), W, H);
    gl.uniform1f(this._uR("uTime"), f.t);
    gl.uniform1f(this._uR("uDpr"), this._dpr);
    gl.uniform1f(this._uR("uEnergy"), f.smEnergy);
    gl.uniform1f(this._uR("uPalette"), palette);
    gl.uniform1f(this._uR("uTheme"), isDark ? 1.0 : 0.0);
    gl.uniform1f(this._uR("uPointScale"), D.pointScale);
    gl.uniform1f(this._uR("uGlow"), D.glow);
    gl.uniform1f(this._uR("uSat"), D.saturation);
    gl.uniform1f(this._uR("uBright"), D.brightness * D.density);
    gl.uniform1f(this._uR("uHueOff"), D.hueOffset);
    gl.uniform1f(this._uR("uHueRange"), D.hueRange);
    gl.uniform1f(this._uR("uSpeedTint"), D.speedTint);
    gl.uniform1f(this._uR("uZoom"), D.zoom);
    this._setModeUniforms(this._uR);
    gl.uniform3f(this._uR("uAccent"), accent[0], accent[1], accent[2]);
    gl.drawArrays(gl.POINTS, 0, COUNT);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    void dt; // suppress unused-var
  }
}

// ── VisualizerDef export ─────────────────────────────────────────────────────

export const cymatics: VisualizerDef = {
  id: "cymatics",
  label: "Cymatics",
  create(gl, opts) {
    return new CymaticsVisualizer(gl, opts);
  },
};
