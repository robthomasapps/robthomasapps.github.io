// Reads the app's own map files (PointB/Resources/Geo, built by data-pipeline) off the main thread and lays them
// out for drawing. The layouts are GeoAtlas.swift's:
//   geoNN.bin   "PBG1", u16 shapes; a shape: 3-byte id, u8 flags (1 playable, 2 tiny), u8 colour, f32 lon, f32 lat,
//               f32 area, u16 rings; a ring: u32 points, then f32 lon, f32 lat for each (the first point is repeated last).
//   water*.bin  "PBW1", u32 lakes; a lake: u8 rank, u16 rings, rings as above; then u32 rivers; a river: u8 rank and one
//               open line. Both lists run from the most important rank to the least.
'use strict';

const RAD = Math.PI / 180;
const TABLE_WIDTH = 512;          // the ring table is a picture this wide, two texels a ring

self.onmessage = async (event) => {
  const { id, url, kind } = event.data;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    const buffer = unpack(await response.arrayBuffer());
    const out = kind === 'water' ? water(buffer) : countries(buffer);
    const transfer = [];
    for (const part of Object.values(out)) {
      for (const value of Object.values(part)) if (value && value.buffer instanceof ArrayBuffer) transfer.push(value.buffer);
    }
    self.postMessage({ id, ok: true, out }, transfer);
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message || error) });
  }
};

// The files are sent packed (data-pipeline/web-round.py, pack_shapes): "PBQ1", the file's own tag, the steps to a
// degree and the size it unpacks to; then the app's layout with each run of points as a first point (two i32, in
// steps) and each later one as its step from the point before (two zigzag varints). Unpacked here into the app's own
// layout, so everything below reads the same file the app does.
function unpack(buffer) {
  const view = new DataView(buffer);
  if (tag(view) !== 'PBQ1') return buffer;
  const bytes = new Uint8Array(buffer);
  const kind = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  const steps = view.getUint32(8, true), size = view.getUint32(12, true);
  const out = new DataView(new ArrayBuffer(size)), outBytes = new Uint8Array(out.buffer);
  let i = 16, o = 4;
  outBytes.set(bytes.subarray(4, 8), 0);
  const copy = (n) => { outBytes.set(bytes.subarray(i, i + n), o); i += n; o += n; };
  const step = () => {
    let value = 0, shift = 0, byte;
    do { byte = bytes[i++]; value |= (byte & 0x7f) << shift; shift += 7; } while (byte & 0x80);
    return (value >>> 1) ^ -(value & 1);
  };
  const run = () => {
    const count = view.getUint32(i, true); copy(4);
    if (!count) return;
    let x = view.getInt32(i, true), y = view.getInt32(i + 4, true); i += 8;
    for (let k = 0; k < count; k++) {
      if (k) { x += step(); y += step(); }
      out.setFloat32(o, x / steps, true); out.setFloat32(o + 4, y / steps, true); o += 8;
    }
  };
  if (kind === 'PBG1') {
    const shapes = view.getUint16(i, true); copy(2);
    for (let s = 0; s < shapes; s++) {
      copy(17);
      const rings = view.getUint16(i, true); copy(2);
      for (let r = 0; r < rings; r++) run();
    }
  } else if (kind === 'PBW1') {
    const lakes = view.getUint32(i, true); copy(4);
    for (let l = 0; l < lakes; l++) {
      copy(1);
      const rings = view.getUint16(i, true); copy(2);
      for (let r = 0; r < rings; r++) run();
    }
    const rivers = view.getUint32(i, true); copy(4);
    for (let r = 0; r < rivers; r++) { copy(1); run(); }
  } else throw new Error('a packed file of a kind this page does not know');
  if (i !== bytes.length || o !== size) throw new Error('a packed file that does not unpack to its size');
  return out.buffer;
}

function countries(buffer) {
  const view = new DataView(buffer);
  if (tag(view) !== 'PBG1') throw new Error('not a PBG1 file');
  let o = 4;
  const count = view.getUint16(o, true); o += 2;
  const shapes = [], rings = [];
  for (let i = 0; i < count; i++) {
    const id = String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2)); o += 3;
    const flags = view.getUint8(o++), colour = view.getUint8(o++);
    const lon = view.getFloat32(o, true), lat = view.getFloat32(o + 4, true); o += 12;
    const ringCount = view.getUint16(o, true); o += 2;
    shapes.push({ id, flags, colour, lon, lat, firstRing: rings.length, ringCount });
    for (let r = 0; r < ringCount; r++) {
      const points = view.getUint32(o, true); o += 4;
      rings.push({ at: o, points, rank: 0 });
      o += points * 8;
    }
  }
  const land = lay(view, rings, { closed: true, once: true });
  for (const shape of shapes) {
    let minLon = 180, maxLon = -180, minLat = 90, maxLat = -90;
    for (let r = shape.firstRing; r < shape.firstRing + shape.ringCount; r++) {
      for (let i = land.ringStart[r]; i < land.ringStart[r + 1]; i++) {
        const x = land.lonlat[i * 2], y = land.lonlat[i * 2 + 1];
        if (x < minLon) minLon = x; if (x > maxLon) maxLon = x; if (y < minLat) minLat = y; if (y > maxLat) maxLat = y;
      }
    }
    shape.box = [minLon, minLat, maxLon, maxLat];
  }
  land.shapes = shapes;
  return { land };
}

function water(buffer) {
  const view = new DataView(buffer);
  if (tag(view) !== 'PBW1') throw new Error('not a PBW1 file');
  let o = 4;
  const lakeRings = [], riverLines = [];
  const lakes = view.getUint32(o, true); o += 4;
  for (let i = 0; i < lakes; i++) {
    const rank = view.getUint8(o++);
    const ringCount = view.getUint16(o, true); o += 2;
    for (let r = 0; r < ringCount; r++) {
      const points = view.getUint32(o, true); o += 4;
      lakeRings.push({ at: o, points, rank });
      o += points * 8;
    }
  }
  const rivers = view.getUint32(o, true); o += 4;
  for (let i = 0; i < rivers; i++) {
    const rank = view.getUint8(o++);
    const points = view.getUint32(o, true); o += 4;
    riverLines.push({ at: o, points, rank });
    o += points * 8;
  }
  return { lakes: lay(view, lakeRings, { closed: true, once: false }), rivers: lay(view, riverLines, { closed: false, once: false }) };
}

function tag(view) {
  return String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
}

// One record a point: the point on the unit sphere (x, y, z), its longitude in radians and its Web Mercator height.
// `once`: a border two countries share is in both their rings; only the first copy is marked to be drawn.
function lay(view, rings, { closed, once }) {
  let total = 0, triangles = 0;
  for (const ring of rings) { total += ring.points; if (closed && ring.points >= 4) triangles += ring.points - 3; }
  const vert = new Float32Array(total * 5), lonlat = new Float32Array(total * 2);
  const ringOf = new Uint16Array(total), flag = new Uint8Array(total);
  const index = new Uint32Array(triangles * 3);
  const ringStart = new Uint32Array(rings.length + 1), indexStart = new Uint32Array(rings.length + 1);
  const ringRank = new Uint8Array(rings.length), cap = new Float32Array(rings.length * 4);
  const tableHeight = Math.max(1, Math.ceil(rings.length * 2 / TABLE_WIDTH));
  const table = new Float32Array(TABLE_WIDTH * tableHeight * 4);

  let p = 0, t = 0;
  rings.forEach((ring, r) => {
    ringStart[r] = p; indexStart[r] = t; ringRank[r] = ring.rank;
    let sx = 0, sy = 0, sz = 0, minLon = Infinity, maxLon = -Infinity;
    for (let i = 0; i < ring.points; i++, p++) {
      const rawLon = view.getFloat32(ring.at + i * 8, true), rawLat = view.getFloat32(ring.at + i * 8 + 4, true);
      lonlat[p * 2] = rawLon; lonlat[p * 2 + 1] = rawLat;
      // Kept a hair inside the date line and the poles, where a longitude's sign and a Mercator height stop meaning anything.
      const lon = Math.max(-179.9995, Math.min(179.9995, rawLon)) * RAD, lat = Math.max(-89.9, Math.min(89.9, rawLat)) * RAD;
      const c = Math.cos(lat);
      const x = c * Math.cos(lon), y = c * Math.sin(lon), z = Math.sin(lat);
      vert[p * 5] = x; vert[p * 5 + 1] = y; vert[p * 5 + 2] = z; vert[p * 5 + 3] = lon; vert[p * 5 + 4] = Math.log(Math.tan(Math.PI / 4 + lat / 2));
      ringOf[p] = r;
      sx += x; sy += y; sz += z;
      if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
      if (i > 0) {
        const lastLon = lonlat[p * 2 - 2], lastLat = lonlat[p * 2 - 1];
        // Rings are cut at the date line and Antarctica is closed along the pole: those edges are not borders.
        const seam = (Math.abs(lastLon) > 179.99 && Math.abs(rawLon) > 179.99) || (lastLat < -89.9 && rawLat < -89.9);
        flag[p - 1] = seam ? 0 : 1;
      }
    }
    const start = ringStart[r], n = closed ? ring.points - 1 : ring.points;
    if (closed && n >= 3) {
      for (let k = 1; k < n - 1; k++) { index[t++] = start; index[t++] = start + k; index[t++] = start + k + 1; }
    }
    // The smallest cap that holds the ring: what lets a ring wholly behind the globe, or far off screen, be skipped.
    const length = Math.hypot(sx, sy, sz);
    let angle = Math.PI, cx = 0, cy = 0, cz = 1;
    if (length > 1e-6 * ring.points) {
      cx = sx / length; cy = sy / length; cz = sz / length;
      let least = 1;
      for (let i = start; i < p; i++) {
        const d = vert[i * 5] * cx + vert[i * 5 + 1] * cy + vert[i * 5 + 2] * cz;
        if (d < least) least = d;
      }
      angle = Math.acos(Math.max(-1, Math.min(1, least)));
    }
    cap[r * 4] = cx; cap[r * 4 + 1] = cy; cap[r * 4 + 2] = cz; cap[r * 4 + 3] = angle;
    const wide = maxLon - minLon > Math.PI;
    table.set([cx, cy, cz, angle >= 1.5 ? 2 : Math.sin(angle), (minLon + maxLon) / 2, wide ? 1 : 0, 0, 0], r * 8);
  });
  ringStart[rings.length] = p; indexStart[rings.length] = t;
  if (once) drawOnce(lonlat, flag, total);
  return { vert, lonlat, ringOf, flag, index, ringStart, indexStart, ringRank, cap, table, tableHeight, ringCount: rings.length };
}

// Clears the mark on the second copy of every edge that appears twice (a to b in one ring, b to a in its neighbour's).
function drawOnce(lonlat, flag, total) {
  const bits = new Uint32Array(lonlat.buffer, lonlat.byteOffset, total * 2);
  let size = 1024;
  while (size < total * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1), mask = size - 1;
  for (let i = 0; i + 1 < total; i++) {
    if (!flag[i]) continue;
    let a = i, b = i + 1;
    if (bits[a * 2] > bits[b * 2] || (bits[a * 2] === bits[b * 2] && bits[a * 2 + 1] > bits[b * 2 + 1])) { a = i + 1; b = i; }
    const k0 = bits[a * 2], k1 = bits[a * 2 + 1], k2 = bits[b * 2], k3 = bits[b * 2 + 1];
    let h = (Math.imul(k0, 0x9E3779B1) ^ Math.imul(k1, 0x85EBCA6B) ^ Math.imul(k2, 0xC2B2AE35) ^ Math.imul(k3, 0x27D4EB2F)) >>> 0;
    h = (h ^ (h >>> 15)) & mask;
    for (;;) {
      const other = slots[h];
      if (other < 0) { slots[h] = i; break; }
      let oa = other, ob = other + 1;
      if (bits[oa * 2] > bits[ob * 2] || (bits[oa * 2] === bits[ob * 2] && bits[oa * 2 + 1] > bits[ob * 2 + 1])) { oa = other + 1; ob = other; }
      if (bits[oa * 2] === k0 && bits[oa * 2 + 1] === k1 && bits[ob * 2] === k2 && bits[ob * 2 + 1] === k3) { flag[i] = 0; break; }
      h = (h + 1) & mask;
    }
  }
}
