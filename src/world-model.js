'use strict';

// Players' own 3D models for the world editor: a binary glTF (.glb, as Blender
// exports it) read into a few parts, one per material, each with its texture
// (or a plain colour), and kept in the level file. They're placed like the
// stage pieces and exported into the stage's model and ground, standing
// still: scenery to look at and walk on, not things that move.

const { Glb, nodeLocal } = require('./glb');
const { readPng, writePng } = require('./texture-image');

const MODEL_ID = /^model-[0-9a-f]{12}$/;
const isUserModel = id => MODEL_ID.test(String(id));
const MAX_TRIANGLES = 100000, MAX_PARTS = 32, MAX_MODELS = 16;
// glTF's metres in the game's units (Mario is about 160 tall).
const UNITS = 100;

const mul = (a, b) => {
  const out = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) out[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return out;
};
const I4 = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// Normals turn with the inverse transpose of the matrix's 3×3.
function normalMatrix(m) {
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C || 1;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det, C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}

// A plain colour as a small texture, for materials without one.
function swatch([r, g, b, a]) {
  const rgba = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([r, g, b, a].map(v => Math.round(Math.max(0, Math.min(1, v)) * 255)), i);
  return { width: 8, height: 8, rgba };
}

// The model from a .glb: { parts: [{ texture, cutout, unlit, wrap, position, normal, uv, color, index }], size }.
// `decodeImage(bytes)` turns an embedded picture into { width, height, rgba }
// with sides a power of two (the main process does it with Chromium).
// Positions are in game units, standing on y = 0 and centred on x and z;
// corners go counter-clockwise seen from outside.
function readGlb(data, decodeImage) {
  const glb = new Glb(data), g = glb.json, nodes = g.nodes;
  const parent = new Array(nodes.length).fill(-1);
  nodes.forEach((n, i) => (n.children || []).forEach(c => { parent[c] = i; }));
  const local = nodes.map(nodeLocal), world = [];
  const worldOf = i => world[i] || (world[i] = parent[i] >= 0 ? mul(worldOf(parent[i]), local[i]) : local[i]);
  const byMaterial = new Map();  // glTF material -> { position: [], normal: [], uv: [], color: [], index: [] }
  let triangles = 0;
  nodes.forEach((node, ni) => {
    if (node.mesh === undefined) return;
    const M = mul([UNITS, 0, 0, 0, 0, UNITS, 0, 0, 0, 0, UNITS, 0, 0, 0, 0, 1], worldOf(ni)), N = normalMatrix(M);
    for (const prim of g.meshes[node.mesh]?.primitives || []) {
      const mode = prim.mode ?? 4, A = prim.attributes || {};
      if (![4, 5, 6].includes(mode) || A.POSITION === undefined) continue;
      const p = glb.accessor(A.POSITION), count = p.length / 3;
      let index = prim.indices !== undefined ? Array.from(glb.accessor(prim.indices)) : Array.from({ length: count }, (_, i) => i);
      if (mode === 5) { const t = []; for (let i = 2; i < index.length; i++) t.push(...(i & 1 ? [index[i - 1], index[i - 2], index[i]] : [index[i - 2], index[i - 1], index[i]])); index = t; }
      if (mode === 6) { const t = []; for (let i = 2; i < index.length; i++) t.push(index[0], index[i - 1], index[i]); index = t; }
      triangles += index.length / 3;
      if (triangles > MAX_TRIANGLES)
        throw new Error(`The model has more than ${MAX_TRIANGLES.toLocaleString()} triangles: simplify it (in Blender, a Decimate modifier) and try again.`);
      let n = A.NORMAL !== undefined ? glb.accessor(A.NORMAL) : null;
      if (!n) {  // flat-ish normals from the faces, where the model has none
        n = new Float64Array(p.length);
        for (let t = 0; t < index.length; t += 3) {
          const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
          const e1 = [0, 1, 2].map(k => p[b * 3 + k] - p[a * 3 + k]), e2 = [0, 1, 2].map(k => p[c * 3 + k] - p[a * 3 + k]);
          const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          for (const v of [a, b, c]) for (let k = 0; k < 3; k++) n[v * 3 + k] += f[k];
        }
      }
      let st = A.TEXCOORD_0 !== undefined ? glb.accessor(A.TEXCOORD_0) : null;
      // KHR_texture_transform on the texture: the coordinates moved, turned and scaled as it says
      const tt = g.materials[prim.material ?? -1]?.pbrMetallicRoughness?.baseColorTexture?.extensions?.KHR_texture_transform;
      if (st && tt) {
        const [ox, oy] = tt.offset || [0, 0], [sx, sy] = tt.scale || [1, 1], r = tt.rotation || 0, c = Math.cos(r), s = Math.sin(r);
        st = Float64Array.from(st);
        for (let v = 0; v < st.length; v += 2) {
          const u = st[v] * sx, w = st[v + 1] * sy;
          st[v] = c * u + s * w + ox; st[v + 1] = -s * u + c * w + oy;
        }
      }
      const colorWidth = A.COLOR_0 !== undefined ? (g.accessors[A.COLOR_0].type === 'VEC4' ? 4 : 3) : 0;
      const colors = colorWidth ? glb.accessor(A.COLOR_0) : null;
      const material = prim.material ?? -1;
      if (!byMaterial.has(material)) {
        if (byMaterial.size >= MAX_PARTS) throw new Error(`The model has more than ${MAX_PARTS} materials: join some (one texture can cover several) and try again.`);
        byMaterial.set(material, { position: [], normal: [], uv: [], color: [], index: [] });
        // how its texture repeats (GX: 0 clamp, 1 repeat, 2 mirror), from its glTF sampler
        const ref = g.materials[material]?.pbrMetallicRoughness?.baseColorTexture, sampler = ref && g.samplers?.[g.textures[ref.index]?.sampler];
        const wrapOf = mode => mode === 33071 ? 0 : mode === 33648 ? 2 : 1;
        byMaterial.get(material).wrap = [wrapOf(sampler?.wrapS), wrapOf(sampler?.wrapT)];
      }
      // only the corners its triangles use (exporters such as OpenGOAL's give every primitive all of the mesh's)
      const part = byMaterial.get(material), base = part.position.length / 3, at = new Map();
      for (const v of index) if (!at.has(v) && v >= 0 && v < count) at.set(v, at.size);
      for (const v of at.keys()) {
        const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
        part.position.push(M[0] * x + M[1] * y + M[2] * z + M[3], M[4] * x + M[5] * y + M[6] * z + M[7], M[8] * x + M[9] * y + M[10] * z + M[11]);
        const nx = n[v * 3], ny = n[v * 3 + 1], nz = n[v * 3 + 2];
        const t = [N[0] * nx + N[3] * ny + N[6] * nz, N[1] * nx + N[4] * ny + N[7] * nz, N[2] * nx + N[5] * ny + N[8] * nz];
        const l = Math.hypot(...t) || 1;
        part.normal.push(t[0] / l, t[1] / l, t[2] / l);
        part.uv.push(st ? st[v * 2] : 0.5, st ? st[v * 2 + 1] : 0.5);
        part.color.push(...(colors ? [0, 1, 2].map(k => colors[v * colorWidth + k]).concat(colorWidth === 4 ? colors[v * 4 + 3] : 1) : [1, 1, 1, 1]));
      }
      // A mirrored node (negative scale) turns its faces inside out: put them back.
      const det = M[0] * (M[5] * M[10] - M[6] * M[9]) - M[1] * (M[4] * M[10] - M[6] * M[8]) + M[2] * (M[4] * M[9] - M[5] * M[8]);
      for (let t = 0; t + 2 < index.length; t += 3)
        if (at.has(index[t]) && at.has(index[t + 1]) && at.has(index[t + 2])) part.index.push(...(det < 0 ? [index[t], index[t + 2], index[t + 1]] : [index[t], index[t + 1], index[t + 2]]).map(v => at.get(v) + base));
    }
  });
  if (!byMaterial.size || !triangles) throw new Error('The model has no meshes to show.');

  // Standing on the ground, centred where it's placed.
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const part of byMaterial.values()) for (let i = 0; i < part.position.length; i += 3) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], part.position[i + k]); max[k] = Math.max(max[k], part.position[i + k]); }
  const shift = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
  const images = new Map();
  const parts = [...byMaterial].map(([material, part]) => {
    for (let i = 0; i < part.position.length; i++) part.position[i] -= shift[i % 3];
    const m = g.materials[material] || {}, pbr = m.pbrMetallicRoughness || {};
    const factor = pbr.baseColorFactor || [1, 1, 1, 1];
    const source = pbr.baseColorTexture !== undefined ? g.textures[pbr.baseColorTexture.index]?.source : undefined;
    let texture = null;
    if (source !== undefined) {
      if (!images.has(source)) images.set(source, decodeImage(glb.image(source).bytes));
      texture = images.get(source);
      // The colour factor multiplies the texture itself (OpenGOAL's 2 doubles PS2 textures, whose full is 128),
      // and a cut-out's alpha becomes all or nothing at its alphaCutoff.
      const mask = m.alphaMode === 'MASK', cutoff = (m.alphaCutoff ?? 0.5) * 255;
      if (texture && (mask || factor.some(f => f !== 1))) {
        const rgba = new Uint8Array(texture.rgba.length);
        for (let i = 0; i < rgba.length; i++) {
          const v = texture.rgba[i] * factor[i % 4];
          rgba[i] = i % 4 === 3 && mask ? (v >= cutoff ? 255 : 0) : Math.round(Math.max(0, Math.min(255, v)));
        }
        texture = { ...texture, rgba };
      }
    }
    // Over a texture the vertex colours are the model's own; without one the colour becomes the texture.
    const color = Uint8Array.from(part.color.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255)));
    return {
      texture: texture || swatch(factor), cutout: m.alphaMode === 'MASK' || m.alphaMode === 'BLEND',
      // KHR_materials_unlit: its light painted into its texture, so none added
      unlit: Boolean(m.extensions?.KHR_materials_unlit), wrap: part.wrap,
      position: Float32Array.from(part.position), normal: Float32Array.from(part.normal), uv: Float32Array.from(part.uv),
      color, index: Uint32Array.from(part.index),
    };
  });
  return { parts, triangles, size: [0, 1, 2].map(k => Math.round(max[k] - min[k])) };
}

// --- In the level file ------------------------------------------------------------

const b64 = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64');
function typed(text, Type) {
  const bytes = Buffer.from(String(text || ''), 'base64');
  if (bytes.length % Type.BYTES_PER_ELEMENT) return null;
  const copy = new Uint8Array(bytes);  // aligned
  return new Type(copy.buffer, 0, bytes.length / Type.BYTES_PER_ELEMENT);
}
// A read model as the level keeps it: arrays and pictures as base64.
function encodeModel({ id, label, parts, triangles, size }) {
  return {
    id, label, triangles, size,
    parts: parts.map(part => ({
      png: writePng(part.texture.width, part.texture.height, part.texture.rgba).toString('base64'), cutout: part.cutout, ...(part.unlit ? { unlit: true } : {}), wrap: part.wrap || [1, 1],
      position: b64(part.position), normal: b64(part.normal), uv: b64(part.uv), color: b64(part.color), index: b64(part.index),
    })),
  };
}

const wrapOk = w => Array.isArray(w) && w.length === 2 && w.every(v => v === 0 || v === 1 || v === 2);
const powerOfTwo = v => Number.isInteger(v) && v >= 8 && v <= 512 && (v & (v - 1)) === 0;
// Models in a level file, checked (not read: that's left to decodeModel).
function cleanUserModels(input) {
  const out = [], seen = new Set();
  for (const model of (Array.isArray(input) ? input : []).slice(0, MAX_MODELS * 2)) {
    if (!model || !isUserModel(model.id) || seen.has(model.id) || !Array.isArray(model.parts) || !model.parts.length || model.parts.length > MAX_PARTS) continue;
    const parts = model.parts.map(part => part && ['png', 'position', 'normal', 'uv', 'color', 'index'].every(k => typeof part[k] === 'string')
      ? { png: part.png, cutout: Boolean(part.cutout), ...(part.unlit ? { unlit: true } : {}), wrap: wrapOk(part.wrap) ? part.wrap.slice() : [1, 1], position: part.position, normal: part.normal, uv: part.uv, color: part.color, index: part.index } : null);
    if (parts.some(p => !p)) continue;
    // a part with no triangles left has a material and no shape, which crashes the game as the stage loads
    for (let i = parts.length - 1; i >= 0; i--) if (Buffer.from(parts[i].index, 'base64').length < 12) parts.splice(i, 1);
    if (!parts.length) continue;
    const triangles = parts.reduce((n, p) => n + Buffer.from(p.index, 'base64').length / 12, 0);
    if (!(triangles > 0) || triangles > MAX_TRIANGLES) continue;
    seen.add(model.id);
    const size = Array.isArray(model.size) && model.size.length === 3 && model.size.every(v => Number.isFinite(v)) ? model.size.map(v => Math.round(v)) : [0, 0, 0];
    // `separate`: exported as a model file of its own (world-stage.js, SEPARATE_SLOTS), not into the stage's
    // `pieceNames`: names given to its pieces (by piece number) in the catalog
    const names = model.pieceNames && typeof model.pieceNames === 'object' ? Object.entries(model.pieceNames)
      .filter(([g, n]) => /^\d{1,5}$/.test(g) && typeof n === 'string' && n.trim()).slice(0, 4000).map(([g, n]) => [g, n.replace(/[\r\n]+/g, ' ').trim().slice(0, 60)]) : [];
    out.push({ id: model.id, label: String(model.label || 'My model').slice(0, 40), triangles: Math.round(triangles), size, parts, ...(model.separate ? { separate: true } : {}), ...names.length ? { pieceNames: Object.fromEntries(names) } : {} });
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

// A level's model as arrays, read once and checked: corners within their part, pictures as the game needs.
const decoded = new Map();
function decodeModel(model) {
  if (decoded.has(model.id)) return decoded.get(model.id);
  if (decoded.size > 32) decoded.delete(decoded.keys().next().value);
  const parts = model.parts.map(part => {
    const position = typed(part.position, Float32Array), normal = typed(part.normal, Float32Array), uv = typed(part.uv, Float32Array);
    const color = typed(part.color, Uint8Array), index = typed(part.index, Uint32Array), count = position ? position.length / 3 : 0;
    if (!position || position.length % 3 || normal?.length !== position.length || uv?.length !== count * 2 || color?.length !== count * 4 || !index || index.length % 3
      || index.some(v => v >= count) || !position.every(Number.isFinite) || !uv.every(Number.isFinite))
      throw new Error(`${model.label}: the model in this level file is damaged.`);
    const texture = readPng(Buffer.from(part.png, 'base64'));
    if (!powerOfTwo(texture.width) || !powerOfTwo(texture.height)) throw new Error(`${model.label}: its textures' sides must be powers of two from 8 to 512.`);
    return { texture, cutout: part.cutout, unlit: part.unlit, wrap: wrapOk(part.wrap) ? part.wrap : [1, 1], position, normal, uv, color, index };
  });
  const out = { ...model, parts };
  decoded.set(model.id, out);
  return out;
}


// A model's pieces: its triangles that touch (share a corner's place, across its parts) together, biggest first.
// [{ triangles, parts: [{ part, index }] }], each a piece that can be placed on its own (a piece's `group`).
const pieceCache = new Map();
function modelPieces(model) {
  const m = decodeModel(model);
  if (pieceCache.has(m.id)) return pieceCache.get(m.id);
  if (pieceCache.size > 32) pieceCache.delete(pieceCache.keys().next().value);
  const ids = new Map(), parent = [];
  const idOf = (P, v) => { const key = `${Math.round(P[v * 3] * 10)},${Math.round(P[v * 3 + 1] * 10)},${Math.round(P[v * 3 + 2] * 10)}`; if (!ids.has(key)) { ids.set(key, parent.length); parent.push(parent.length); } return ids.get(key); };
  const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const corner = m.parts.map(part => Array.from(part.index, v => idOf(part.position, v)));
  corner.forEach(c => { for (let t = 0; t < c.length; t += 3) { const a = find(c[t]); parent[find(c[t + 1])] = a; parent[find(c[t + 2])] = find(a); } });
  const groups = new Map();
  corner.forEach((c, pi) => { for (let t = 0; t < c.length; t += 3) {
    const root = find(c[t]);
    if (!groups.has(root)) groups.set(root, m.parts.map(() => []));
    groups.get(root)[pi].push(t / 3);
  } });
  // Bits that make one thing together without touching (a carpet's pattern laid on it, a window's frame round its
  // glass) are one piece: a bit mostly inside another's box (grown by 10) goes with it, the smaller into the bigger
  const bits = [...groups.values()].map(byPart => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    byPart.forEach((list, i) => { const part = m.parts[i]; for (const t of list) for (let k = 0; k < 3; k++) { const v = part.index[t * 3 + k]; for (let a = 0; a < 3; a++) { const x = part.position[v * 3 + a]; if (x < lo[a]) lo[a] = x; if (x > hi[a]) hi[a] = x; } } });
    return { byPart, lo, hi, size: (hi[0] - lo[0] + 20) * (hi[1] - lo[1] + 20) * (hi[2] - lo[2] + 20) };
  }).sort((a, b) => b.size - a.size);
  // ... and bits stacked on one another (a tree's tiers on its trunk, a snowman's balls, a lamp on its post): one
  // standing over the other's footprint (most of it within the other's) and touching it, above or below
  const owner = bits.map((_, i) => i);
  const top = i => { while (owner[i] !== i) i = owner[i]; return i; };
  const GROW = 10, MOSTLY = 0.5, OVER = 0.8;
  const join = (i, j) => { const a = top(i), b = top(j); if (a !== b) owner[Math.max(a, b)] = Math.min(a, b); };
  if (bits.length <= 4000) for (let i = 1; i < bits.length; i++) {
    const a = bits[i];
    for (let j = 0; j < i; j++) {
      const b = bits[j];
      const o = [0, 1, 2].map(k => Math.min(a.hi[k] + GROW, b.hi[k] + GROW) - Math.max(a.lo[k] - GROW, b.lo[k] - GROW));
      if (o[0] <= 0 || o[1] <= 0 || o[2] <= 0) continue;
      if (o[0] * o[1] * o[2] >= MOSTLY * a.size) { join(i, j); continue; }
      const foot = (o[0] * o[2]) / Math.min((a.hi[0] - a.lo[0] + 2 * GROW) * (a.hi[2] - a.lo[2] + 2 * GROW), (b.hi[0] - b.lo[0] + 2 * GROW) * (b.hi[2] - b.lo[2] + 2 * GROW));
      if (foot >= OVER) join(i, j);
    }
  }
  const merged = new Map();
  bits.forEach((bit, i) => {
    const r = top(i);
    if (!merged.has(r)) merged.set(r, m.parts.map(() => []));
    bit.byPart.forEach((list, p) => merged.get(r)[p].push(...list));
  });
  const out = [...merged.values()].map(byPart => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    byPart.forEach((list, i) => { const part = m.parts[i]; for (const t of list) for (let k = 0; k < 3; k++) { const v = part.index[t * 3 + k]; for (let a = 0; a < 3; a++) { const x = part.position[v * 3 + a]; if (x < lo[a]) lo[a] = x; if (x > hi[a]) hi[a] = x; } } });
    // the same thing again elsewhere in the model (as many triangles of each picture, as big each way): one kind
    const size = hi.map((x, a) => x - lo[a]);
    const kind = `${byPart.map(l => l.length).join(',')}|${size.map(x => Math.round(x / 10)).sort((a, b) => a - b).join(',')}`;
    return { triangles: byPart.reduce((n, l) => n + l.length, 0), byPart, lo, hi, kind };
  })
    .sort((a, b) => b.triangles - a.triangles || a.byPart.findIndex(l => l.length) - b.byPart.findIndex(l => l.length) || (a.byPart.find(l => l.length)[0] - b.byPart.find(l => l.length)[0]));
  const first = new Map();
  out.forEach((piece, g) => { if (!first.has(piece.kind)) first.set(piece.kind, g); piece.same = first.get(piece.kind); });
  pieceCache.set(m.id, out);
  return out;
}
// The model with only one of its pieces (its parts without that piece's triangles left out).
function modelPiece(model, group) {
  const m = decodeModel(model), piece = modelPieces(model)[group];
  if (!piece) return m;
  const parts = m.parts.flatMap((part, i) => {
    const list = piece.byPart[i];
    if (!list.length) return [];
    // only its own corners (the part's others left out: a preview framed them all, the piece a speck in it), moved so it
    // stands on its own middle where it's placed, not where it was in the whole model
    const at = [(piece.lo[0] + piece.hi[0]) / 2, piece.lo[1], (piece.lo[2] + piece.hi[2]) / 2];
    const remap = new Map(), index = new Uint32Array(list.length * 3);
    list.forEach((t, k) => { for (let c = 0; c < 3; c++) { const v = part.index[t * 3 + c]; if (!remap.has(v)) remap.set(v, remap.size); index[k * 3 + c] = remap.get(v); } });
    const n = remap.size, position = new Float32Array(n * 3), normal = new Float32Array(n * 3), uv = new Float32Array(n * 2), color = new Uint8Array(n * 4);
    for (const [v, w] of remap) {
      for (let a = 0; a < 3; a++) { position[w * 3 + a] = part.position[v * 3 + a] - at[a]; normal[w * 3 + a] = part.normal[v * 3 + a]; }
      uv[w * 2] = part.uv[v * 2]; uv[w * 2 + 1] = part.uv[v * 2 + 1];
      for (let a = 0; a < 4; a++) color[w * 4 + a] = part.color[v * 4 + a];
    }
    return [{ ...part, position, normal, uv, color, index }];
  });
  return { ...m, parts };
}

module.exports = { modelPieces, modelPiece, MODEL_ID, MAX_MODELS, MAX_TRIANGLES, isUserModel, readGlb, encodeModel, cleanUserModels, decodeModel };
