'use strict';

// A Source engine map (.bsp: Team Fortress 2, Counter-Strike: Source, Half-Life 2) as a World editor level:
// its brushwork, displacements, brush entities, overlays, info decals and sprites, with the map's own packed
// textures (the stock ones of the game it is for, not in the file, get the map's own colour for them). Tool faces are
// left out (sky and clip brushes: invisible walls). Its teleports become Teleport Markers' coins.

const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { writePng, colorBlock, alphaBlock } = require('./texture-image');

const MAX_MODELS = 16, MAX_PARTS = 32, MAX_TRIANGLES = 100000; // a level's (world-model.js)
const SCALE = 2; // map units to the game's (Mario is about twice a Source player's size in them)

// ---- LZMA (Valve's compressed lumps, and pak files' LZMA entries): the plain LZMA1 decoder (LzmaSpec.cpp)
function lzmaDecode(props, input, outSize) {
  let d = props[0];
  const lc = d % 9; d = (d / 9) | 0;
  const lp = d % 5, pb = (d / 5) | 0;
  const out = new Uint8Array(outSize);
  let inPos = 0, range = 0xFFFFFFFF, code = 0;
  const next = () => (inPos < input.length ? input[inPos++] : 0);
  next();
  for (let i = 0; i < 4; i++) code = ((code << 8) | next()) >>> 0;
  const probs = n => new Uint16Array(n).fill(1024);
  const bit = (p, i) => {
    const bound = (range >>> 11) * p[i];
    let b;
    if (code < bound) { range = bound; p[i] += (2048 - p[i]) >> 5; b = 0; }
    else { range -= bound; code -= bound; p[i] -= p[i] >> 5; b = 1; }
    if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | next()) >>> 0; }
    return b;
  };
  const direct = n => {
    let r = 0;
    for (let i = 0; i < n; i++) {
      range >>>= 1;
      let b = 0;
      if (code >= range) { code -= range; b = 1; }
      r = ((r << 1) | b) >>> 0;
      if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | next()) >>> 0; }
    }
    return r;
  };
  const tree = (p, base, n) => { let m = 1; for (let i = 0; i < n; i++) m = (m << 1) | bit(p, base + m); return m - (1 << n); };
  const reverse = (p, base, n) => { let m = 1, s = 0; for (let i = 0; i < n; i++) { const b = bit(p, base + m); m = (m << 1) | b; s |= b << i; } return s; };
  const lenCoder = () => ({ choice: probs(2), low: probs(16 << 3), mid: probs(16 << 3), high: probs(256) });
  const lenDecode = (L, posState) => {
    if (!bit(L.choice, 0)) return tree(L.low, posState << 3, 3);
    if (!bit(L.choice, 1)) return 8 + tree(L.mid, posState << 3, 3);
    return 16 + tree(L.high, 0, 8);
  };
  const literal = probs(0x300 << (lc + lp)), isMatch = probs(192), isRep = probs(12), isRepG0 = probs(12),
    isRepG1 = probs(12), isRepG2 = probs(12), isRep0Long = probs(192), posSlot = probs(256), posDec = probs(115),
    align = probs(16), len = lenCoder(), repLen = lenCoder();
  let state = 0, rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0, pos = 0;
  while (pos < outSize) {
    const posState = pos & ((1 << pb) - 1);
    if (!bit(isMatch, (state << 4) + posState)) {
      const prev = pos ? out[pos - 1] : 0;
      const base = 0x300 * (((pos & ((1 << lp) - 1)) << lc) + (prev >> (8 - lc)));
      let s = 1;
      if (state >= 7) {
        let match = out[pos - rep0 - 1];
        do {
          const mb = (match >> 7) & 1; match <<= 1;
          const b = bit(literal, base + ((1 + mb) << 8) + s);
          s = (s << 1) | b;
          if (mb !== b) break;
        } while (s < 0x100);
      }
      while (s < 0x100) s = (s << 1) | bit(literal, base + s);
      out[pos++] = s & 255;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
      continue;
    }
    let n;
    if (bit(isRep, state)) {
      if (!bit(isRepG0, state)) {
        if (!bit(isRep0Long, (state << 4) + posState)) {
          state = state < 7 ? 9 : 11;
          out[pos] = out[pos - rep0 - 1]; pos++;
          continue;
        }
      } else {
        let dist;
        if (!bit(isRepG1, state)) dist = rep1;
        else { if (!bit(isRepG2, state)) dist = rep2; else { dist = rep3; rep3 = rep2; } rep2 = rep1; }
        rep1 = rep0; rep0 = dist;
      }
      n = lenDecode(repLen, posState);
      state = state < 7 ? 8 : 11;
    } else {
      rep3 = rep2; rep2 = rep1; rep1 = rep0;
      n = lenDecode(len, posState);
      state = state < 7 ? 7 : 10;
      const slot = tree(posSlot, Math.min(n, 3) << 6, 6);
      if (slot < 4) rep0 = slot;
      else {
        const nd = (slot >> 1) - 1;
        let dist = ((2 | (slot & 1)) << nd) >>> 0;
        if (slot < 14) dist += reverse(posDec, dist - slot, nd);
        else dist = (dist + ((direct(nd - 4) << 4) >>> 0) + reverse(align, 0, 4)) >>> 0;
        rep0 = dist;
        if (rep0 === 0xFFFFFFFF) break;
      }
    }
    n += 2;
    if (rep0 >= pos) throw new Error('The map file is damaged (its compressed data).');
    for (; n > 0 && pos < outSize; n--, pos++) out[pos] = out[pos - rep0 - 1];
  }
  return Buffer.from(out.buffer, 0, outSize);
}

// Valve's LZMA lump: 'LZMA', its size, the compressed size, the five property bytes, the data.
function valveLzma(b) {
  return lzmaDecode(b.subarray(12, 17), b.subarray(17, 17 + b.readUInt32LE(8)), b.readUInt32LE(4));
}

// ---- the map's pak file (a zip): its files by lower-case name
function readZip(data) {
  const files = new Map();
  if (!data || data.length < 22) return files;
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 66000); i--) if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return files;
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  for (let k = 0; k < count && at + 46 <= data.length && data.readUInt32LE(at) === 0x02014b50; k++) {
    const method = data.readUInt16LE(at + 10), csize = data.readUInt32LE(at + 20), usize = data.readUInt32LE(at + 24);
    const nl = data.readUInt16LE(at + 28), el = data.readUInt16LE(at + 30), cl = data.readUInt16LE(at + 32), local = data.readUInt32LE(at + 42);
    const name = data.toString('latin1', at + 46, at + 46 + nl).replace(/\\/g, '/').toLowerCase();
    at += 46 + nl + el + cl;
    files.set(name, () => {
      const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
      const stored = data.subarray(start, start + csize);
      if (method === 0) return stored;
      if (method === 8) return zlib.inflateRawSync(stored);
      if (method === 14) return lzmaDecode(stored.subarray(4, 9), stored.subarray(4 + stored.readUInt16LE(2)), usize);
      return null;
    });
  }
  return files;
}

// ---- the map's lumps
function parse(file) {
  if (file.length < 1036 || file.toString('ascii', 0, 4) !== 'VBSP') throw new Error('That isn\'t a Source engine map (.bsp).');
  const version = file.readInt32LE(4);
  if (version < 19 || version > 21) throw new Error(`That map is from a Source game the launcher can't read yet (map version ${version}).`);
  const L = [];
  for (let i = 0; i < 64; i++) {
    const off = file.readInt32LE(8 + 16 * i), len = file.readInt32LE(12 + 16 * i), full = file.readInt32LE(20 + 16 * i);
    let b = off >= 0 && len > 0 && off + len <= file.length ? file.subarray(off, off + len) : Buffer.alloc(0);
    if (full && b.length >= 17 && b.toString('ascii', 0, 4) === 'LZMA') b = valveLzma(b);
    L[i] = b;
  }
  const rows = (b, size, read) => { const out = []; for (let o = 0; o + size <= b.length; o += size) out.push(read(b, o)); return out; };
  const f = (b, o, n) => { const r = []; for (let i = 0; i < n; i++) r.push(b.readFloatLE(o + 4 * i)); return r; };
  const strtab = rows(L[44], 4, (b, o) => b.readInt32LE(o));
  const names = strtab.map(o => { const e = L[43].indexOf(0, o); return L[43].toString('latin1', o, e < 0 ? L[43].length : e); });
  const td = rows(L[2], 32, (b, o) => ({ reflect: f(b, o, 3), name: b.readInt32LE(o + 12), w: b.readInt32LE(o + 16), h: b.readInt32LE(o + 20) }));
  const ti = rows(L[6], 72, (b, o) => ({ vecs: f(b, o, 8), flags: b.readInt32LE(o + 64), texdata: b.readInt32LE(o + 68) }));
  const V = rows(L[3], 12, (b, o) => f(b, o, 3));
  const E = rows(L[12], 4, (b, o) => [b.readUInt16LE(o), b.readUInt16LE(o + 2)]);
  const SE = rows(L[13], 4, (b, o) => b.readInt32LE(o));
  const M = rows(L[14], 48, (b, o) => ({ mins: f(b, o, 3), maxs: f(b, o + 12, 3), firstface: b.readInt32LE(o + 40), numfaces: b.readInt32LE(o + 44) }));
  const F = rows(L[7], 56, (b, o) => ({ plane: b.readUInt16LE(o), firstedge: b.readInt32LE(o + 4), numedges: b.readInt16LE(o + 8), texinfo: b.readInt16LE(o + 10), disp: b.readInt16LE(o + 12) }));
  const planes = rows(L[1], 20, (b, o) => f(b, o, 4));
  const disps = rows(L[26], 176, (b, o) => ({ start: f(b, o, 3), vert: b.readInt32LE(o + 12), power: b.readInt32LE(o + 20) }));
  const dverts = rows(L[33], 20, (b, o) => f(b, o, 5));
  const face = fi => {
    const fc = F[fi], pts = [];
    for (let k = fc.firstedge; k < fc.firstedge + fc.numedges; k++) { const e = SE[k]; pts.push(e >= 0 ? V[E[e][0]] : V[E[-e][1]]); }
    const t = fc.texinfo >= 0 ? ti[fc.texinfo] : null, d = t && t.texdata >= 0 ? td[t.texdata] : null;
    return { pts, name: d ? names[d.name] || '' : '', t, td: d, disp: fc.disp, normal: planes[fc.plane].slice(0, 3), plane: planes[fc.plane] };
  };
  const ents = [];
  for (const m of L[0].toString('latin1').matchAll(/\{([^{}]*)\}/g)) {
    const e = {};
    for (const kv of m[1].matchAll(/"([^"]*)"\s+"([^"]*)"/g)) e[kv[1]] = kv[2];
    ents.push(e);
  }
  return { L, names, td, ti, M, F, planes, disps, dverts, face, ents };
}

// ---- Valve texture files (.vtf): the biggest picture of the first frame, as { width, height, rgba }
const BPP = { 0: 4, 1: 4, 2: 3, 3: 3, 4: 2, 5: 1, 8: 1, 12: 4, 16: 4, 24: 8, 25: 8 };
function vtfSize(w, h, fmt) {
  if (fmt === 13 || fmt === 14 || fmt === 15) return Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * (fmt === 13 ? 8 : 16);
  return w * h * BPP[fmt];
}
function readVtf(b) {
  if (b.toString('latin1', 0, 4) !== 'VTF\0') throw new Error('not a VTF');
  const vmin = b.readUInt32LE(8);
  const w = b.readUInt16LE(16), h = b.readUInt16LE(18), flags = b.readUInt32LE(20), frames = Math.max(1, b.readUInt16LE(24));
  const fmt = b.readInt32LE(52), mips = b[56];
  const faces = flags & 0x4000 ? 6 : 1;
  if (!(fmt in BPP) && ![13, 14, 15].includes(fmt)) throw new Error(`format ${fmt}`);
  if (fmt === 24 || fmt === 25) throw new Error('HDR');
  let total = 0;
  for (let m = 0; m < mips; m++) total += vtfSize(Math.max(1, w >> m), Math.max(1, h >> m), fmt) * frames * faces;
  let start = b.length - total;
  if (vmin >= 3) {
    const n = b.readUInt32LE(68);
    for (let k = 0; k < n; k++) if (b[80 + 8 * k] === 0x30 && b[81 + 8 * k] === 0 && b[82 + 8 * k] === 0) start = b.readUInt32LE(84 + 8 * k);
  }
  let off = start; // (mips from the smallest: the biggest last)
  for (let m = 1; m < mips; m++) off += vtfSize(Math.max(1, w >> m), Math.max(1, h >> m), fmt) * frames * faces;
  const data = b.subarray(off, off + vtfSize(w, h, fmt));
  if (data.length < vtfSize(w, h, fmt)) throw new Error('short');
  const rgba = new Uint8Array(w * h * 4);
  if (fmt === 13 || fmt === 14 || fmt === 15) {
    const size = fmt === 13 ? 8 : 16;
    let at = 0;
    for (let by = 0; by < h; by += 4) for (let bx = 0; bx < w; bx += 4, at += size) {
      if (fmt === 13) colorBlock(data, at, rgba, bx, by, w, h, false);
      else { colorBlock(data, at + 8, rgba, bx, by, w, h, true); alphaBlock(data, at, rgba, bx, by, w, h, fmt === 14); }
    }
    return { width: w, height: h, rgba };
  }
  for (let i = 0, o = 0; i < w * h; i++) {
    const p = i * 4;
    switch (fmt) {
      case 0: rgba[p] = data[o]; rgba[p + 1] = data[o + 1]; rgba[p + 2] = data[o + 2]; rgba[p + 3] = data[o + 3]; o += 4; break; // RGBA
      case 1: rgba[p + 3] = data[o]; rgba[p + 2] = data[o + 1]; rgba[p + 1] = data[o + 2]; rgba[p] = data[o + 3]; o += 4; break; // ABGR
      case 2: rgba[p] = data[o]; rgba[p + 1] = data[o + 1]; rgba[p + 2] = data[o + 2]; rgba[p + 3] = 255; o += 3; break; // RGB
      case 3: rgba[p] = data[o + 2]; rgba[p + 1] = data[o + 1]; rgba[p + 2] = data[o]; rgba[p + 3] = 255; o += 3; break; // BGR
      case 12: rgba[p] = data[o + 2]; rgba[p + 1] = data[o + 1]; rgba[p + 2] = data[o]; rgba[p + 3] = data[o + 3]; o += 4; break; // BGRA
      case 16: rgba[p] = data[o + 2]; rgba[p + 1] = data[o + 1]; rgba[p + 2] = data[o]; rgba[p + 3] = 255; o += 4; break; // BGRX
      case 5: rgba[p] = rgba[p + 1] = rgba[p + 2] = data[o]; rgba[p + 3] = 255; o += 1; break; // I8
      case 8: rgba[p] = rgba[p + 1] = rgba[p + 2] = rgba[p + 3] = data[o]; o += 1; break; // A8
      case 4: { const v = data[o] | (data[o + 1] << 8); rgba[p] = ((v >> 11) & 31) * 255 / 31 | 0; rgba[p + 1] = ((v >> 5) & 63) * 255 / 63 | 0; rgba[p + 2] = (v & 31) * 255 / 31 | 0; rgba[p + 3] = 255; o += 2; break; } // RGB565
      default: throw new Error(`format ${fmt}`);
    }
  }
  return { width: w, height: h, rgba };
}

// ---- vectors
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.sqrt(dot(a, a)) || 1; return mul(a, 1 / l); };
const triArea = (a, b, c) => { const n = cross(sub(b, a), sub(c, a)); return Math.sqrt(dot(n, n)) / 2; };
const vec = s => String(s || '0 0 0').trim().split(/\s+/).map(Number).concat([0, 0, 0]).slice(0, 3).map(v => (Number.isFinite(v) ? v : 0));

// A picture shrunk or grown to w by h, texel by texel (as PIL's NEAREST).
function resizeNearest(img, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y + 0.5) * img.height / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x + 0.5) * img.width / w));
      out.set(img.rgba.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4), (y * w + x) * 4);
    }
  }
  return { width: w, height: h, rgba: out };
}

function convert(file, { name = 'Source map', source = 'map.bsp', author = '' } = {}) {
  const B = parse(file);
  const { M, ents } = B;
  if (!M.length) throw new Error('That map has nothing in it.');
  const S = SCALE;
  const mn = M[0].mins, mx = M[0].maxs;
  const cx = (mn[0] + mx[0]) / 2, cy = (mn[1] + mx[1]) / 2;
  const W = p => [S * (p[0] - cx), S * p[2], -S * (p[1] - cy)];
  const Wn = n => [n[0], n[2], -n[1]];

  // ---- materials: the map's packed .vmt and .vtf
  const pak = readZip(B.L[40]);
  const pakRead = key => { const r = pak.get(key); try { return r ? r() : null; } catch (_) { return null; } };
  const vmtOf = (nm, depth = 0) => {
    let key = 'materials/' + nm.toLowerCase().replace(/\\/g, '/');
    if (!key.endsWith('.vmt')) key += '.vmt';
    const data = pakRead(key);
    if (!data) return null;
    const text = data.toString('latin1');
    const kv = {};
    for (const m of text.matchAll(/"?(\$?%?[A-Za-z_]+)"?\s+"([^"]*)"/g)) kv[m[1].toLowerCase()] = m[2];
    for (const m of text.matchAll(/"?(\$[A-Za-z_]+)"?\s+([0-9.]+)\s*$/gm)) if (!(m[1].toLowerCase() in kv)) kv[m[1].toLowerCase()] = m[2];
    kv.shader = ((text.match(/^\s*"?([A-Za-z_]+)/) || [])[1] || '').toLowerCase();
    if (kv.shader === 'patch' && kv.include && depth < 4) {
      const base = { ...(vmtOf(kv.include.replace(/^materials\//i, ''), depth + 1) || {}) };
      for (const [k, v] of Object.entries(kv)) if (k !== 'shader' && k !== 'include') base[k] = v;
      return base;
    }
    return kv;
  };
  const texcache = new Map(), masks = new Map();
  const picture = (nm, reflect, forceCut = false) => {
    if (texcache.has(nm)) return texcache.get(nm);
    const kv = vmtOf(nm) || {};
    let img = null;
    if (kv.$basetexture) {
      const data = pakRead('materials/' + kv.$basetexture.toLowerCase().replace(/\\/g, '/') + '.vtf');
      if (data) try { img = readVtf(data); } catch (_) { img = null; }
    }
    let cutout = forceCut || kv.$alphatest === '1' || kv.$translucent === '1' || kv.$decal === '1';
    let size = null;
    if (!img) {
      let rgb;
      if (kv.$color) {
        let v = (kv.$color.match(/[0-9.]+/g) || []).map(Number).slice(0, 3);
        if (kv.$color.trim().startsWith('[')) v = v.map(x => x * 255);
        rgb = v.map(x => Math.min(255, x | 0));
      } else rgb = (reflect || [0.5, 0.5, 0.5]).map(c => Math.min(255, (255 * Math.pow(Math.max(0, c), 1 / 2.2)) | 0));
      while (rgb.length < 3) rgb.push(128);
      const rgba = new Uint8Array(8 * 8 * 4);
      for (let i = 0; i < 64; i++) rgba.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
      img = { width: 8, height: 8, rgba };
      cutout = false;
    } else {
      size = [img.width, img.height];
      if (cutout) { // (hardly anything clear in it: solid)
        let clear = 0;
        for (let i = 3; i < img.rgba.length; i += 4) if (img.rgba[i] < 128) clear++;
        if (clear / (img.width * img.height) < 0.02) cutout = false;
      }
      if (!cutout) for (let i = 3; i < img.rgba.length; i += 4) img.rgba[i] = 255;
    }
    // pixel art kept sharp: small pictures blown up texel by texel; at most 512 a side, powers of two
    const p2 = v => 1 << Math.max(3, Math.min(9, Math.round(Math.log2(Math.max(1, v)))));
    let k = 1;
    while (Math.max(img.width, img.height) * k * 2 <= 128) k *= 2;
    img = resizeNearest(img, p2(img.width * k), p2(img.height * k));
    if (cutout) { // (the clear texels take their neighbours' colour: no fringe of what was hidden in them)
      const { width: w, height: h, rgba: a } = img;
      let clear = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) clear[i] = a[i * 4 + 3] < 128 ? 1 : 0;
      for (let pass = 0; pass < 4; pass++) {
        if (!clear.some(v => v)) break;
        for (const [dy, dx] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
          const next = clear.slice();
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!clear[i]) continue;
            const j = ((y - dy + h) % h) * w + ((x - dx + w) % w);
            if (clear[j]) continue;
            a[i * 4] = a[j * 4]; a[i * 4 + 1] = a[j * 4 + 1]; a[i * 4 + 2] = a[j * 4 + 2];
            next[i] = 0;
          }
          clear = next;
        }
      }
      const m = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) m[i] = a[i * 4 + 3] >= 128 ? 1 : 0;
      masks.set(nm, { w, h, m });
    }
    const png = writePng(img.width, img.height, img.rgba);
    let entry = { png, cutout, size, kv };
    if (cutout) { // cut to shape it needs no alpha test; what can't be cut keeps it (" (alpha)")
      texcache.set(nm + ' (alpha)', entry);
      entry = { png, cutout: false, size, kv };
    }
    texcache.set(nm, entry);
    return entry;
  };

  const kindOf = nm => {
    const u = nm.toUpperCase();
    if (u.startsWith('TOOLS/TOOLSSKYBOX') || ['TOOLS/TOOLSINVISIBLE', 'TOOLS/TOOLSPLAYERCLIP', 'TOOLS/TOOLSCLIP'].includes(u)) return 'sky';
    if (u.startsWith('TOOLS/TOOLSBLACK')) return 'black';
    if (u.startsWith('TOOLS/') || u.startsWith('SKY')) return null;
    if (u.includes('LAVA')) return 'lava';
    return 'solid';
  };
  const shade = n => {
    if (n[1] > 0.7) return 1.0;
    if (n[1] < -0.7) return 0.6;
    const hl = Math.hypot(n[0], n[2]) || 1;
    return 0.7 + 0.25 * (0.5 + 0.5 * (n[0] / hl * 0.6 + n[2] / hl * 0.8));
  };
  // group -> texture -> its corners and triangles ('solid', 'lava', 'sky', 'black', 'deco' (no collision),
  // 'thin' (two-sided, no collision))
  const GROUPS = new Map();
  const triList = (g, tex, pts, ns, uvs) => {
    if (!GROUPS.has(g)) GROUPS.set(g, new Map());
    const parts = GROUPS.get(g);
    if (!parts.has(tex)) parts.set(tex, { key: new Map(), pos: [], nrm: [], uv: [], col: [], idx: [] });
    const q = parts.get(tex), ids = [];
    pts.forEach((p, i) => {
      const n = ns[i], uv = uvs[i];
      const k = [p[0].toFixed(1), p[1].toFixed(1), p[2].toFixed(1), uv[0].toFixed(4), uv[1].toFixed(4), n[0].toFixed(2), n[1].toFixed(2), n[2].toFixed(2)].join(',');
      if (!q.key.has(k)) { q.key.set(k, q.pos.length); q.pos.push(p); q.nrm.push(n); q.uv.push(uv); q.col.push(Math.round(255 * shade(n))); }
      ids.push(q.key.get(k));
    });
    return { q, ids };
  };
  const FALLBACK = new Map();
  // a polygon (map space, counter-clockwise from its front n) as triangles
  const polygon = (g, tex, pts, n, uvs, both = false, cut = true) => {
    if (cut && masks.has(tex) && cutShape(g, tex, pts, n, uvs, both)) return;
    if (cut && masks.has(tex)) { tex += ' (alpha)'; FALLBACK.set(tex, (FALLBACK.get(tex) || 0) + 1); } // (too many pieces: the game's alpha test)
    const P = pts.map(W), N = Wn(n);
    const { q, ids } = triList(g, tex, P, P.map(() => N), uvs);
    const poly = P.map((_, i) => i);
    while (poly.length >= 3) {
      let best = 0, bestA = -1;
      for (let i = 0; i < poly.length; i++) {
        const a = triArea(P[poly[(i - 1 + poly.length) % poly.length]], P[poly[i]], P[poly[(i + 1) % poly.length]]);
        if (a > bestA) { bestA = a; best = i; }
      }
      const i0 = poly[(best - 1 + poly.length) % poly.length], i1 = poly[best], i2 = poly[(best + 1) % poly.length];
      const longest = Math.max(dot(sub(P[i0], P[i1]), sub(P[i0], P[i1])), dot(sub(P[i1], P[i2]), sub(P[i1], P[i2])), dot(sub(P[i0], P[i2]), sub(P[i0], P[i2])));
      if (bestA < 0.5 || bestA < longest * 2e-4) break;
      if (dot(cross(sub(P[i1], P[i0]), sub(P[i2], P[i0])), N) > 0) {
        q.idx.push(ids[i0], ids[i1], ids[i2]);
        if (both) {
          const back = triList(g, tex, [P[i0], P[i2], P[i1]], [mul(N, -1), mul(N, -1), mul(N, -1)], [uvs[i0], uvs[i2], uvs[i1]]);
          back.q.idx.push(...back.ids);
        }
      }
      poly.splice(best, 1);
    }
  };
  // a see-through picture's polygon as the pieces of it its solid texels cover; false when it would take too many
  const cutShape = (g, tex, pts, n, uvs, both) => {
    const mask = masks.get(tex);
    if (!mask) return false;
    const A = pts[0], U0 = uvs[0];
    let best = null;
    for (let i = 1; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
      const d = [[uvs[i][0] - U0[0], uvs[i][1] - U0[1]], [uvs[j][0] - U0[0], uvs[j][1] - U0[1]]];
      const det = Math.abs(d[0][0] * d[1][1] - d[0][1] * d[1][0]);
      if (!best || det > best.det) best = { det, i, j, d };
    }
    if (!best || best.det < 1e-9) return false;
    const { i, j, d } = best;
    // P = A + du EU + dv EV: solve [d] [EU; EV] = [Pi - A; Pj - A]
    const det = d[0][0] * d[1][1] - d[0][1] * d[1][0];
    const ri = sub(pts[i], A), rj = sub(pts[j], A);
    const EU = mul(sub(mul(ri, d[1][1]), mul(rj, d[0][1])), 1 / det);
    const EV = mul(sub(mul(rj, d[0][0]), mul(ri, d[1][0])), 1 / det);
    const to3 = (u, v) => add(add(A, mul(EU, u - U0[0])), mul(EV, v - U0[1]));
    const poly = uvs.map(uv => [uv[0], uv[1]]);
    let ar = 0;
    for (let k = 0; k < poly.length; k++) ar += poly[k][0] * poly[(k + 1) % poly.length][1] - poly[(k + 1) % poly.length][0] * poly[k][1];
    const us = poly.map(p => p[0]), vs = poly.map(p => p[1]);
    const t0u = Math.floor(Math.min(...us) + 0.02), t1u = Math.ceil(Math.max(...us) - 0.02);
    const t0v = Math.floor(Math.min(...vs) + 0.02), t1v = Math.ceil(Math.max(...vs) - 0.02);
    const tiles = (t1u - t0u) * (t1v - t0v);
    if (tiles > 36 || tiles <= 0) return false;
    const cap = tiles === 1 ? 700 : 80;
    let rects = null, mw = 0, mh = 0;
    for (const res of [128, 64, 32]) {
      // the mask at most `res` a side, a cell solid when most of its texels are
      const f = Math.max(1, (Math.max(mask.h, mask.w) / res) | 0);
      mh = (mask.h / f) | 0; mw = (mask.w / f) | 0;
      const m = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        let s = 0;
        for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) s += mask.m[(y * f + yy) * mask.w + x * f + xx];
        m[y * mw + x] = s / (f * f) >= 0.5 ? 1 : 0;
      }
      // rectangles of solid cells: runs along each row, joined down while the same
      const found = [], open = new Map();
      for (let r = 0; r <= mh; r++) {
        const runs = new Set();
        if (r < mh) for (let c = 0; c < mw;) {
          if (m[r * mw + c]) { const c0 = c; while (c < mw && m[r * mw + c]) c++; runs.add(c0 + ',' + c); } else c++;
        }
        for (const [k, r0] of [...open]) if (!runs.has(k)) { const [c0, c1] = k.split(',').map(Number); found.push([c0, r0, c1, r]); open.delete(k); }
        for (const k of runs) if (!open.has(k)) open.set(k, r);
      }
      if (found.length * tiles <= cap) { rects = found; break; }
    }
    if (!rects) return false; // (too many pieces even coarse: the alpha test it is)
    const clip = (subject, a, b) => { // the part of subject on the inner side of a->b (the polygon's own turn)
      const out = [];
      const side = p => ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * (ar > 0 ? 1 : -1);
      for (let k = 0; k < subject.length; k++) {
        const P = subject[k], Q = subject[(k + 1) % subject.length], sp = side(P), sq = side(Q);
        if (sp >= 0) out.push(P);
        if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
      }
      return out;
    };
    for (let tu = t0u; tu < t1u; tu++) for (let tv = t0v; tv < t1v; tv++) for (const [c0, r0, c1, r1] of rects) {
      const u0 = tu + c0 / mw, u1 = tu + c1 / mw, v0 = tv + r0 / mh, v1 = tv + r1 / mh;
      let piece = ar > 0 ? [[u0, v0], [u1, v0], [u1, v1], [u0, v1]] : [[u0, v0], [u0, v1], [u1, v1], [u1, v0]];
      for (let k = 0; k < poly.length && piece.length >= 3; k++) piece = clip(piece, poly[k], poly[(k + 1) % poly.length]);
      if (piece.length >= 3) polygon(g, tex, piece.map(([u, v]) => to3(u, v)), n, piece, both, false);
    }
    return true;
  };

  const texUv = (t, td, p) => {
    const w = td ? td.w || 64 : 64, h = td ? td.h || 64 : 64, v = t.vecs;
    return [(v[0] * p[0] + v[1] * p[1] + v[2] * p[2] + v[3]) / w, (v[4] * p[0] + v[5] * p[1] + v[6] * p[2] + v[7]) / h];
  };
  const faceOut = (fi, g, origin = [0, 0, 0]) => {
    const fc = B.face(fi);
    if (!fc.t) return;
    const kind = kindOf(fc.name);
    if (kind === null) return;
    if (g === 'solid' && kind !== 'solid') g = kind;
    const pts = fc.pts.map(p => add(p, origin)), n = fc.normal;
    const pic = picture(fc.name, fc.td ? fc.td.reflect : [0.5, 0.5, 0.5]);
    const both = pic.kv.$nocull === '1';
    if (fc.disp >= 0 && pts.length === 4 && B.disps[fc.disp]) {
      const D = B.disps[fc.disp], size = (1 << D.power) + 1;
      let k = 0;
      for (let i = 1; i < 4; i++) if (dot(sub(pts[i], D.start), sub(pts[i], D.start)) < dot(sub(pts[k], D.start), sub(pts[k], D.start))) k = i;
      const c = pts.slice(k).concat(pts.slice(0, k));
      const grid = [];
      for (let i = 0; i < size; i++) {
        const a = add(c[0], mul(sub(c[1], c[0]), i / (size - 1))), b = add(c[3], mul(sub(c[2], c[3]), i / (size - 1)));
        const row = [];
        for (let j = 0; j < size; j++) {
          const base = add(a, mul(sub(b, a), j / (size - 1)));
          const v = B.dverts[D.vert + i * size + j] || [0, 0, 0, 0];
          row.push([add(base, mul(v.slice(0, 3), v[3])), texUv(fc.t, fc.td, base)]);
        }
        grid.push(row);
      }
      const gg = both ? 'thin' : g;
      const st = Math.max(1, ((size - 1) / (both ? 2 : 4)) | 0); // (at most 4 by 4 squares, 2 by 2 for see-through ones)
      for (let i = 0; i < size - 1; i += st) for (let j = 0; j < size - 1; j += st) {
        for (const tri of [[[i, j], [i + st, j], [i + st, j + st]], [[i, j], [i + st, j + st], [i, j + st]]]) {
          let P = tri.map(([a, b]) => grid[Math.min(a, size - 1)][Math.min(b, size - 1)][0]), U = tri.map(([a, b]) => grid[Math.min(a, size - 1)][Math.min(b, size - 1)][1]);
          let nn = cross(sub(P[1], P[0]), sub(P[2], P[0]));
          if (dot(nn, nn) < 1e-6) continue;
          if (dot(nn, n) < 0) { P = P.reverse(); U = U.reverse(); nn = mul(nn, -1); }
          polygon(gg, fc.name, P, norm(nn), U, both);
        }
      }
      return;
    }
    const uvs = pts.map(p => texUv(fc.t, fc.td, p));
    // Source's faces go clockwise seen from the front
    polygon(both && (g === 'solid' || g === 'deco') ? 'thin' : g, fc.name, pts.slice().reverse(), n, uvs.slice().reverse(), both);
  };

  for (let f = M[0].firstface; f < M[0].firstface + M[0].numfaces; f++) faceOut(f, 'solid');
  // brush entities where they start (moving ones as they stand); a func_brush that starts off left out
  const SOLID_ENTS = new Set(['func_wall', 'func_breakable', 'func_button', 'func_lod', 'func_brush', 'func_door', 'func_movelinear', 'func_rotating',
    'func_wall_toggle', 'func_tracktrain', 'func_door_rotating', 'func_physbox', 'func_train', 'func_breakable_surf']);
  for (const e of ents) {
    if (e.classname === 'func_brush' && e.StartDisabled === '1') continue;
    const tn = String(e.targetname || '').toLowerCase();
    if ((e.classname === 'func_door' || e.classname === 'func_door_rotating') && tn.includes('spawn')) continue; // (open once the round starts)
    if (tn.includes('motivator') || tn.includes('hitbox')) continue;
    if (String(e.model || '').startsWith('*') && (SOLID_ENTS.has(e.classname) || e.classname === 'func_illusionary')) {
      const mi = parseInt(e.model.slice(1), 10), o = vec(e.origin);
      if (!M[mi]) continue;
      const g = e.classname === 'func_illusionary' || (e.classname === 'func_brush' && e.Solidity === '1') ? 'deco' : 'solid';
      for (let f = M[mi].firstface; f < M[mi].firstface + M[mi].numfaces; f++) faceOut(f, g, o);
    }
  }

  // ---- overlays: a quad on its basis, a little off the surface
  let overlays = 0;
  for (let o = 0; o + 352 <= B.L[45].length; o += 352) {
    const b = B.L[45], tx = b.readInt16LE(o + 4);
    const t = B.ti[tx];
    if (!t || t.texdata < 0 || !B.td[t.texdata]) continue;
    const fl = k => b.readFloatLE(o + 264 + 4 * k);
    const U0 = fl(0), U1 = fl(1), V0 = fl(2), V1 = fl(3);
    const uvp = [0, 1, 2, 3].map(k => [fl(4 + 3 * k), fl(5 + 3 * k), fl(6 + 3 * k)]);
    const org = [fl(16), fl(17), fl(18)], nrm = [fl(19), fl(20), fl(21)];
    const bu = norm([uvp[0][2], uvp[1][2], uvp[2][2]]), bn = norm(nrm), bv = cross(bn, bu);
    const td = B.td[t.texdata], nm = B.names[td.name] || '';
    let corners = [0, 1, 2, 3].map(k => add(add(add(org, mul(bu, uvp[k][0])), mul(bv, uvp[k][1])), mul(bn, 0.4)));
    let uv = [[U0, V0], [U0, V1], [U1, V1], [U1, V0]];
    picture(nm, td.reflect);
    if (dot(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])), bn) < 0) { corners = corners.reverse(); uv = uv.reverse(); }
    polygon('deco', nm, corners, bn, uv);
    overlays++;
  }

  // ---- info decals: on the nearest face, along its plane, the picture's size
  const faces = [];
  for (let f = M[0].firstface; f < M[0].firstface + M[0].numfaces; f++) {
    const fc = B.face(f);
    if (!['solid', 'lava'].includes(kindOf(fc.name)) || fc.disp >= 0) continue;
    const lo = [0, 1, 2].map(k => Math.min(...fc.pts.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...fc.pts.map(p => p[k])));
    faces.push({ pts: fc.pts, pl: fc.plane, lo, hi });
  }
  const inside = (pts, n, p, slack = 2) => {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (dot(cross(sub(b, a), sub(p, a)), n) > slack * Math.sqrt(dot(sub(b, a), sub(b, a)))) return false; // (clockwise faces)
    }
    return true;
  };
  let decals = 0;
  for (const e of ents) {
    if (e.classname !== 'infodecal' || !e.texture) continue;
    const o = vec(e.origin);
    let best = null;
    for (const fc of faces) {
      if ([0, 1, 2].some(k => o[k] < fc.lo[k] - 24 || o[k] > fc.hi[k] + 24)) continue;
      const dist = dot(fc.pl.slice(0, 3), o) - fc.pl[3];
      if (Math.abs(dist) > 16 || (best && Math.abs(dist) >= best.d)) continue;
      const p = sub(o, mul(fc.pl.slice(0, 3), dist));
      if (inside(fc.pts, fc.pl.slice(0, 3), p)) best = { d: Math.abs(dist), p, n: fc.pl.slice(0, 3) };
    }
    if (!best) continue;
    const pic = picture(e.texture, [0.5, 0.5, 0.5], true);
    if (!pic.size) continue;
    const n = best.n, sc = Number(pic.kv.$decalscale || 1) || 1;
    const s = Math.abs(n[2]) > 0.707 ? norm(sub([1, 0, 0], mul(n, n[0]))) : norm(cross([0, 0, 1], n));
    const tt = cross(s, n), hw = pic.size[0] * sc / 2, hh = pic.size[1] * sc / 2, c = add(best.p, mul(n, 0.6));
    let corners = [add(add(c, mul(s, -hw)), mul(tt, -hh)), add(add(c, mul(s, -hw)), mul(tt, hh)), add(add(c, mul(s, hw)), mul(tt, hh)), add(add(c, mul(s, hw)), mul(tt, -hh))];
    let uv = [[0, 0], [0, 1], [1, 1], [1, 0]];
    if (dot(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])), n) < 0) { corners = corners.reverse(); uv = uv.reverse(); }
    polygon('deco', e.texture, corners, n, uv);
    decals++;
  }

  // ---- sprites (env_sprite, env_sprite_oriented): a picture of its size at its place, turned by its angles, seen
  // from both sides (one facing the player in the map: two crossed here); one a place
  const angleVectors = a => {
    const [p, y, r] = a.map(v => v * Math.PI / 180);
    const sp = Math.sin(p), cp = Math.cos(p), sy = Math.sin(y), cyy = Math.cos(y), sr = Math.sin(r), cr = Math.cos(r);
    return { right: [-sr * sp * cyy + cr * sy, -sr * sp * sy - cr * cyy, -sr * cp], up: [cr * sp * cyy + sr * sy, cr * sp * sy - sr * cyy, cr * cp] };
  };
  let sprites = 0;
  const spots = new Set();
  for (const e of ents) {
    if (!['env_sprite', 'env_sprite_oriented'].includes(e.classname) || !String(e.model || '').toLowerCase().endsWith('.vmt')) continue;
    let nm = e.model.slice(0, -4);
    if (nm.toLowerCase().startsWith('materials/')) nm = nm.slice(10);
    const o = vec(e.origin), key = o.map(v => Math.round(v / 8)).join(',');
    if (spots.has(key)) continue;
    const pic = picture(nm, [0.5, 0.5, 0.5], true);
    if (!pic.size) continue;
    spots.add(key);
    let sc = Number(e.scale || 1);
    if (!(sc > 0)) sc = 1;
    const hw = pic.size[0] * sc / 2, hh = pic.size[1] * sc / 2;
    const av = angleVectors(vec(e.angles));
    const turns = e.classname === 'env_sprite' ? [[[0, -1, 0], [0, 0, 1]], [[1, 0, 0], [0, 0, 1]]] : [[av.right, av.up]];
    for (const [right, up] of turns) {
      const corners = [add(add(o, mul(right, -hw)), mul(up, hh)), add(add(o, mul(right, -hw)), mul(up, -hh)), add(add(o, mul(right, hw)), mul(up, -hh)), add(add(o, mul(right, hw)), mul(up, hh))];
      polygon('thin', nm, corners, norm(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]))), [[0, 0], [0, 1], [1, 1], [1, 0]], true);
    }
    sprites++;
  }

  // ---- models: each group cut into models of at most 32 textures and 30,000 corners
  const enc = (arr, type) => Buffer.from(type === 'f' ? new Float32Array(arr).buffer : new Uint32Array(arr).buffer).toString('base64');
  const GROUND = { solid: ['stone', true, false], lava: ['hurt', true, false], sky: ['stone', true, true], black: ['stone', true, false],
    deco: ['stone', false, false], thin: ['stone', false, false] };
  const LABEL = { solid: 'ground and walls', lava: 'lava', sky: 'invisible walls', black: 'dark walls', deco: 'see-through', thin: 'two-sided and sprites' };
  // (a texture with more corners than a model takes, such as a field of grass: in pieces of at most 30,000)
  const split = q => {
    if (q.pos.length <= 30000) return [q];
    const out = [];
    let cur = null, map = null;
    for (let t = 0; t < q.idx.length; t += 3) {
      if (!cur || cur.pos.length + 3 > 30000) { cur = { pos: [], nrm: [], uv: [], col: [], idx: [] }; map = new Map(); out.push(cur); }
      for (let k = 0; k < 3; k++) {
        const i = q.idx[t + k];
        if (!map.has(i)) { map.set(i, cur.pos.length); cur.pos.push(q.pos[i]); cur.nrm.push(q.nrm[i]); cur.uv.push(q.uv[i]); cur.col.push(q.col[i]); }
        cur.idx.push(map.get(i));
      }
    }
    return out;
  };
  const groupItems = [...GROUPS].map(([g, parts]) => [g, [...parts].filter(([, q]) => q.idx.length).flatMap(([tex, q]) => split(q).map(piece => [tex, piece]))
    .sort((a, b) => (texcache.get(a[0]).cutout - texcache.get(b[0]).cutout) || (b[1].pos.length - a[1].pos.length))]);
  // each group's models: at most 32 textures, `cap` corners and 100,000 triangles each, see-through textures in models
  // of their own; as few as fit in a level's 16 models (bigger models for a big map)
  const chunked = cap => groupItems.map(([g, items]) => {
    const chunks = [];
    let cur = [], cv = 0, ct = 0;
    for (const [tex, q] of items) {
      if (cur.length && (cur.length >= MAX_PARTS || cv + q.pos.length > cap || ct + q.idx.length / 3 > MAX_TRIANGLES ||
        texcache.get(cur[cur.length - 1][0]).cutout !== texcache.get(tex).cutout)) { chunks.push(cur); cur = []; cv = 0; ct = 0; }
      cur.push([tex, q]); cv += q.pos.length; ct += q.idx.length / 3;
    }
    if (cur.length) chunks.push(cur);
    return [g, chunks];
  });
  let groups = null;
  for (const cap of [30000, 45000, 60000, 90000]) {
    groups = chunked(cap);
    if (groups.reduce((s, [, c]) => s + c.length, 0) <= MAX_MODELS) break;
  }
  let models = [];
  for (const [g, chunks] of groups) chunks.forEach((chunk, ci) => {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    let tris = 0;
    const out = chunk.map(([tex, q]) => {
      const pic = texcache.get(tex);
      for (const p of q.pos) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); }
      tris += q.idx.length / 3;
      return { png: pic.png.toString('base64'), cutout: pic.cutout, wrap: [1, 1], unlit: pic.kv.shader === 'unlitgeneric' || g === 'black',
        position: enc(q.pos.flat(), 'f'), normal: enc(q.nrm.flat(), 'f'), uv: enc(q.uv.flat(), 'f'),
        color: Buffer.from(q.col.flatMap(c => [c, c, c, 255])).toString('base64'), index: enc(q.idx, 'I') };
    });
    const label = `${name}: ${LABEL[g]}${chunks.length > 1 ? ` ${ci + 1}` : ''}`;
    const id = 'model-' + crypto.createHash('sha1').update(source + g + ci).digest('hex').slice(0, 12);
    models.push({ id, label: label.slice(0, 40), triangles: tris, size: [0, 1, 2].map(k => Math.round(hi[k] - lo[k])), parts: out,
      _corners: chunk.reduce((s, [, q]) => s + q.pos.length, 0), _g: g, _cut: out.some(p => p.cutout) });
  });
  // still more than a level holds: the biggest ones (what's left out is said)
  let dropped = 0;
  if (models.length > MAX_MODELS) {
    const keep = new Set(models.slice().sort((a, b) => b._corners - a._corners).slice(0, MAX_MODELS));
    dropped = models.length - keep.size;
    models = models.filter(m => keep.has(m));
  }
  const pieces = models.map(m => {
    const [ground, solid, hidden] = GROUND[m._g];
    return { uid: `bsp-${m.id.slice(6)}`, kind: 'model', ref: m.id, label: m.label, position: [0, 0, 0], yaw: 0, scale: 1, solid, ground, ...(hidden ? { hidden: true } : {}) };
  });
  // the biggest solid ones in files of their own (3 with their own ground), the biggest drawn-only one in the fourth
  const bigSolid = models.filter(m => GROUND[m._g][1] && !GROUND[m._g][2] && !m._cut).sort((a, b) => b._corners - a._corners).slice(0, 3);
  const bigDeco = models.filter(m => !GROUND[m._g][1] && !m._cut).sort((a, b) => b._corners - a._corners).slice(0, 1);
  for (const m of bigSolid.concat(bigDeco)) m.separate = true;
  for (const m of models) { delete m._corners; delete m._g; delete m._cut; }
  if (!models.length) throw new Error('That map has no surfaces the launcher can bring over.');

  // ---- where Mario starts: a spawn point (TF2's red team's first, else the game's own player start)
  const spawnClasses = ['info_player_teamspawn', 'info_player_start', 'info_player_counterterrorist', 'info_player_terrorist', 'info_player_deathmatch'];
  let sp = null;
  for (const cls of spawnClasses) {
    const all = ents.filter(e => e.classname === cls && e.origin);
    sp = (cls === 'info_player_teamspawn' && all.find(e => e.TeamNum === '2')) || all[0];
    if (sp) break;
  }
  const spawn = sp ? vec(sp.origin) : [cx, cy, mx[2]];
  const th = (sp ? vec(sp.angles)[1] : 0) * Math.PI / 180;
  const p = W(spawn), startYaw = Math.round(((Math.atan2(Math.cos(th), -Math.sin(th)) * 180 / Math.PI) % 360 + 360) % 360);

  // ---- the map's teleports as Teleport Markers' coins: "Teleport N" and "Teleport N corner" across the trigger's box,
  // "Teleport N exit" where it leads, "Teleport N look" ahead of it. Left out: ones a trap or the round's end switches on,
  // ones to nowhere, and ones as big as a whole course.
  const COIN = { key: 'Coin:invisible_coin', source: { scene: 'dolpic0', id: '6/2/3/78' }, type: 'Coin', variant: 'invisible_coin',
    label: 'Coin (Invisible coin)', category: 'items', model: 'dolpic0|mapobj/coin.bmd', note: '' };
  const added = [];
  const coin = (nm, at) => added.push({ ...COIN, uid: `tp-${added.length}`, transform: { position: at.map(Math.round), rotation: [0, 0, 0], scale: [1, 1, 1] }, name: nm });
  const targets = new Map(ents.filter(e => e.targetname && e.origin && ['info_teleport_destination', 'info_player_teamspawn', 'info_target', 'point_teleport'].includes(e.classname)).map(e => [e.targetname, e]));
  let tp = 0;
  for (const e of ents) {
    if (e.classname !== 'trigger_teleport' || !String(e.model || '').startsWith('*')) continue;
    const tn = String(e.targetname || '').toLowerCase();
    if (['trap', 'winner', 'minigame', 'complete'].some(k => tn.includes(k))) continue;
    const t = targets.get(e.target || '');
    const mi = parseInt(e.model.slice(1), 10);
    if (!t || !M[mi]) continue;
    const o = vec(e.origin), lo = add(o, M[mi].mins), hi = add(o, M[mi].maxs);
    if (Math.max(...[0, 1, 2].map(k => hi[k] - lo[k])) > 4000) continue;
    tp++;
    coin(`Teleport ${tp}`, W(lo)); coin(`Teleport ${tp} corner`, W(hi));
    const d = vec(t.origin), a = vec(t.angles)[1] * Math.PI / 180;
    coin(`Teleport ${tp} exit`, W(d)); coin(`Teleport ${tp} look`, W(add(d, [Math.cos(a) * 100, Math.sin(a) * 100, 0])));
  }

  const level = { format: 'sms-world', version: 1, name, base: 'bianco0', disc: 'GMSE01',
    edits: {}, added, paint: {}, texturePaint: {}, pieces, blank: true, plain: true, emptyAll: true,
    start: { position: [Math.round(p[0]) + 0, Math.round(p[1] + 10) + 0, Math.round(p[2]) + 0], yaw: startYaw },
    textures: [], models, retextures: {}, wires: [], sun: 'afternoon', messages: [], files: {},
    author, description: `A Source engine map (${source}) brought over with its own textures.`, savedAt: new Date().toISOString() };
  return { level, stats: { models: models.length, dropped, textures: texcache.size, overlays, decals, sprites, teleports: tp, cutToAlphaTest: FALLBACK.size } };
}

module.exports = { convert, parse, readVtf, lzmaDecode, readZip, SCALE };
