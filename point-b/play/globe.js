// The app's globe, for a browser. A port of PointB/Globe (Projection, GlobeModel, GlobeView, Relief, GlobeGeometry):
// the same camera, the same layers in the same order, the same pictures and outlines, drawn with WebGL2.
// Every number GameConfig.swift names is in CONFIG under the same name; change one there and here together.

const TAU = Math.PI * 2, RAD = Math.PI / 180, DEG = 180 / Math.PI;

export const CONFIG = {
  globeMinZoom: 1, globeMaxZoom: 64, globeMaxLatitude: 85,
  globeButtonZoomFactor: 2, globeDoubleTapZoomFactor: 2,
  globeMomentumSeconds: 0.8, globeGlideStartDegreesPerSecond: 4, globeGlideStopDegreesPerSecond: 1.5,
  lodMovingMediumZoom: 2.5, lodMovingFineZoom: 8, lodStillFineZoom: 5,
  riverBaseRank: 2, lakeBaseRank: 1, waterRanksPerZoomDoubling: 2,
  majorRiverRank: 3, majorRiverWidth: 1.1, minorRiverWidth: 0.7,
  gridSteps: [[3, 30], [8, 10], [20, 5], [45, 2]], gridFinestDegrees: 1,
  reliefBorderWidth: 0.75, reliefBorderOpacity: 0.78, borderWidthZoomed: 1.25, borderOpacityZoomed: 0.92,
  borderHeavierFromZoom: 2, borderHeaviestByZoom: 8,
  satelliteFromZoom: 5, satelliteFullByZoom: 8, satelliteBorderHaloExtraWidth: 1.2, satelliteBorderHaloOpacity: 0.55,
  grainLiftAtRest: 0.2, grainLiftZoomed: 0.92, grainEasesFromZoom: 1.5, grainGoneByZoom: 5,
  home: { lon: -30, lat: 18, zoom: 1 },
  // Motion.swift
  durationFast: 0.17, durationBase: 0.28, durationSlow: 0.5,
  // Palette.swift: the map's colours never change with the light.
  mapSea: 0xA7C6C4, mapWater: 0x6BA7C4, ink: 0x172421, card: 0xFBF7F0,
  // The web only. Apple gives a browser its imagery as a flat (Web Mercator) map, not as pictures the globe could wear,
  // so the globe is laid flat as it is zoomed in, and is fully flat by the zoom where the imagery starts to show.
  flattenFromZoom: 3, flattenByZoom: 5,
  // The relief's shade picture is 8192 across in the app. A phone gets it at 4096 first and the rest from this zoom.
  sharpShadeFromZoom: 1.8,
  // No sharper than this many device pixels a point: past it the cost rises and the eye sees no more.
  mostPixelsPerPoint: 3,
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const eased = (t) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };
const wrapPi = (a) => a - TAU * Math.floor(a / TAU + 0.5);
const mercator = (lat) => Math.log(Math.tan(Math.PI / 4 + lat / 2));
const unmercator = (m) => 2 * Math.atan(Math.exp(m)) - Math.PI / 2;
const rgb = (hex) => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

// Motion.atlasCurve: the timing curve (0.2, 0.9, 0.25, 1).
export function atlasCurve(t) {
  const x1 = 0.2, y1 = 0.9, x2 = 0.25, y2 = 1;
  const p = clamp(t, 0, 1);
  const at = (a, b, s) => ((1 - 3 * b + 3 * a) * s + (3 * b - 6 * a)) * s * s + 3 * a * s;
  let lo = 0, hi = 1, s = p;
  for (let i = 0; i < 24; i++) { s = (lo + hi) / 2; if (at(x1, x2, s) < p) lo = s; else hi = s; }
  return at(y1, y2, s);
}

// SatelliteRules.opacity(zoom:)
export function satelliteOpacity(zoom) {
  return eased(Math.log2(Math.max(zoom, 1e-6) / CONFIG.satelliteFromZoom) / Math.log2(CONFIG.satelliteFullByZoom / CONFIG.satelliteFromZoom));
}

// GrainQuiet.strength(zoom:): how far the paper grain is lifted off the map as it zooms in.
export function grainLift(zoom) {
  const t = eased((zoom - CONFIG.grainEasesFromZoom) / (CONFIG.grainGoneByZoom - CONFIG.grainEasesFromZoom));
  return CONFIG.grainLiftAtRest + (CONFIG.grainLiftZoomed - CONFIG.grainLiftAtRest) * t;
}

// MARK: Shaders

const PLACE = `
uniform mat3 uRot;        // rows: screen-right, screen-up, toward the viewer (Projection.swift)
uniform vec2 uCentre;     // the map's centre, in device pixels from the canvas's top-left
uniform vec2 uView;       // the canvas, in device pixels
uniform float uR;         // device pixels a radian at the map's centre: the globe's radius
uniform float uFlat;      // 0 a globe, 1 flat (Web Mercator)
uniform float uLon0;      // the centre's longitude and Mercator height
uniform float uM0;
uniform float uCos0;
const float TAU = 6.283185307179586;
float wrapPi(float a) { return a - TAU * floor(a / TAU + 0.5); }
// Where a point sits, in radians right and up of the centre. On the globe a point behind it is pulled onto the rim
// when asked (GlobeGeometry does the same), so an outline closes along the horizon.
vec2 placeOn(vec3 world, float dLon, float merc, bool rim, out float front) {
  vec3 v = uRot * world;
  front = v.z;
  vec2 o = v.xy;
  if (rim && v.z < 0.0) { float l = length(o); o = l > 1e-6 ? o / l : vec2(1.0, 0.0); }
  if (uFlat <= 0.0) return o;
  return mix(o, vec2(dLon, merc - uM0) * uCos0, uFlat);
}
vec2 toPixels(vec2 p) { return uCentre + vec2(p.x, -p.y) * uR; }
vec4 toClip(vec2 px) { return vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0); }
`;

const RINGS = `
uniform highp sampler2D uRings;   // two texels a ring: its cap (centre, sine of its radius); its middle longitude and whether it is a world wide
uniform vec3 uOut;                // the direction toward the viewer
uniform float uWideShift;         // a second copy of a world-wide ring, a whole turn east or west (flat map only)
uniform float uOnlyWide;
bool ringShows(float id, out float mid, out float base) {
  int i = int(id + 0.5) * 2;
  vec4 cap = texelFetch(uRings, ivec2(i % 512, i / 512), 0);
  vec4 more = texelFetch(uRings, ivec2((i + 1) % 512, (i + 1) / 512), 0);
  mid = more.x;
  base = wrapPi(more.x - uLon0) + more.y * uWideShift;
  if (uOnlyWide > 0.5 && more.y < 0.5) return false;
  return dot(cap.xyz, uOut) >= -cap.w;
}
`;

const FILL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aWorld;
layout(location = 1) in vec2 aLonM;
layout(location = 2) in float aRing;
${PLACE}${RINGS}
void main() {
  float mid, base, front;
  if (!ringShows(aRing, mid, base)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 p = placeOn(aWorld, wrapPi(aLonM.x - mid) + base, aLonM.y, true, front);
  gl_Position = toClip(toPixels(p));
}`;

const FILL_FS = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(0.0); }`;

const LINE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aWorldA;
layout(location = 1) in vec2 aLonMA;
layout(location = 2) in vec3 aWorldB;
layout(location = 3) in vec2 aLonMB;
layout(location = 4) in float aRing;
layout(location = 5) in float aFlag;
layout(location = 6) in vec2 aCorner;     // x: 0 at the edge's start, 1 at its end; y: which side of it
uniform float uHalfWidth;                 // device pixels
out float vAcross;
${PLACE}${RINGS}
void main() {
  float mid, base, fa, fb;
  vAcross = 0.0;
  if (aFlag < 0.5 || !ringShows(aRing, mid, base)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 a = toPixels(placeOn(aWorldA, wrapPi(aLonMA.x - mid) + base, aLonMA.y, true, fa));
  vec2 b = toPixels(placeOn(aWorldB, wrapPi(aLonMB.x - mid) + base, aLonMB.y, true, fb));
  if (fa < 0.0 && fb < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 d = b - a;
  float len = length(d);
  vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float reach = uHalfWidth + 1.0;
  vAcross = aCorner.y * reach;
  vec2 px = mix(a, b, aCorner.x) + vec2(-dir.y, dir.x) * vAcross + dir * (aCorner.x * 2.0 - 1.0) * min(uHalfWidth, 1.0) * 0.5;
  gl_Position = toClip(px);
}`;

const LINE_FS = `#version 300 es
precision highp float;
in float vAcross;
uniform float uHalfWidth;
uniform vec4 uColour;                     // premultiplied
out vec4 o;
void main() { o = uColour * clamp(uHalfWidth + 0.5 - abs(vAcross), 0.0, 1.0); }`;

const GRID_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aWorld;
layout(location = 1) in vec2 aLonM;       // longitude east of the centre; Mercator height
layout(location = 2) in vec2 aDeg;        // longitude (not wrapped) and latitude, in degrees
out vec2 vDeg;
out float vFront;
${PLACE}
void main() {
  vec2 p = placeOn(aWorld, aLonM.x, aLonM.y, false, vFront);
  if (uFlat >= 1.0) vFront = 1.0;
  vDeg = aDeg;
  gl_Position = toClip(toPixels(p));
}`;

// The sea: the app's own sea picture (ReliefRaster.sea), with the faint grid over it.
const SEA_FS = `#version 300 es
precision highp float;
in vec2 vDeg;
in float vFront;
uniform sampler2D uSea;
uniform float uSeaLod;
uniform float uAlpha;
uniform float uGridStep;                  // degrees
uniform float uGridMostLat;               // the furthest parallel drawn
uniform float uGridHalf;                  // half the line's width, device pixels
uniform vec4 uGrid;                       // colour and opacity
out vec4 o;
void main() {
  if (vFront < 0.0) discard;
  vec3 c = textureLod(uSea, vec2(vDeg.x / 360.0 + 0.5, 0.5 - vDeg.y / 180.0), uSeaLod).rgb;
  vec2 g = vDeg / uGridStep;
  vec2 nearest = floor(g + 0.5);
  vec2 off = abs(g - nearest) * uGridStep;
  vec2 perPixel = vec2(length(vec2(dFdx(vDeg.x), dFdy(vDeg.x))), length(vec2(dFdx(vDeg.y), dFdy(vDeg.y))));
  vec2 px = off / max(perPixel, vec2(1e-9));
  float meridian = abs(vDeg.y) <= 80.0 ? clamp(uGridHalf + 0.5 - px.x, 0.0, 1.0) : 0.0;
  float parallel = abs(nearest.y * uGridStep) <= uGridMostLat + 0.01 ? clamp(uGridHalf + 0.5 - px.y, 0.0, 1.0) : 0.0;
  c = mix(c, uGrid.rgb, max(meridian, parallel) * uGrid.a);
  o = vec4(c, 1.0) * uAlpha;
}`;

// The land: the tint picture times the shade picture over its flat-ground grey (ReliefRaster.land).
const LAND_FS = `#version 300 es
precision highp float;
in vec2 vDeg;
in float vFront;
uniform sampler2D uShade;
uniform sampler2D uTint;
uniform float uShadeLod;
uniform float uTintLod;
uniform float uNeutral;
uniform float uAlpha;
out vec4 o;
void main() {
  if (vFront < 0.0) discard;
  vec2 uv = vec2(vDeg.x / 360.0 + 0.5, 0.5 - vDeg.y / 180.0);
  float s = textureLod(uShade, uv, uShadeLod).r * 255.0 / uNeutral;
  o = vec4(min(vec3(1.0), textureLod(uTint, uv, uTintLod).rgb * s), 1.0) * uAlpha;
}`;

const COVER_VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const COVER_FS = `#version 300 es
precision mediump float;
uniform vec4 uColour;
out vec4 o;
void main() { o = uColour; }`;

// The globe's own outline: a circle of ink.
const RIM_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aTurn;       // x: how far round, 0 to 1; y: which side of the line
uniform vec2 uCentre;
uniform vec2 uView;
uniform float uR;
uniform float uHalfWidth;
out float vAcross;
void main() {
  float a = aTurn.x * 6.283185307179586;
  vAcross = aTurn.y * (uHalfWidth + 1.0);
  vec2 px = uCentre + vec2(cos(a), sin(a)) * (uR + vAcross);
  gl_Position = vec4(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0, 0.0, 1.0);
}`;

function program(gl, vs, fs) {
  const make = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(shader));
    return shader;
  };
  const p = gl.createProgram();
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
  const uniforms = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) { const info = gl.getActiveUniform(p, i); uniforms[info.name] = gl.getUniformLocation(p, info.name); }
  return { p, u: uniforms };
}

// MARK: Outlines on the graphics card

// One set of rings (countries, lakes or rivers) as the worker laid it out. Only the rings near the view are kept
// on the card: zoomed in, that is a small part of the finest outlines.
class Shapes {
  constructor(gl, data, { fill }) {
    this.gl = gl; this.d = data; this.fill = fill;
    this.table = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.table);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, data.tableHeight, 0, gl.RGBA, gl.FLOAT, data.table);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.hasWide = false;
    for (let r = 0; r < data.ringCount; r++) if (data.table[r * 8 + 5] > 0.5) this.hasWide = true;

    this.lineVert = gl.createBuffer(); this.lineRing = gl.createBuffer(); this.lineFlag = gl.createBuffer();
    this.lineVao = gl.createVertexArray();
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, Shapes.corners(gl));
    gl.enableVertexAttribArray(6); gl.vertexAttribPointer(6, 2, gl.FLOAT, false, 0, 0);
    for (const i of [0, 1, 2, 3, 4, 5]) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
    this.pointLines(0);
    if (fill) {
      this.fullVert = gl.createBuffer(); this.fullRing = gl.createBuffer(); this.indexBuffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullVert); gl.bufferData(gl.ARRAY_BUFFER, data.vert, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullRing); gl.bufferData(gl.ARRAY_BUFFER, data.ringOf, gl.STATIC_DRAW);
      this.fillVao = gl.createVertexArray();
      gl.bindVertexArray(this.fillVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullVert);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.fullRing);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.UNSIGNED_SHORT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    }
    gl.bindVertexArray(null);
    this.kept = null;            // which rings are on the card (null: none yet), or 'all'
    this.points = 0; this.indices = 0;
    this.pointsToRank = []; this.indicesToRank = [];
  }

  static corners(gl) {
    if (!gl.__corners) {
      gl.__corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.__corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.__corners);
    return gl.__corners;
  }

  // An edge is drawn from one point's record and the next one's, starting `first` points in.
  pointLines(first) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVert);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, first * 20);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, first * 20 + 12);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 20, first * 20 + 20);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 20, first * 20 + 32);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineRing);
    gl.vertexAttribPointer(4, 1, gl.UNSIGNED_SHORT, false, 0, first * 2);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineFlag);
    gl.vertexAttribPointer(5, 1, gl.UNSIGNED_BYTE, false, 0, first);
  }

  // Keeps the rings that can be on screen: those whose cap comes within `angle` of the direction `out`.
  select(out, angle) {
    const d = this.d, n = d.ringCount;
    if (angle >= 1.2) { if (this.kept !== 'all') this.keep(null); return; }
    const near = (r, reach) => {
      const dot = d.cap[r * 4] * out[0] + d.cap[r * 4 + 1] * out[1] + d.cap[r * 4 + 2] * out[2];
      return Math.acos(clamp(dot, -1, 1)) <= reach + d.cap[r * 4 + 3];
    };
    if (this.kept === 'all') { if (d.vert.length < 5 * 60000) return; }      // small enough to draw whole
    else if (this.kept) {
      let missing = false, needed = 0;
      for (let r = 0; r < n && !missing; r++) if (near(r, angle)) { needed += d.ringStart[r + 1] - d.ringStart[r]; if (!this.kept[r]) missing = true; }
      if (!missing && this.points < needed * 6 + 20000) return;
    }
    const mask = new Uint8Array(n);
    const reach = angle * 1.5 + 0.04;
    for (let r = 0; r < n; r++) if (near(r, reach)) mask[r] = 1;
    this.keep(mask);
  }

  keep(mask) {
    const gl = this.gl, d = this.d, n = d.ringCount;
    let vert = d.vert, ringOf = d.ringOf, flag = d.flag, index = d.index;
    this.pointsToRank = new Array(12).fill(0); this.indicesToRank = new Array(12).fill(0);
    if (mask) {
      let points = 0, indices = 0;
      for (let r = 0; r < n; r++) if (mask[r]) { points += d.ringStart[r + 1] - d.ringStart[r]; indices += d.indexStart[r + 1] - d.indexStart[r]; }
      vert = new Float32Array(points * 5); ringOf = new Uint16Array(points); flag = new Uint8Array(points); index = new Uint32Array(indices);
      let p = 0, t = 0;
      for (let r = 0; r < n; r++) {
        if (mask[r]) {
          const a = d.ringStart[r], b = d.ringStart[r + 1];
          vert.set(d.vert.subarray(a * 5, b * 5), p * 5); ringOf.set(d.ringOf.subarray(a, b), p); flag.set(d.flag.subarray(a, b), p);
          p += b - a;
          const ia = d.indexStart[r], ib = d.indexStart[r + 1];
          index.set(d.index.subarray(ia, ib), t); t += ib - ia;
        }
        for (let k = d.ringRank[r]; k < 12; k++) { this.pointsToRank[k] = p; this.indicesToRank[k] = t; }
      }
      this.points = points; this.indices = indices; this.kept = mask;
    } else {
      this.points = d.vert.length / 5; this.indices = d.index.length; this.kept = 'all';
      for (let r = 0; r < n; r++) for (let k = d.ringRank[r]; k < 12; k++) { this.pointsToRank[k] = d.ringStart[r + 1]; this.indicesToRank[k] = d.indexStart[r + 1]; }
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVert); gl.bufferData(gl.ARRAY_BUFFER, vert, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineRing); gl.bufferData(gl.ARRAY_BUFFER, ringOf, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineFlag); gl.bufferData(gl.ARRAY_BUFFER, flag, gl.DYNAMIC_DRAW);
    if (this.fill) {
      gl.bindVertexArray(this.fillVao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.DYNAMIC_DRAW);
      gl.bindVertexArray(null);
    }
  }

  bindTable(unit) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, this.table); }

  // Fills, into the stencil, the rings up to a rank (all of them without one).
  drawFill(rank) {
    const gl = this.gl, count = rank === undefined ? this.indices : this.indicesToRank[Math.min(11, rank)];
    if (count <= 0) return;
    gl.bindVertexArray(this.fillVao);
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
  }

  // Strokes the rings ranked above `fromRank` up to `rank` (all of them without either).
  drawLines(rank, fromRank) {
    const gl = this.gl;
    const end = rank === undefined ? this.points : this.pointsToRank[Math.min(11, rank)];
    const first = fromRank === undefined ? 0 : this.pointsToRank[Math.min(11, fromRank)];
    if (end - first < 2) return;
    gl.bindVertexArray(this.lineVao);
    this.pointLines(first);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, end - first - 1);
  }
}

// MARK: The globe

export class Globe {
  // `container` is the element the map fills. The canvas takes no touches: put a touch layer over it (see touch.js).
  constructor(container, { data = './data/', worker = './shapes-worker.js' } = {}) {
    this.container = container;
    this.dataURL = new URL(data, document.baseURI).href;
    this.workerURL = new URL(worker, document.baseURI).href;
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none';
    container.appendChild(this.canvas);
    const gl = this.canvas.getContext('webgl2', { alpha: true, antialias: true, stencil: true, depth: false, premultipliedAlpha: true, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser cannot draw the map (no WebGL 2).');
    this.gl = gl;

    this.camera = { ...CONFIG.home };
    this.offset = { x: 0, y: 0 };              // GlobeModel.centreOffset
    this.isMoving = false;
    this.showsRivers = false;
    this.flatReady = false;                     // set once the flat imagery under the map is ready (satellite.js)
    this.imageryFade = 0;                       // 0 to 1 as that imagery comes in
    this.onFrame = null;                        // called after each drawing, to place what sits on the map
    this.onSettle = null;                       // called when the map comes to rest
    this.shown = 0;                             // how much of the imagery shows through, 0 to 1
    this.flat = 0;

    this.velocity = { x: 0, y: 0 };             // degrees a second
    this.tween = null;
    this.touching = false;
    this.lastTick = 0;
    this.raf = 0;
    this.land = [null, null, null];             // 1:110m, 1:50m, 1:10m
    this.landAsked = [false, false, false];
    this.lakes = null; this.rivers = null;
    this.textures = {};
    this.relief = null;
    this.jobs = new Map(); this.jobId = 0;

    this.programs = {
      fill: program(gl, FILL_VS, FILL_FS), line: program(gl, LINE_VS, LINE_FS), sea: program(gl, GRID_VS, SEA_FS),
      land: program(gl, GRID_VS, LAND_FS), cover: program(gl, COVER_VS, COVER_FS), rim: program(gl, RIM_VS, LINE_FS),
    };
    this.buildGrid();
    this.buildRim();
    this.resize();
    this.observer = new ResizeObserver(() => { this.resize(); this.invalidate(); });
    this.observer.observe(container);
  }

  // MARK: Loading

  // Resolves once the globe can be drawn (relief and the coarse outlines); the finer files follow on their own.
  async start() {
    const facts = fetch(this.dataURL + 'relief.json').then((r) => r.json());
    const coarse = this.loadLand(0);
    const [relief, sea, tint, shade] = await Promise.all([facts, this.picture('relief-sea.webp'), this.picture('relief-tint.webp'), this.picture('relief-shade.webp')]);
    this.relief = relief;
    const gl = this.gl;
    this.textures.sea = this.texture(sea, gl.RGB8, gl.RGB);
    this.textures.tint = this.texture(tint, gl.RGB8, gl.RGB);
    this.textures.shade = this.texture(shade, gl.R8, gl.RED);
    this.shadeWidth = relief.shadeFirstWidth;
    await coarse;
    this.invalidate();
    this.loadLand(1);
    this.loadWater();
  }

  async picture(name) {
    const response = await fetch(this.dataURL + name);
    if (!response.ok) throw new Error(name + ': ' + response.status);
    const blob = await response.blob();
    try { return await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }); }
    catch { return await createImageBitmap(blob); }
  }

  texture(source, internal, format) {
    const gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, format, gl.UNSIGNED_BYTE, source);
    this.finishTexture();
    if (source.close) source.close();
    return t;
  }

  finishTexture() {
    const gl = this.gl;
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);        // left and right edges meet at the date line
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); // top and bottom stop at the poles
  }

  // The full-size shade picture, in tiles, once the map is zoomed in far enough to want it.
  async loadSharpShade() {
    if (this.sharpAsked) return;
    this.sharpAsked = true;
    const gl = this.gl, f = this.relief;
    if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < f.shadeWidth || (navigator.deviceMemory && navigator.deviceMemory < 4)) return;
    try {
      const tiles = [];
      for (let row = 0; row < f.shadeRows; row++) for (let column = 0; column < f.shadeColumns; column++) tiles.push(this.picture(`relief-shade-${column}-${row}.webp`).then((bitmap) => ({ bitmap, column, row })));
      const loaded = await Promise.all(tiles);
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(f.shadeWidth)) + 1, gl.R8, f.shadeWidth, f.shadeHeight);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (const tile of loaded) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, tile.column * f.shadeTile, tile.row * f.shadeTile, gl.RED, gl.UNSIGNED_BYTE, tile.bitmap);
        if (tile.bitmap.close) tile.bitmap.close();
      }
      this.finishTexture();
      gl.deleteTexture(this.textures.shade);
      this.textures.shade = t; this.shadeWidth = f.shadeWidth;
      this.invalidate();
    } catch (error) { console.warn('The sharper relief did not load:', error); }
  }

  ask(url, kind) {
    if (!this.worker) {
      this.worker = new Worker(this.workerURL);
      this.worker.onmessage = (event) => {
        const job = this.jobs.get(event.data.id);
        if (!job) return;
        this.jobs.delete(event.data.id);
        if (event.data.ok) job.resolve(event.data.out); else job.reject(new Error(event.data.error));
      };
    }
    return new Promise((resolve, reject) => { const id = ++this.jobId; this.jobs.set(id, { resolve, reject }); this.worker.postMessage({ id, url, kind }); });
  }

  async loadLand(level) {
    if (this.landAsked[level]) return;
    this.landAsked[level] = true;
    try {
      const out = await this.ask(this.dataURL + ['geo110.bin', 'geo50.bin', 'geo10.bin'][level], 'land');
      this.land[level] = new Shapes(this.gl, out.land, { fill: true });
      this.invalidate();
    } catch (error) { this.landAsked[level] = false; console.warn('Outlines did not load:', error); }
  }

  async loadWater() {
    try {
      const out = await this.ask(this.dataURL + 'waterLow.bin', 'water');
      this.lakes = new Shapes(this.gl, out.lakes, { fill: true });
      this.rivers = new Shapes(this.gl, out.rivers, { fill: false });
      this.invalidate();
    } catch (error) { console.warn('Lakes and rivers did not load:', error); }
  }

  // MARK: Layout (GlobeModel)

  resize() {
    const rect = this.container.getBoundingClientRect();
    this.size = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
    this.dpr = Math.min(window.devicePixelRatio || 1, CONFIG.mostPixelsPerPoint);
    const w = Math.round(this.size.width * this.dpr), h = Math.round(this.size.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
  }

  get baseRadius() { return Math.max(1, Math.min(this.size.width, this.size.height) / 2 - 1.5); }
  get radius() { return this.baseRadius * this.camera.zoom; }
  get centre() { return { x: this.size.width / 2 + this.offset.x, y: this.size.height / 2 + this.offset.y }; }

  static clamped(c) {
    let lon = ((c.lon + 540) % 360 + 360) % 360 - 180;
    return { lon, lat: clamp(c.lat, -CONFIG.globeMaxLatitude, CONFIG.globeMaxLatitude), zoom: clamp(c.zoom, CONFIG.globeMinZoom, CONFIG.globeMaxZoom) };
  }

  // Everything a frame is worked out from: one camera, one size.
  geometry(camera = this.camera, offset = this.offset) {
    const W = this.size.width, H = this.size.height;
    const lon0 = camera.lon * RAD, lat0 = camera.lat * RAD;
    const sinL = Math.sin(lon0), cosL = Math.cos(lon0), sinP = Math.sin(lat0), cos0 = Math.cos(lat0);
    const R = this.baseRadius * camera.zoom;
    const cx = W / 2 + offset.x, cy = H / 2 + offset.y;
    let flat = 0;
    if (this.flatReady) {
      const byZoom = eased(Math.log2(camera.zoom / CONFIG.flattenFromZoom) / Math.log2(CONFIG.flattenByZoom / CONFIG.flattenFromZoom));
      // A flat map has no pole, so the pole must be off the screen first; and the screen must stay on Apple's map, which stops at 85°.
      const reach = Math.max(cy, H - cy, 1);
      const poleAway = eased((cos0 * R / reach - 1) / 0.3);
      const onMap = 1 - eased((Math.abs(mercator(lat0)) + reach / (R * cos0) - 2.6) / 0.4);
      flat = byZoom * poleAway * onMap;
    }
    return {
      W, H, R, cx, cy, lon0, lat0, cos0, m0: mercator(lat0), flat, zoom: camera.zoom,
      right: [-sinL, cosL, 0], up: [-sinP * cosL, -sinP * sinL, cos0], out: [cos0 * cosL, cos0 * sinL, sinP],
    };
  }

  // MARK: Projection

  // Where a place is on the screen, in the container's points. `visible` is false behind the globe.
  project(lon, lat, g = this.geometry()) {
    const l = lon * RAD, p = lat * RAD, c = Math.cos(p);
    const wx = c * Math.cos(l), wy = c * Math.sin(l), wz = Math.sin(p);
    let x = g.right[0] * wx + g.right[1] * wy, y = g.up[0] * wx + g.up[1] * wy + g.up[2] * wz;
    const z = g.out[0] * wx + g.out[1] * wy + g.out[2] * wz;
    if (g.flat > 0) {
      const fx = wrapPi(l - g.lon0) * g.cos0, fy = (mercator(clamp(p, -1.5, 1.5)) - g.m0) * g.cos0;
      if (z < 0) { const len = Math.hypot(x, y) || 1; x /= len; y /= len; }
      x += (fx - x) * g.flat; y += (fy - y) * g.flat;
    }
    return { x: g.cx + x * g.R, y: g.cy - y * g.R, visible: z >= 0 };
  }

  // The place under a point of the screen, or null off the globe.
  unproject(x, y, g = this.geometry()) {
    const px = (x - g.cx) / g.R, py = (g.cy - y) / g.R;
    const globe = () => {
      const d = px * px + py * py;
      if (d > 1) return null;
      const z = Math.sqrt(1 - d);
      const wx = g.right[0] * px + g.up[0] * py + g.out[0] * z, wy = g.right[1] * px + g.up[1] * py + g.out[1] * z, wz = g.up[2] * py + g.out[2] * z;
      return { lon: Math.atan2(wy, wx) * DEG, lat: Math.asin(clamp(wz, -1, 1)) * DEG };
    };
    if (g.flat <= 0) return globe();
    const flat = { lon: (g.lon0 + px / g.cos0) * DEG, lat: unmercator(py / g.cos0 + g.m0) * DEG };
    if (g.flat >= 1) return flat;
    // In between there is no formula: step toward the point from the nearer of the two answers.
    let guess = globe() || flat;
    for (let i = 0; i < 12; i++) {
      const at = this.project(guess.lon, guess.lat, g);
      const ex = x - at.x, ey = y - at.y;
      if (Math.hypot(ex, ey) < 0.01) return guess;
      const cosLat = Math.max(0.05, Math.cos(guess.lat * RAD));
      guess = { lon: guess.lon + ex / (g.R * cosLat) * DEG, lat: clamp(guess.lat - ey / g.R * DEG, -89.5, 89.5) };
    }
    const at = this.project(guess.lon, guess.lat, g);
    return Math.hypot(x - at.x, y - at.y) < 1 ? guess : null;
  }

  // MARK: Gestures (GlobeModel)

  beginTouch() { this.touching = true; this.tween = null; this.velocity = { x: 0, y: 0 }; this.isMoving = true; this.invalidate(); }

  pan(dx, dy) {
    const degPerPoint = DEG / this.radius;
    const c = { ...this.camera };
    c.lon -= dx * degPerPoint / Math.max(0.35, Math.cos(c.lat * RAD));
    c.lat += dy * degPerPoint;
    this.camera = Globe.clamped(c);
    this.invalidate();
  }

  endTouch(velocityX = 0, velocityY = 0) {
    this.touching = false;
    const degPerPoint = DEG / this.radius;
    this.velocity = { x: -velocityX * degPerPoint / Math.max(0.35, Math.cos(this.camera.lat * RAD)), y: velocityY * degPerPoint };
    if (Math.hypot(this.velocity.x, this.velocity.y) < CONFIG.globeGlideStartDegreesPerSecond / this.camera.zoom) this.velocity = { x: 0, y: 0 };
    this.settleIfIdle();
    this.invalidate();
  }

  // Zooms about a point of the screen: the place under it stays under it.
  pinch(scale, x, y) {
    const anchor = x === undefined ? null : this.unproject(x, y);
    this.camera = Globe.clamped({ ...this.camera, zoom: this.camera.zoom * scale });
    if (anchor) {
      for (let i = 0; i < 5; i++) {
        const now = this.project(anchor.lon, anchor.lat);
        const gx = x - now.x, gy = y - now.y;
        if (!now.visible || Math.hypot(gx, gy) <= 0.02) break;
        this.pan(gx, gy);
      }
    }
    this.invalidate();
  }

  zoomBy(factor, reduceMotion = false) { this.fly({ ...this.camera, zoom: this.camera.zoom * factor }, { duration: reduceMotion ? 0 : CONFIG.durationBase }); }

  fly(target, { offset, duration = CONFIG.durationSlow } = {}) {
    const to = Globe.clamped(target);
    this.velocity = { x: 0, y: 0 };
    if (!(duration > 0)) {
      this.tween = null; this.camera = to; if (offset) this.offset = { ...offset };
      this.settleIfIdle(); this.invalidate();
      return;
    }
    this.tween = { from: { ...this.camera }, to, fromOffset: { ...this.offset }, toOffset: offset ? { ...offset } : { ...this.offset }, start: performance.now() / 1000, duration };
    this.isMoving = true;
    this.invalidate();
  }

  jump(target, offset) { this.fly(target, { offset, duration: 0 }); }

  settleIfIdle() {
    if (!this.touching && !this.tween && this.velocity.x === 0 && this.velocity.y === 0 && this.isMoving) {
      this.isMoving = false;
      if (this.onSettle) this.onSettle(this);
    }
  }

  tick(now) {
    const dt = Math.min(0.05, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    const t = this.tween;
    if (t) {
      const progress = (now - t.start) / t.duration, e = atlasCurve(progress);
      let dLon = t.to.lon - t.from.lon;
      if (dLon > 180) dLon -= 360; else if (dLon < -180) dLon += 360;
      this.camera = Globe.clamped({ lon: t.from.lon + dLon * e, lat: t.from.lat + (t.to.lat - t.from.lat) * e, zoom: t.from.zoom * Math.pow(t.to.zoom / t.from.zoom, e) });
      this.offset = { x: t.fromOffset.x + (t.toOffset.x - t.fromOffset.x) * e, y: t.fromOffset.y + (t.toOffset.y - t.fromOffset.y) * e };
      if (progress >= 1) { this.tween = null; this.camera = t.to; this.offset = t.toOffset; }
    } else if (this.velocity.x !== 0 || this.velocity.y !== 0) {
      this.camera = Globe.clamped({ ...this.camera, lon: this.camera.lon + this.velocity.x * dt, lat: this.camera.lat + this.velocity.y * dt });
      const decay = Math.exp(-dt / (CONFIG.globeMomentumSeconds / 4.5));
      this.velocity = { x: this.velocity.x * decay, y: this.velocity.y * decay };
      if (Math.hypot(this.velocity.x, this.velocity.y) < CONFIG.globeGlideStopDegreesPerSecond / this.camera.zoom) this.velocity = { x: 0, y: 0 };
    }
    this.settleIfIdle();
  }

  get needsTicks() { return !!this.tween || this.velocity.x !== 0 || this.velocity.y !== 0; }

  invalidate() {
    if (this.raf) return;
    this.raf = requestAnimationFrame((ms) => {
      this.raf = 0;
      const now = ms / 1000;
      if (!this.lastTick) this.lastTick = now;
      const wasMoving = this.isMoving;
      this.tick(performance.now() / 1000);
      this.draw();
      if (this.onFrame) this.onFrame(this);
      if (this.needsTicks || (wasMoving && !this.isMoving)) this.invalidate();
    });
  }

  // MARK: Reveal framing (GlobeModel.cameraFraming, revealFraming)

  static distanceDegrees(a, b) {
    const p1 = a.lat * RAD, p2 = b.lat * RAD, dl = (b.lon - a.lon) * RAD;
    const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * Math.asin(Math.min(1, Math.sqrt(h))) * DEG;
  }

  // Geo.greatCircle(from:to:steps:)
  static greatCircle(a, b, steps) {
    const v = (p) => { const c = Math.cos(p.lat * RAD); return [c * Math.cos(p.lon * RAD), c * Math.sin(p.lon * RAD), Math.sin(p.lat * RAD)]; };
    const u = v(a), w = v(b);
    const cross = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const omega = Math.atan2(Math.hypot(...cross), u[0] * w[0] + u[1] * w[1] + u[2] * w[2]);
    if (!(omega > 1e-9) || steps <= 0) return [a, b];
    const out = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, s1 = Math.sin((1 - t) * omega) / Math.sin(omega), s2 = Math.sin(t * omega) / Math.sin(omega);
      const x = s1 * u[0] + s2 * w[0], y = s1 * u[1] + s2 * w[1], z = s1 * u[2] + s2 * w[2], n = Math.hypot(x, y, z);
      out.push({ lon: Math.atan2(y, x) * DEG, lat: Math.asin(clamp(z / n, -1, 1)) * DEG });
    }
    return out;
  }

  static cameraFraming(a, b, { minSpanDegrees = 0, maxZoom = 40 } = {}) {
    const apart = Globe.distanceDegrees(a, b);
    const fraction = apart <= 150 ? 0.5 : 1 - 65 / apart;
    const path = Globe.greatCircle(a, b, 100);
    const mid = path[Math.min(path.length - 1, Math.round(fraction * 100))];
    const span = Math.max(apart, minSpanDegrees, 0.01);
    return Globe.clamped({ lon: mid.lon, lat: mid.lat, zoom: Math.min(maxZoom, Math.max(CONFIG.globeMinZoom, 34 / span)) });
  }

  // The camera that keeps the guess and the answer inside `clear`, the part of the map nothing covers.
  revealFraming(guess, answer, clear, { minSpanDegrees = 0, roomSide = 36, roomTop = 52, roomBottom = 60, maxZoom = 40 } = {}) {
    const offset = { x: clear.x + clear.width / 2 - this.size.width / 2, y: clear.y + clear.height / 2 - this.size.height / 2 };
    const side = Math.min(roomSide, clear.width / 4), top = Math.min(roomTop, clear.height / 4), bottom = Math.min(roomBottom, clear.height / 4);
    const room = { x0: clear.x + side, y0: clear.y + top, x1: clear.x + clear.width - side, y1: clear.y + clear.height - bottom };
    const fits = (camera, points) => {
      // Judged on the globe itself: whether the map will lie flat at that zoom is not known until it gets there.
      const wasReady = this.flatReady; this.flatReady = false;
      const g = this.geometry(camera, offset);
      this.flatReady = wasReady;
      return points.every((p) => { const s = this.project(p.lon, p.lat, g); return s.visible && s.x >= room.x0 && s.x <= room.x1 && s.y >= room.y0 && s.y <= room.y1; });
    };
    const first = Globe.cameraFraming(guess, answer, { minSpanDegrees, maxZoom });
    let zoom = first.zoom;
    for (;;) {
      const camera = Globe.clamped({ lon: first.lon, lat: first.lat, zoom });
      if (fits(camera, [guess, answer])) return { camera, offset };
      if (zoom <= CONFIG.globeMinZoom) break;
      zoom = Math.max(CONFIG.globeMinZoom, zoom * 0.85);
    }
    const path = Globe.greatCircle(guess, answer, 100);
    for (let step = 50; step <= 100; step += 5) {
      const mid = path[Math.min(path.length - 1, step)];
      const camera = Globe.clamped({ lon: mid.lon, lat: mid.lat, zoom: CONFIG.globeMinZoom });
      if (fits(camera, [answer])) return { camera, offset };
    }
    return { camera: Globe.clamped({ lon: answer.lon, lat: answer.lat, zoom: CONFIG.globeMinZoom }), offset };
  }

  // MARK: Which country

  // The country a point is in (GeoAtlas.country(at:)), from the finest outlines loaded so far; null at sea.
  countryAt(lon, lat) {
    const shapes = this.land[2] || this.land[1] || this.land[0];
    if (!shapes) return null;
    const d = shapes.d;
    for (const shape of d.shapes) {
      if (lon < shape.box[0] || lon > shape.box[2] || lat < shape.box[1] || lat > shape.box[3]) continue;
      let inside = false;
      for (let r = shape.firstRing; r < shape.firstRing + shape.ringCount; r++) {
        for (let i = d.ringStart[r], j = d.ringStart[r + 1] - 1; i < d.ringStart[r + 1]; j = i++) {
          const xi = d.lonlat[i * 2], yi = d.lonlat[i * 2 + 1], xj = d.lonlat[j * 2], yj = d.lonlat[j * 2 + 1];
          if ((yi > lat) !== (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
        }
      }
      if (inside) return shape.id;
    }
    return null;
  }

  // MARK: Drawing

  buildGrid() {
    const gl = this.gl, columns = 128, rows = 96;
    this.grid = { columns, rows, data: new Float32Array((columns + 1) * (rows + 1) * 7), buffer: gl.createBuffer(), vao: gl.createVertexArray(), key: '' };
    const index = new Uint16Array(columns * rows * 6);
    let t = 0;
    for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
      const a = j * (columns + 1) + i, b = a + 1, c = a + columns + 1, d = c + 1;
      index[t++] = a; index[t++] = c; index[t++] = b; index[t++] = b; index[t++] = c; index[t++] = d;
    }
    gl.bindVertexArray(this.grid.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.grid.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.grid.data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 28, 20);
    const elements = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, elements);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
    this.grid.count = index.length;
    gl.bindVertexArray(null);
  }

  buildRim() {
    const gl = this.gl, steps = 256, data = new Float32Array((steps + 1) * 4);
    for (let i = 0; i <= steps; i++) { data[i * 4] = i / steps; data[i * 4 + 1] = -1; data[i * 4 + 2] = i / steps; data[i * 4 + 3] = 1; }
    this.rim = { vao: gl.createVertexArray(), count: (steps + 1) * 2 };
    gl.bindVertexArray(this.rim.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  // The part of the world the screen shows, as a cap round the centre (radians) and as a box of longitude and latitude.
  viewExtent(g) {
    const corner = Math.max(Math.hypot(g.cx, g.cy), Math.hypot(g.W - g.cx, g.cy), Math.hypot(g.cx, g.H - g.cy), Math.hypot(g.W - g.cx, g.H - g.cy));
    const whole = { angle: Math.PI / 2, dLon: Math.PI, south: -Math.PI / 2, north: Math.PI / 2 };
    if (g.flat <= 0 && corner >= g.R * 0.985) return whole;
    let angle = 0, dLon = 0, south = g.lat0, north = g.lat0;
    const samples = 6;
    for (let i = 0; i < samples * 4; i++) {
      const side = Math.floor(i / samples), f = (i % samples) / samples;
      const x = side === 0 ? f * g.W : side === 1 ? g.W : side === 2 ? (1 - f) * g.W : 0;
      const y = side === 0 ? 0 : side === 1 ? f * g.H : side === 2 ? g.H : (1 - f) * g.H;
      const p = this.unproject(x, y, g);
      if (!p) return whole;
      const lat = p.lat * RAD, dl = Math.abs(wrapPi(p.lon * RAD - g.lon0));
      angle = Math.max(angle, Globe.distanceDegrees({ lon: g.lon0 * DEG, lat: g.lat0 * DEG }, p) * RAD);
      dLon = Math.max(dLon, dl); south = Math.min(south, lat); north = Math.max(north, lat);
    }
    // A pole on screen: every longitude is in view.
    for (const pole of [90, -90]) {
      const s = this.project(0, pole, g);
      if (g.flat < 1 && s.visible && s.x >= 0 && s.x <= g.W && s.y >= 0 && s.y <= g.H) return whole;
    }
    const pad = 0.12;
    const height = north - south;
    return { angle: Math.min(Math.PI / 2, angle * (1 + pad)), dLon: Math.min(Math.PI, dLon * (1 + pad) + 1e-4),
             south: Math.max(-Math.PI / 2, south - height * pad - 1e-4), north: Math.min(Math.PI / 2, north + height * pad + 1e-4) };
  }

  fillGrid(g, extent) {
    const grid = this.grid, key = [g.lon0, extent.dLon, extent.south, extent.north].join();
    if (key === grid.key) return;
    grid.key = key;
    const { columns, rows, data } = grid;
    const most = 89.99 * RAD;
    const sinLon = new Float64Array(columns + 1), cosLon = new Float64Array(columns + 1), dLon = new Float64Array(columns + 1);
    for (let i = 0; i <= columns; i++) { dLon[i] = (i / columns * 2 - 1) * extent.dLon; sinLon[i] = Math.sin(g.lon0 + dLon[i]); cosLon[i] = Math.cos(g.lon0 + dLon[i]); }
    let o = 0;
    for (let j = 0; j <= rows; j++) {
      const lat = clamp(extent.south + (extent.north - extent.south) * j / rows, -most, most);
      const s = Math.sin(lat), c = Math.cos(lat), m = mercator(lat), latDeg = lat * DEG;
      for (let i = 0; i <= columns; i++) {
        data[o++] = c * cosLon[i]; data[o++] = c * sinLon[i]; data[o++] = s;
        data[o++] = dLon[i]; data[o++] = m;
        data[o++] = (g.lon0 + dLon[i]) * DEG; data[o++] = latDeg;
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, grid.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
  }

  // ReliefTexture.level(radiansPerPixel:): which smaller copy of a picture to read, so it is neither blurred nor speckled.
  static lod(radiansPerPixel, width) {
    const texelsPerPixel = radiansPerPixel * width / TAU;
    const n = Math.floor(Math.log2(Math.max(1, texelsPerPixel)) + 0.35);
    return clamp(n, 0, Math.max(0, Math.round(Math.log2(width / 256))));
  }

  setPlace(prog, g, k) {
    const gl = this.gl, u = prog.u;
    gl.useProgram(prog.p);
    if (u.uRot) gl.uniformMatrix3fv(u.uRot, false, [g.right[0], g.up[0], g.out[0], g.right[1], g.up[1], g.out[1], g.right[2], g.up[2], g.out[2]]);
    gl.uniform2f(u.uCentre, g.cx * k, g.cy * k);
    gl.uniform2f(u.uView, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.uR, g.R * k);
    if (u.uFlat) gl.uniform1f(u.uFlat, g.flat);
    if (u.uLon0) gl.uniform1f(u.uLon0, g.lon0);
    if (u.uM0) gl.uniform1f(u.uM0, g.m0);
    if (u.uCos0) gl.uniform1f(u.uCos0, g.cos0);
    if (u.uOut) gl.uniform3f(u.uOut, g.out[0], g.out[1], g.out[2]);
    if (u.uWideShift) gl.uniform1f(u.uWideShift, 0);
    if (u.uOnlyWide) gl.uniform1f(u.uOnlyWide, 0);
    if (u.uRings) gl.uniform1i(u.uRings, 3);
  }

  // A ring a whole world wide (Antarctica) runs off one edge of a flat map: a second copy, a turn away, fills the other side.
  twice(prog, g, shapes, draw) {
    draw();
    if (g.flat > 0 && shapes.hasWide) {
      const gl = this.gl;
      gl.uniform1f(prog.u.uWideShift, g.lon0 > 0 ? TAU : -TAU);
      gl.uniform1f(prog.u.uOnlyWide, 1);
      draw();
      gl.uniform1f(prog.u.uWideShift, 0);
      gl.uniform1f(prog.u.uOnlyWide, 0);
    }
  }

  draw() {
    const gl = this.gl;
    if (!this.relief || !this.textures.shade) return;
    this.resize();
    const g = this.geometry();
    const k = this.canvas.width / g.W;          // device pixels a point
    const zoom = g.zoom;
    this.flat = g.flat;
    this.shown = this.imageryFade * satelliteOpacity(zoom) * eased((g.flat - 0.97) / 0.03);
    const shown = this.shown;

    // Outlines: coarse while moving zoomed out, the finest when still and close (GlobeModel.frame).
    let level = this.isMoving ? (zoom < CONFIG.lodMovingMediumZoom ? 0 : zoom < CONFIG.lodMovingFineZoom ? 1 : 2) : (zoom < CONFIG.lodStillFineZoom ? 1 : 2);
    if (zoom >= CONFIG.lodStillFineZoom * 0.7) this.loadLand(2);
    if (zoom >= CONFIG.sharpShadeFromZoom) this.loadSharpShade();
    while (level > 0 && !this.land[level]) level--;
    const land = this.land[level] || this.land.find(Boolean);
    const extent = this.viewExtent(g);
    this.fillGrid(g, extent);

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.stencilMask(0xFF);
    gl.clearColor(0, 0, 0, 0); gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const P = this.programs;

    const stencilFill = (shapes, rank) => {
      shapes.select(g.out, extent.angle);
      gl.colorMask(false, false, false, false);
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.ALWAYS, 0, 0xFF);
      // Counting up for one way round and down for the other leaves a hole a hole and an overlap land.
      gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
      gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
      this.setPlace(P.fill, g, k);
      shapes.bindTable(3);
      this.twice(P.fill, g, shapes, () => shapes.drawFill(rank));
      gl.colorMask(true, true, true, true);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    };

    // Sea, then land where the countries' outlines say there is land.
    if (land) stencilFill(land);
    const radiansPerPixel = 1 / (g.R * k);
    gl.bindVertexArray(this.grid.vao);
    if (land) { gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.EQUAL, 0, 0xFF); } else gl.disable(gl.STENCIL_TEST);
    this.setPlace(P.sea, g, k);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures.sea);
    gl.uniform1i(P.sea.u.uSea, 0);
    gl.uniform1f(P.sea.u.uSeaLod, Globe.lod(radiansPerPixel, this.relief.seaWidth));
    gl.uniform1f(P.sea.u.uAlpha, 1 - shown);
    const step = (CONFIG.gridSteps.find(([below]) => zoom < below) || [0, CONFIG.gridFinestDegrees])[1];
    gl.uniform1f(P.sea.u.uGridStep, step);
    gl.uniform1f(P.sea.u.uGridMostLat, step >= 30 ? 60 : 80);
    gl.uniform1f(P.sea.u.uGridHalf, 0.35 * k);
    gl.uniform4f(P.sea.u.uGrid, ...rgb(CONFIG.card), 0.18);
    gl.drawElements(gl.TRIANGLES, this.grid.count, gl.UNSIGNED_SHORT, 0);
    if (land) {
      gl.stencilFunc(gl.NOTEQUAL, 0, 0xFF);
      this.setPlace(P.land, g, k);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.textures.shade);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.textures.tint);
      gl.uniform1i(P.land.u.uShade, 0); gl.uniform1i(P.land.u.uTint, 1);
      gl.uniform1f(P.land.u.uShadeLod, Globe.lod(radiansPerPixel, this.shadeWidth));
      gl.uniform1f(P.land.u.uTintLod, Globe.lod(radiansPerPixel, this.relief.tintWidth));
      gl.uniform1f(P.land.u.uNeutral, this.relief.neutral);
      gl.uniform1f(P.land.u.uAlpha, 1 - shown);
      gl.bindVertexArray(this.grid.vao);
      gl.drawElements(gl.TRIANGLES, this.grid.count, gl.UNSIGNED_SHORT, 0);
    }

    // Lakes: drawn water, which gives way to the real lakes as the imagery comes in.
    const doublings = Math.log2(Math.max(1, zoom));
    if (this.lakes && shown < 1) {
      gl.clear(gl.STENCIL_BUFFER_BIT);
      stencilFill(this.lakes, Math.floor(CONFIG.lakeBaseRank + CONFIG.waterRanksPerZoomDoubling * doublings));
      gl.stencilFunc(gl.NOTEQUAL, 0, 0xFF);
      gl.useProgram(P.cover.p);
      const a = 1 - shown, c = rgb(CONFIG.mapWater);
      gl.uniform4f(P.cover.u.uColour, c[0] * a, c[1] * a, c[2] * a, a);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.STENCIL_TEST);

    const stroke = (shapes, width, colour, opacity, rank, fromRank) => {
      this.setPlace(P.line, g, k);
      shapes.bindTable(3);
      gl.uniform1f(P.line.u.uHalfWidth, width * k / 2);
      gl.uniform4f(P.line.u.uColour, colour[0] * opacity, colour[1] * opacity, colour[2] * opacity, opacity);
      this.twice(P.line, g, shapes, () => shapes.drawLines(rank, fromRank));
    };

    if (this.showsRivers && this.rivers && shown < 1) {
      this.rivers.select(g.out, extent.angle);
      const rank = Math.floor(CONFIG.riverBaseRank + CONFIG.waterRanksPerZoomDoubling * doublings);
      if (rank > CONFIG.majorRiverRank) stroke(this.rivers, CONFIG.minorRiverWidth, rgb(CONFIG.mapWater), 1 - shown, rank, CONFIG.majorRiverRank);
      stroke(this.rivers, CONFIG.majorRiverWidth, rgb(CONFIG.mapWater), 1 - shown, Math.min(rank, CONFIG.majorRiverRank));
    }

    // Borders: thin ink, a little heavier close in; over the imagery a paper line goes under the ink.
    if (land) {
      const close = clamp((zoom - CONFIG.borderHeavierFromZoom) / (CONFIG.borderHeaviestByZoom - CONFIG.borderHeavierFromZoom), 0, 1);
      const width = CONFIG.reliefBorderWidth + (CONFIG.borderWidthZoomed - CONFIG.reliefBorderWidth) * close;
      const opacity = CONFIG.reliefBorderOpacity + (CONFIG.borderOpacityZoomed - CONFIG.reliefBorderOpacity) * close;
      if (shown > 0) stroke(land, width + CONFIG.satelliteBorderHaloExtraWidth, rgb(CONFIG.card), CONFIG.satelliteBorderHaloOpacity * shown);
      stroke(land, width, rgb(CONFIG.ink), opacity);
    }

    // The globe's edge.
    if (g.flat < 1) {
      const prog = P.rim, a = 1 - g.flat, c = rgb(CONFIG.ink);
      gl.useProgram(prog.p);
      gl.uniform2f(prog.u.uCentre, g.cx * k, g.cy * k);
      gl.uniform2f(prog.u.uView, this.canvas.width, this.canvas.height);
      gl.uniform1f(prog.u.uR, g.R * k);
      gl.uniform1f(prog.u.uHalfWidth, 0.75 * k);
      gl.uniform4f(prog.u.uColour, c[0] * a, c[1] * a, c[2] * a, a);
      gl.bindVertexArray(this.rim.vao);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, this.rim.count);
    }
    gl.bindVertexArray(null);
    this.level = level;
  }
}
