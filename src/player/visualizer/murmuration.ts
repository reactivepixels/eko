/**
 * Murmuration visualizer — GPGPU coarse-field boids ported from concepts/viz-murmuration.html.
 *
 * 512×512 = 262,144 agents simulated on the GPU each frame via three ping-pong passes:
 *   1. FIELD SPLAT: agents splat into a 128×128 grid (density + avg velocity) using GL_POINTS.
 *   2. VELOCITY UPDATE: reads grid for alignment/cohesion/separation + curl wander + beat ripple.
 *   3. POSITION UPDATE: Euler step + toroidal wrap.
 * Rendered as additive GL_POINTS with per-particle depth-of-field bokeh and a trail feedback buffer.
 * Full-bleed COVER orthographic projection (no radial vanishing point).
 * Driven by AudioFeatureTracker features; no tweak panel (DEFAULTS hardcoded).
 *
 * Feature mapping:
 *   f.smEnergy → flock speed ceiling (energySpeed param)
 *   f.smLow / f.reactLow → cohesion up (bass condenses the swarm)
 *   f.smHigh → separation up (treble scatters edges)
 *   f.reactLow / f.onset → beat ripple shockwave (locally derived ripple state)
 *   f.pump → pump-beat into cohesion + size pulse
 *   f.t → time uniform for curl-noise wander + colour drift
 *
 * LIVE path only — offline whole-song pre-analysis is not ported.
 */

import type { AudioFeatures } from "../../audio/audioFeatures";
import type { Visualizer, VisualizerDef } from "./types";

// ── Tuned defaults (from the concept's baked DEFAULTS) ─────────────────────
const D = {
  cohesion: 0,
  separation: 1.84,
  alignment: 3.0,
  flockRadius: 2.55,
  wander: 2.0,
  speed: 2.5,
  maxSpeed: 1.85,
  damping: 1.23,
  swirl: 2.0,
  // music mapping
  energySpeed: 0.92,
  bassCohere: 1.31,
  trebleSep: 1.43,
  rippleAmt: 1.39,
  rippleSpeed: 2.18,
  // render
  pointScale: 1.25,
  glow: 1.53,
  glowSoft: 0.97,
  trail: 0.22,
  dofStrength: 6.15,
  dofFocal: 0.0,
  dofMaxCoc: 5.7,
  parallax: 0.6,
  saturation: 1.05,
  brightness: 1.34,
  hueOffset: 0.0,
  hueRange: 1.0,
  vignette: 1.15,
};

const NB = 32;
const TEX = 512; // 512×512 = 262,144 agents
const COUNT = TEX * TEX;
const GRID = 128; // 128×128 coarse flocking field
const WORLD = 1.9; // toroidal sky half-extent

// ── GLSL sources ────────────────────────────────────────────────────────────

const SIM_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a;
void main(){ gl_Position=vec4(a,0.0,1.0); }`;

const FIELD_VS = `#version 300 es
precision highp float;
uniform sampler2D uPos, uVel;
uniform vec2 uTexSize; uniform float uWorld;
out vec3 vData;
void main(){
  int id=gl_VertexID;
  int tw=int(uTexSize.x);
  ivec2 c=ivec2(id % tw, id / tw);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec2 uv = clamp(P.xy/(2.0*uWorld)+0.5, 0.0, 1.0);
  gl_Position = vec4(uv*2.0-1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  vData = vec3(V.x, V.y, length(V.xyz));
}`;

const FIELD_FS = `#version 300 es
precision highp float;
in vec3 vData; out vec4 outColor;
void main(){ outColor = vec4(vData.x, vData.y, 1.0, vData.z); }`;

const SIM_HEAD = `#version 300 es
precision highp float;
uniform sampler2D uPos, uVel, uSpectrum, uField;
uniform vec2 uTexSize;
uniform float uTime,uDt;
uniform float uEnergy,uLow,uMid,uHigh;
uniform float uWorld, uGrid;
uniform float uCohesion,uSeparation,uAlignment,uFlockRadius,uWander,uSpeed,uMaxSpeed,uDamping,uSwirl;
uniform float uEnergySpeed,uBassCohere,uTrebleSep,uRippleAmt,uRippleSpeed;
uniform float uRippleAge; uniform vec2 uRippleOrigin;
uniform float uPump;
out vec4 outColor;

float hash21(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }
mat2 rot(float a){ float c=cos(a),s=sin(a); return mat2(c,-s,s,c); }

float hash31(vec3 p){ p=fract(p*0.3183099+0.1); p*=17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float vnoise3(vec3 x){
  vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  float n000=hash31(i+vec3(0,0,0)), n100=hash31(i+vec3(1,0,0));
  float n010=hash31(i+vec3(0,1,0)), n110=hash31(i+vec3(1,1,0));
  float n001=hash31(i+vec3(0,0,1)), n101=hash31(i+vec3(1,0,1));
  float n011=hash31(i+vec3(0,1,1)), n111=hash31(i+vec3(1,1,1));
  return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),
             mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);
}
float fbm3(vec3 p){ float s=0.0,a=0.5; for(int i=0;i<3;i++){ s+=a*vnoise3(p); p=p*2.02+vec3(1.7,9.2,3.3); a*=0.5; } return s; }
vec3 potential(vec3 p){
  float tt=uTime*0.10;
  vec3 q=p*1.0;
  float a=fbm3(q + vec3(0.0,0.0,tt));
  float b=fbm3(q*1.13 + vec3(31.4,12.0,-tt*0.8));
  float c=fbm3(q*0.81 + vec3(-7.0,5.0,tt*0.6));
  return vec3(a,b,c);
}
vec3 curlNoise(vec3 p){
  const float e=0.16;
  vec3 dx=vec3(e,0,0), dy=vec3(0,e,0), dz=vec3(0,0,e);
  vec3 p_x0=potential(p-dx), p_x1=potential(p+dx);
  vec3 p_y0=potential(p-dy), p_y1=potential(p+dy);
  vec3 p_z0=potential(p-dz), p_z1=potential(p+dz);
  float x=(p_y1.z-p_y0.z)-(p_z1.y-p_z0.y);
  float y=(p_z1.x-p_z0.x)-(p_x1.z-p_x0.z);
  float z=(p_x1.y-p_x0.y)-(p_y1.x-p_y0.x);
  return vec3(x,y,z)/(2.0*e);
}

vec2 worldToField(vec2 w){ return w/(2.0*uWorld)+0.5; }
vec4 fieldAt(vec2 w, vec2 cellOff){
  vec2 uv = worldToField(w) + cellOff/uGrid;
  return texture(uField, uv);
}
`;

const VEL_FS =
  SIM_HEAD +
  `
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec3 pos=P.xyz; vec3 vel=V.xyz; float seed=V.w;

  float cohesion   = uCohesion   * (1.0 + uBassCohere * (uLow*1.1 + uPump*0.6));
  float separation = uSeparation * (1.0 + uTrebleSep  *  uHigh*1.3);
  float alignment  = uAlignment;
  float speedMul   = uSpeed * (0.8 + uEnergySpeed * uEnergy);

  float rad = max(0.5, uFlockRadius);
  vec4 here  = fieldAt(pos.xy, vec2(0.0));
  vec4 right = fieldAt(pos.xy, vec2( rad, 0.0));
  vec4 left  = fieldAt(pos.xy, vec2(-rad, 0.0));
  vec4 up    = fieldAt(pos.xy, vec2(0.0,  rad));
  vec4 down  = fieldAt(pos.xy, vec2(0.0, -rad));
  float dg=rad*0.707;
  vec4 ne = fieldAt(pos.xy, vec2( dg, dg));
  vec4 nw = fieldAt(pos.xy, vec2(-dg, dg));
  vec4 se = fieldAt(pos.xy, vec2( dg,-dg));
  vec4 sw = fieldAt(pos.xy, vec2(-dg,-dg));
  vec4 nbr = (right+left+up+down+ne+nw+se+sw)*0.125;

  float densHere = here.z;
  float densNbr  = nbr.z;
  vec2  avgVel   = densNbr>0.5 ? nbr.xy/densNbr : vec2(0.0);

  if(length(avgVel)>1e-4){
    vec2 desired = normalize(avgVel) * uMaxSpeed;
    vel.xy += (desired - vel.xy) * alignment * 0.9 * uDt;
  }

  vec2 grad = vec2((right.z-left.z) + 0.707*((ne.z+se.z)-(nw.z+sw.z)),
                   (up.z-down.z)    + 0.707*((ne.z+nw.z)-(se.z+sw.z)));
  float gmag = length(grad);
  vec2 gdir = gmag>1e-4 ? grad/gmag : vec2(0.0);

  vec3 drift = vec3(sin(uTime*0.06)*1.1, cos(uTime*0.045)*1.1, uTime*0.045);
  vec3 flowA = curlNoise(pos*0.55 + drift);
  vec3 flowB = curlNoise(pos*1.25 + vec3(13.0,5.0,0.0) - drift*0.5);
  vec3 flow = flowA + 0.4*flowB;
  vel += flow * uWander * (0.8 + uEnergy*0.5) * uDt;

  float e2=0.22; vec3 tp=vec3(pos.xy*0.7, uTime*0.04);
  float gx = fbm3(tp+vec3(e2,0,0)) - fbm3(tp-vec3(e2,0,0));
  float gy = fbm3(tp+vec3(0,e2,0)) - fbm3(tp-vec3(0,e2,0));
  vel.xy -= vec2(gx,gy) * (1.0/(2.0*e2)) * (1.1 + uPump*0.6) * uDt;

  float dens = densHere;
  float ra = hash21(gl_FragCoord.xy*0.037 + seed*11.0) * 6.2831853;
  vec2 rdir = vec2(cos(ra), sin(ra));
  float cohEase = 1.0 - smoothstep(50.0, 130.0, dens);
  vel.xy += gdir * cohesion * cohEase * 0.9 * uDt;
  float push = smoothstep(90.0, 220.0, dens);
  vel.xy -= gdir * separation * push * 1.3 * uDt;
  vel.xy += rdir * separation * push * 0.9 * uDt;

  vel.xy += vec2(-vel.y, vel.x) * uSwirl * 0.4 * uDt;

  if(uRippleAge < 1.4){
    vec2 d = pos.xy - uRippleOrigin;
    float dist = length(d)+1e-3;
    float front = uRippleAge * uRippleSpeed;
    float bandw = exp(-pow((dist - front)*1.6, 2.0));
    float decay = exp(-uRippleAge*2.2);
    vel.xy += (d/dist) * bandw * decay * uRippleAmt * 0.9 * uDt;
  }

  vel.z += (-pos.z*0.5 + flow.z*0.5) * uDt;
  vel *= (1.0 - uDt*uDamping*3.0);

  float vmax = uMaxSpeed * speedMul * (1.0 + uPump*0.4);
  float vl=length(vel); if(vl>vmax) vel*=vmax/vl;

  outColor=vec4(vel, seed);
}`;

const POS_FS =
  SIM_HEAD +
  `
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec3 pos=P.xyz; float life=P.w; float seed=V.w;

  pos += V.xyz * uDt;

  float W = uWorld;
  pos.x -= 2.0*W * floor((pos.x + W) / (2.0*W));
  pos.y -= 2.0*W * floor((pos.y + W) / (2.0*W));
  pos.z = clamp(pos.z, -1.4, 1.4);

  life -= uDt*(0.010 + 0.012*hash21(gl_FragCoord.xy*0.013));
  if(life<=0.0){
    vec2 h=gl_FragCoord.xy*0.0179 + uTime*0.137 + seed*7.0;
    pos=vec3((hash21(h+1.3)-0.5)*2.0*W, (hash21(h+2.7)-0.5)*2.0*W, (hash21(h+9.1)-0.5)*2.0);
    life=0.7+0.5*hash21(h+2.2);
  }
  outColor=vec4(pos, life);
}`;

const RENDER_VS = `#version 300 es
precision highp float;
uniform sampler2D uPos, uVel, uSpectrum;
uniform vec2 uTexSize, uRes;
uniform float uTime,uDpr,uEnergy,uPalette,uLow,uHigh,uTheme;
uniform float uFocal,uDofK,uDofMax,uParallax;
uniform float uPointScale,uSat,uBright,uHueOff,uHueRange,uGlow;
uniform float uMaxSpeed,uPump;
uniform vec3 uAccent;
out vec3 vCol;
out float vGlow;
out float vCoc;
flat out int vDark;

vec3 hsv2rgb(vec3 c){ vec4 K=vec4(1.,2./3.,1./3.,3.); vec3 p=abs(fract(c.xxx+K.xyz)*6.-K.www); return c.z*mix(K.xxx,clamp(p-K.xxx,0.,1.),c.y); }
float hash21(vec2 p){ p=fract(p*vec2(123.34,345.45)); p+=dot(p,p+34.345); return fract(p.x*p.y); }

void main(){
  int id=gl_VertexID;
  int tw=int(uTexSize.x);
  ivec2 c=ivec2(id % tw, id / tw);
  vec4 P=texelFetch(uPos,c,0);
  vec4 V=texelFetch(uVel,c,0);
  vec3 pos=P.xyz; float life=P.w; float seed=V.w;
  float speed=length(V.xyz);

  vec3 wp = pos;
  float zc = 3.0 - wp.z*uParallax*0.25;
  float aspect = uRes.x/uRes.y;
  float scale = 1.0/1.30;
  vec2 ortho = wp.xy * scale + vec2(wp.z*uParallax*0.06, wp.z*uParallax*0.06);
  vec2 cover = aspect>=1.0 ? vec2(1.0, aspect) : vec2(1.0/aspect, 1.0);
  vec2 clip = ortho * cover;
  gl_Position=vec4(clip, 0.0, 1.0);

  float viewDepth = wp.z;
  float defocus = abs(viewDepth - uFocal);
  float coc = clamp(defocus * uDofK, 0.0, uDofMax);
  vCoc = clamp(coc/uDofMax, 0.0, 1.0);

  float depthFade = clamp((5.6 - zc)/4.2, 0.25, 1.0);
  float baseSize = (1.5 + uEnergy*0.4) * uDpr * depthFade * uPointScale;
  float ps = baseSize * (1.0 + coc);
  gl_PointSize = clamp(ps, 1.0, 30.0*uDpr);

  float vmag = clamp(speed / max(uMaxSpeed,0.2), 0.0, 1.0);
  float spark = hash21(vec2(c)/uTexSize + seed*3.1);
  float hot = clamp(vmag*0.7 + uPump*0.25 + spark*0.18, 0.0, 1.0);

  if(uPalette>0.5){
    float ang=atan(V.y,V.x);
    float field = pos.x*0.16 + pos.y*0.12 + uTime*0.015;
    float hue=fract(0.56 + uHueOff + (field + vmag*0.22 + ang*0.04 + seed*0.05)*uHueRange);
    float sat=clamp((0.80 - hot*0.15)*uSat, 0.0, 1.0);
    float val=0.42 + hot*0.62;
    vec3 col=hsv2rgb(vec3(hue,sat,val));
    col=mix(col, vec3(1.0,0.97,0.92), smoothstep(0.86,1.0,hot)*0.5);
    col=mix(col, uAccent*1.3, smoothstep(0.55,0.97,hot)*0.5);
    vCol=col;
  } else {
    float l=0.4 + hot*0.7;
    vec3 col=vec3(l)*vec3(0.92,0.94,1.0);
    col=mix(col, uAccent*1.3, smoothstep(0.78,1.0,hot)*0.4);
    vCol=col;
  }

  float bright = (0.30 + hot*0.55) * depthFade * uBright;
  bright *= (0.6 + 0.7*spark);
  bright *= smoothstep(0.0,0.14,life) * clamp(life*2.0,0.0,1.0);
  float area = (1.0 + coc);
  bright /= (0.5 + area*0.5);
  bright *= (1.0 + (1.0 - vCoc)*(1.0 - vCoc)*1.5);
  bright *= uGlow;

  if(uTheme<0.5){
    vec3 ink = mix(vec3(0.05,0.055,0.07), vec3(0.17,0.18,0.21), spark*0.5);
    ink = mix(ink, uAccent*0.5, smoothstep(0.85,1.0,hot)*0.30);
    vCol = ink;
    bright = clamp(bright*1.35, 0.0, 0.7);
  }
  vDark = (uTheme<0.5)?1:0;
  vGlow=bright;
}`;

const RENDER_FS = `#version 300 es
precision highp float;
in vec3 vCol; in float vGlow; in float vCoc;
flat in int vDark;
uniform float uGlowSoft;
out vec4 fragColor;
void main(){
  vec2 d=gl_PointCoord-0.5;
  float r=length(d);
  if(r>0.5){ discard; }
  float steep = mix(20.0, 3.0, vCoc) / max(uGlowSoft, 0.2);
  float a = exp(-r*r*steep);
  float core = (1.0 - vCoc);
  a += core*core * exp(-r*r*70.0) * 0.9;
  a = clamp(a, 0.0, 1.0);
  if(vDark==1){
    vec3 col=vCol*vGlow*a;
    fragColor=vec4(col, a*vGlow);
  } else {
    fragColor=vec4(vCol, clamp(a*vGlow*2.1, 0.0, 0.92));
  }
}`;

const TRAIL_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a; out vec2 vUv;
void main(){ vUv=a*0.5+0.5; gl_Position=vec4(a,0.0,1.0); }`;

const TRAIL_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform sampler2D uPrev; uniform float uFade; uniform float uTheme;
void main(){
  vec4 prev = texture(uPrev, vUv);
  if(uTheme<0.5){
    fragColor = vec4(mix(vec3(1.0), prev.rgb, uFade), 1.0);
  } else {
    fragColor = vec4(prev.rgb*uFade, 1.0);
  }
}`;

const BG_VS = `#version 300 es
precision highp float;
layout(location=0) in vec2 a; out vec2 vUv;
void main(){ vUv=a*0.5+0.5; gl_Position=vec4(a,0.0,1.0); }`;

const BG_FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 fragColor;
uniform vec2 uRes; uniform vec3 uBg,uAccent; uniform float uEnergy,uLow,uTheme,uPalette,uVignette;
void main(){
  vec2 p=(gl_FragCoord.xy-0.5*uRes)/min(uRes.x,uRes.y);
  float r=length(p);
  vec3 bg=uBg;
  if(uTheme>0.5){
    float core=exp(-r*r*3.0)*(0.05+uEnergy*0.10);
    vec3 glowCol = uPalette>0.5 ? mix(vec3(0.10,0.12,0.22),uAccent,0.4) : uAccent;
    bg += glowCol*core;
    bg *= mix(1.0, smoothstep(1.4,0.2,r), clamp(uVignette,0.0,2.0));
  }
  fragColor=vec4(bg,1.0);
}`;

// ── Helpers ─────────────────────────────────────────────────────────────────

function hashJS(x: number): number {
  const s = Math.sin(x) * 43758.5453;
  return s - Math.floor(s);
}

function sh(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    console.error("Murmuration shader compile error:\n" + gl.getShaderInfoLog(s));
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
    console.error("Murmuration program link error:\n" + gl.getProgramInfoLog(p));
    return null;
  }
  return p;
}

function makeU(gl: WebGL2RenderingContext, p: WebGLProgram) {
  const cache: Record<string, WebGLUniformLocation | null> = {};
  return (name: string): WebGLUniformLocation | null => {
    if (!(name in cache)) cache[name] = gl.getUniformLocation(p, name);
    return cache[name];
  };
}

// ── Murmuration Visualizer ───────────────────────────────────────────────────

class MurmurationVisualizer implements Visualizer {
  private readonly gl: WebGL2RenderingContext;
  private readonly _theme: () => "dark" | "light";
  private readonly _accent: () => [number, number, number];

  // GL objects
  private readonly _quad: WebGLVertexArrayObject;
  private readonly _emptyVAO: WebGLVertexArrayObject;
  private readonly _specTex: WebGLTexture;
  private readonly _specPix = new Uint8Array(NB * 4);

  // Ping-pong state textures
  private _posA: WebGLTexture;
  private _posB: WebGLTexture;
  private _velA: WebGLTexture;
  private _velB: WebGLTexture;
  private readonly _fboS: WebGLFramebuffer;

  // Coarse flocking field
  private readonly _fieldTex: WebGLTexture;
  private readonly _fieldFbo: WebGLFramebuffer;

  // Trail accumulation buffers (ping-pong)
  private _accumA: WebGLTexture | null = null;
  private _accumB: WebGLTexture | null = null;
  private _accumFboA: WebGLFramebuffer | null = null;
  private _accumFboB: WebGLFramebuffer | null = null;
  private _accumW = 0;
  private _accumH = 0;

  // Shader programs
  private readonly _progBg: WebGLProgram;
  private readonly _progRender: WebGLProgram;
  private readonly _progPos: WebGLProgram;
  private readonly _progVel: WebGLProgram;
  private readonly _progField: WebGLProgram;
  private readonly _progTrail: WebGLProgram;
  private readonly _uBg: (n: string) => WebGLUniformLocation | null;
  private readonly _uR: (n: string) => WebGLUniformLocation | null;
  private readonly _uP: (n: string) => WebGLUniformLocation | null;
  private readonly _uV: (n: string) => WebGLUniformLocation | null;
  private readonly _uF: (n: string) => WebGLUniformLocation | null;
  private readonly _uT: (n: string) => WebGLUniformLocation | null;

  // Sizing
  private _w = 1;
  private _h = 1;
  private _dpr = 1;

  // Locally-derived ripple state (murmuration-specific — not in AudioFeatures)
  private _rippleAge = 99.0;
  private _rippleX = 0.0;
  private _rippleY = 0.0;
  private _rippleSeed = 0;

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

    // Extensions
    gl.getExtension("EXT_color_buffer_float");
    gl.getExtension("OES_texture_float_linear");

    // Fullscreen quad VAO
    this._quad = gl.createVertexArray()!;
    gl.bindVertexArray(this._quad);
    const qb = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // Empty VAO for particle draw (uses gl_VertexID only)
    this._emptyVAO = gl.createVertexArray()!;

    // Spectrum texture 32×1
    this._specTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this._specTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, NB, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this._specPix);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Particle state textures (ping-pong)
    const { posA, posB, velA, velB } = this._seedState();
    this._posA = posA;
    this._posB = posB;
    this._velA = velA;
    this._velB = velB;
    this._fboS = gl.createFramebuffer()!;

    // Coarse flocking field texture (GRID×GRID, REPEAT for toroidal sky)
    this._fieldTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this._fieldTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, GRID, GRID, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this._fieldFbo = gl.createFramebuffer()!;

    // Shader programs
    this._progBg = buildProg(gl, BG_VS, BG_FS)!;
    this._progRender = buildProg(gl, RENDER_VS, RENDER_FS)!;
    this._progVel = buildProg(gl, SIM_VS, VEL_FS)!;
    this._progPos = buildProg(gl, SIM_VS, POS_FS)!;
    this._progField = buildProg(gl, FIELD_VS, FIELD_FS)!;
    this._progTrail = buildProg(gl, TRAIL_VS, TRAIL_FS)!;

    this._uBg = makeU(gl, this._progBg);
    this._uR = makeU(gl, this._progRender);
    this._uV = makeU(gl, this._progVel);
    this._uP = makeU(gl, this._progPos);
    this._uF = makeU(gl, this._progField);
    this._uT = makeU(gl, this._progTrail);
  }

  resize(w: number, h: number, dpr: number): void {
    this._w = w;
    this._h = h;
    this._dpr = dpr;
    // Force accumulation buffer rebuild on next draw
    this._accumW = 0;
    this._accumH = 0;
  }

  frame(f: AudioFeatures, dtMs: number): void {
    const dt = Math.min(dtMs / 1000, 0.05);
    const gl = this.gl;

    this._updateRipple(f, dt);
    this._uploadSpec(f);
    this._simStep(f, dt);
    this._drawScreen(f, dt);

    const e = gl.getError();
    if (e !== gl.NO_ERROR) {
      console.warn("Murmuration GL error:", e);
    }
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this._specTex);
    gl.deleteTexture(this._posA);
    gl.deleteTexture(this._posB);
    gl.deleteTexture(this._velA);
    gl.deleteTexture(this._velB);
    gl.deleteTexture(this._fieldTex);
    gl.deleteFramebuffer(this._fboS);
    gl.deleteFramebuffer(this._fieldFbo);
    if (this._accumA) gl.deleteTexture(this._accumA);
    if (this._accumB) gl.deleteTexture(this._accumB);
    if (this._accumFboA) gl.deleteFramebuffer(this._accumFboA);
    if (this._accumFboB) gl.deleteFramebuffer(this._accumFboB);
    gl.deleteProgram(this._progBg);
    gl.deleteProgram(this._progRender);
    gl.deleteProgram(this._progVel);
    gl.deleteProgram(this._progPos);
    gl.deleteProgram(this._progField);
    gl.deleteProgram(this._progTrail);
    gl.deleteVertexArray(this._quad);
    gl.deleteVertexArray(this._emptyVAO);
  }

  // ── Private ──────────────────────────────────────────────────────────────

  /**
   * Derive ripple shockwave state locally from AudioFeatures.
   * The concept fires a ripple on a strong low-band kick with a refractory gap.
   * AudioFeatures.reactLow is the equivalent of the concept's reactLow.
   * AudioFeatures.onset is used as additional confirmation.
   */
  private _updateRipple(f: AudioFeatures, dt: number): void {
    this._rippleAge += dt;
    // Fire on a strong bass kick; refractory gap ≈ once per beat (0.20s min).
    if (f.reactLow > 0.42 && this._rippleAge > 0.2) {
      this._rippleAge = 0;
      this._rippleSeed = (this._rippleSeed + 1) % 9973;
      // Origin drifts around centre so successive ripples don't stack.
      const a = this._rippleSeed * 2.39996;
      const rr = 0.55 + 0.35 * ((this._rippleSeed * 0.618) % 1);
      this._rippleX = Math.cos(a) * rr;
      this._rippleY = Math.sin(a) * rr;
    }
  }

  private _makeStateTex(data: Float32Array): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, TEX, TEX, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private _makeAccumTex(w: number, h: number): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  private _initAccum(w: number, h: number): void {
    const gl = this.gl;
    if (this._accumA) gl.deleteTexture(this._accumA);
    if (this._accumB) gl.deleteTexture(this._accumB);
    if (this._accumFboA) gl.deleteFramebuffer(this._accumFboA);
    if (this._accumFboB) gl.deleteFramebuffer(this._accumFboB);
    this._accumA = this._makeAccumTex(w, h);
    this._accumB = this._makeAccumTex(w, h);
    this._accumFboA = gl.createFramebuffer()!;
    this._accumFboB = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._accumFboA);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._accumA, 0);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._accumFboB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._accumB, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._accumW = w;
    this._accumH = h;
  }

  private _seedState() {
    const pos = new Float32Array(COUNT * 4);
    const vel = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      const px = (hashJS(i * 0.131 + 1.0) - 0.5) * 2.0 * WORLD;
      const py = (hashJS(i * 0.317 + 2.0) - 0.5) * 2.0 * WORLD;
      const pz = (hashJS(i * 3.77 + 5.0) - 0.5) * 1.8;
      pos[i * 4 + 0] = px;
      pos[i * 4 + 1] = py;
      pos[i * 4 + 2] = pz;
      pos[i * 4 + 3] = 0.5 + 0.5 * hashJS(i * 1.7 + 9.0);
      vel[i * 4 + 0] = 0.18 + (hashJS(i * 5.1 + 3.0) - 0.5) * 0.35;
      vel[i * 4 + 1] = (hashJS(i * 6.2 + 4.0) - 0.5) * 0.35;
      vel[i * 4 + 2] = (hashJS(i * 8.3 + 6.0) - 0.5) * 0.1;
      vel[i * 4 + 3] = hashJS(i * 0.911 + 13.0);
    }
    return {
      posA: this._makeStateTex(pos),
      posB: this._makeStateTex(pos),
      velA: this._makeStateTex(vel),
      velB: this._makeStateTex(vel),
    };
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

  private _simStep(f: AudioFeatures, dt: number): void {
    const gl = this.gl;

    // (a) BUILD COARSE FIELD: splat agents additively into GRID×GRID
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fieldFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._fieldTex, 0);
    gl.viewport(0, 0, GRID, GRID);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // additive accumulation
    gl.useProgram(this._progField);
    gl.bindVertexArray(this._emptyVAO);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._posA);
    gl.uniform1i(this._uF("uPos"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._velA);
    gl.uniform1i(this._uF("uVel"), 1);
    gl.uniform2f(this._uF("uTexSize"), TEX, TEX);
    gl.uniform1f(this._uF("uWorld"), WORLD);
    gl.drawArrays(gl.POINTS, 0, COUNT);
    gl.disable(gl.BLEND);

    // (b) VELOCITY UPDATE: reads posA, velA, field -> writes velB
    gl.bindVertexArray(this._quad);
    gl.viewport(0, 0, TEX, TEX);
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
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this._fieldTex);
    gl.uniform1i(this._uV("uField"), 3);
    gl.uniform2f(this._uV("uTexSize"), TEX, TEX);
    gl.uniform1f(this._uV("uTime"), f.t);
    gl.uniform1f(this._uV("uDt"), dt);
    gl.uniform1f(this._uV("uEnergy"), f.smEnergy);
    gl.uniform1f(this._uV("uLow"), f.smLow);
    gl.uniform1f(this._uV("uMid"), f.smMid);
    gl.uniform1f(this._uV("uHigh"), f.smHigh);
    gl.uniform1f(this._uV("uWorld"), WORLD);
    gl.uniform1f(this._uV("uGrid"), GRID);
    gl.uniform1f(this._uV("uCohesion"), D.cohesion);
    gl.uniform1f(this._uV("uSeparation"), D.separation);
    gl.uniform1f(this._uV("uAlignment"), D.alignment);
    gl.uniform1f(this._uV("uFlockRadius"), D.flockRadius);
    gl.uniform1f(this._uV("uWander"), D.wander);
    gl.uniform1f(this._uV("uSpeed"), D.speed);
    gl.uniform1f(this._uV("uMaxSpeed"), D.maxSpeed);
    gl.uniform1f(this._uV("uDamping"), D.damping);
    gl.uniform1f(this._uV("uSwirl"), D.swirl);
    gl.uniform1f(this._uV("uEnergySpeed"), D.energySpeed);
    gl.uniform1f(this._uV("uBassCohere"), D.bassCohere);
    gl.uniform1f(this._uV("uTrebleSep"), D.trebleSep);
    gl.uniform1f(this._uV("uRippleAmt"), D.rippleAmt);
    gl.uniform1f(this._uV("uRippleSpeed"), D.rippleSpeed);
    gl.uniform1f(this._uV("uRippleAge"), this._rippleAge);
    gl.uniform2f(this._uV("uRippleOrigin"), this._rippleX, this._rippleY);
    gl.uniform1f(this._uV("uPump"), f.pump);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // (c) POSITION UPDATE: reads posA, velB -> writes posB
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
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this._fieldTex);
    gl.uniform1i(this._uP("uField"), 3);
    gl.uniform2f(this._uP("uTexSize"), TEX, TEX);
    gl.uniform1f(this._uP("uTime"), f.t);
    gl.uniform1f(this._uP("uDt"), dt);
    gl.uniform1f(this._uP("uWorld"), WORLD);
    gl.uniform1f(this._uP("uGrid"), GRID);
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

  private _drawScreen(f: AudioFeatures, _dt: number): void {
    const gl = this.gl;
    const theme = this._theme();
    const accent = this._accent();
    const isDark = theme === "dark";
    const bgR = isDark ? 5 / 255 : 245 / 255;
    const bgG = isDark ? 6 / 255 : 246 / 255;
    const bgB = isDark ? 9 / 255 : 248 / 255;
    const palette = isDark ? 1.0 : 0.0;

    const W = this._w * this._dpr;
    const H = this._h * this._dpr;

    if (this._accumW !== W || this._accumH !== H) {
      this._initAccum(W, H);
    }

    // 1) Fade the previous accumulation into accumB (trail persistence)
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._accumFboB);
    gl.viewport(0, 0, W, H);
    gl.useProgram(this._progTrail);
    gl.bindVertexArray(this._quad);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._accumA);
    gl.uniform1i(this._uT("uPrev"), 0);
    gl.uniform1f(this._uT("uFade"), Math.max(0, Math.min(0.985, D.trail)));
    gl.uniform1f(this._uT("uTheme"), isDark ? 1.0 : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2) Draw particles into accumB (on top of faded prior frame)
    gl.enable(gl.BLEND);
    if (isDark) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE); // additive → luminous density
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
    gl.uniform1f(this._uR("uLow"), f.smLow);
    gl.uniform1f(this._uR("uHigh"), f.smHigh);
    gl.uniform1f(this._uR("uPalette"), palette);
    gl.uniform1f(this._uR("uTheme"), isDark ? 1.0 : 0.0);
    gl.uniform1f(this._uR("uPointScale"), D.pointScale);
    gl.uniform1f(this._uR("uGlow"), D.glow);
    gl.uniform1f(this._uR("uGlowSoft"), D.glowSoft);
    gl.uniform1f(this._uR("uSat"), D.saturation);
    gl.uniform1f(this._uR("uBright"), D.brightness);
    gl.uniform1f(this._uR("uHueOff"), D.hueOffset);
    gl.uniform1f(this._uR("uHueRange"), D.hueRange);
    gl.uniform1f(this._uR("uMaxSpeed"), D.maxSpeed);
    gl.uniform1f(this._uR("uPump"), f.pump);
    gl.uniform1f(this._uR("uParallax"), D.parallax);
    // DoF: focal plane shifts slightly with energy
    const focal = D.dofFocal + (f.smEnergy - 0.15) * 0.25;
    gl.uniform1f(this._uR("uFocal"), focal);
    gl.uniform1f(this._uR("uDofK"), D.dofStrength);
    gl.uniform1f(this._uR("uDofMax"), D.dofMaxCoc);
    gl.uniform3f(this._uR("uAccent"), accent[0], accent[1], accent[2]);
    gl.drawArrays(gl.POINTS, 0, COUNT);
    gl.disable(gl.BLEND);

    // Swap accum buffers (accumB now holds latest)
    const ta = this._accumA;
    this._accumA = this._accumB;
    this._accumB = ta;
    const tf = this._accumFboA;
    this._accumFboA = this._accumFboB;
    this._accumFboB = tf;

    // 3) Composite to screen: background + accumulation
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND);
    gl.useProgram(this._progBg);
    gl.bindVertexArray(this._quad);
    gl.uniform2f(this._uBg("uRes"), W, H);
    gl.uniform3f(this._uBg("uBg"), bgR, bgG, bgB);
    gl.uniform3f(this._uBg("uAccent"), accent[0], accent[1], accent[2]);
    gl.uniform1f(this._uBg("uEnergy"), f.smEnergy);
    gl.uniform1f(this._uBg("uLow"), f.smLow);
    gl.uniform1f(this._uBg("uTheme"), isDark ? 1.0 : 0.0);
    gl.uniform1f(this._uBg("uPalette"), palette);
    gl.uniform1f(this._uBg("uVignette"), D.vignette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Composite accumulation on top of background
    gl.enable(gl.BLEND);
    if (isDark) {
      gl.blendFunc(gl.ONE, gl.ONE); // add luminous swarm onto bg
    } else {
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR); // multiply ink (white=no change)
    }
    gl.useProgram(this._progTrail);
    gl.bindVertexArray(this._quad);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._accumA);
    gl.uniform1i(this._uT("uPrev"), 0);
    gl.uniform1f(this._uT("uFade"), 1.0);
    gl.uniform1f(this._uT("uTheme"), isDark ? 1.0 : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }
}

// ── VisualizerDef export ────────────────────────────────────────────────────

export const murmuration: VisualizerDef = {
  id: "murmuration",
  label: "Murmuration",
  create(gl, opts) {
    return new MurmurationVisualizer(gl, opts);
  },
};
