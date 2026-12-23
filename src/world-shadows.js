'use strict';
// Baked shadows, as they were made for Christmas Mountain's Workshop and Ice Cave: each thing standing on a level's
// own models casts its shadow along the sun onto the floor under it, and the shadow is a patch of that floor's own
// picture laid just over it, darker inside and fading out at its rim (soft) or not (hard). They all go into one model of
// their own ("Baked shadows"), so the level's models are left as they are.

const userModels = require('./world-model');

const FLOOR_SLOPE = 0.8;  // faces this flat (their normal's height) are floors a shadow can lie on
const GRID = 400;
const MAX_PARTS = 32, MAX_TRIANGLES = 100000;

function placer(piece) {
  const yaw = (piece.yaw || 0) * Math.PI / 180, c = Math.cos(yaw), s = Math.sin(yaw), k = piece.scale || 1, p = piece.position || [0, 0, 0];
  return (x, y, z) => [p[0] + (x * c + z * s) * k, p[1] + y * k, p[2] + (-x * s + z * c) * k];
}

// A placed model's triangles in the world, part by part (a piece of a model: only its own, standing on its middle).
function placedParts(stored, piece) {
  const decoded = userModels.decodeModel(stored);
  const bit = Number.isInteger(piece.group) ? userModels.modelPieces(stored)[piece.group] : null;
  if (Number.isInteger(piece.group) && !bit) return [];
  const at = bit ? [(bit.lo[0] + bit.hi[0]) / 2, bit.lo[1], (bit.lo[2] + bit.hi[2]) / 2] : [0, 0, 0];
  const place = placer(piece);
  return decoded.parts.map((part, i) => {
    const raw = stored.parts[i];
    const tris = bit ? (bit.byPart[i] || []) : Array.from({ length: part.index.length / 3 }, (_, t) => t);
    const P = part.position, world = new Float32Array(P.length);
    for (let v = 0; v < P.length / 3; v++) world.set(place(P[v * 3] - at[0], P[v * 3 + 1] - at[1], P[v * 3 + 2] - at[2]), v * 3);
    return { raw, part, world, tris };
  });
}

class Floors {
  constructor() { this.f = []; this.grid = new Map(); }
  add(key, raw, part, world, t) {
    const I = part.index, a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
    const p = [a, b, c].map(v => [world[v * 3], world[v * 3 + 1], world[v * 3 + 2]]);
    const e1 = [0, 1, 2].map(j => p[1][j] - p[0][j]), e2 = [0, 1, 2].map(j => p[2][j] - p[0][j]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...n);
    if (l < 1e-3 || Math.abs(n[1]) / l < FLOOR_SLOPE) return;
    const id = this.f.length;
    this.f.push({ key, p, uv: [a, b, c].map(v => [part.uv[v * 2], part.uv[v * 2 + 1]]), color: [a, b, c].map(v => [0, 1, 2, 3].map(j => part.color[v * 4 + j])) });
    const x0 = Math.floor(Math.min(...p.map(q => q[0])) / GRID), x1 = Math.floor(Math.max(...p.map(q => q[0])) / GRID);
    const z0 = Math.floor(Math.min(...p.map(q => q[2])) / GRID), z1 = Math.floor(Math.max(...p.map(q => q[2])) / GRID);
    for (let gx = x0; gx <= x1; gx++) for (let gz = z0; gz <= z1; gz++) {
      const k = `${gx},${gz}`;
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(id);
    }
  }
  // the highest floor under (x, z) between y - tol - below and y + tol: [face, barycentric, height]
  at(x, z, y, tol, below = 0, key = null) {
    let best = null;
    for (const id of this.grid.get(`${Math.floor(x / GRID)},${Math.floor(z / GRID)}`) || []) {
      const f = this.f[id];
      if (key !== null && f.key !== key) continue;
      const [A, B, C] = f.p, v0 = [B[0] - A[0], B[2] - A[2]], v1 = [C[0] - A[0], C[2] - A[2]], v2 = [x - A[0], z - A[2]];
      const den = v0[0] * v1[1] - v1[0] * v0[1];
      if (Math.abs(den) < 1e-9) continue;
      const u = (v2[0] * v1[1] - v1[0] * v2[1]) / den, w = (v0[0] * v2[1] - v2[0] * v0[1]) / den;
      if (u < -1e-4 || w < -1e-4 || u + w > 1 + 1e-4) continue;
      const bc = [1 - u - w, u, w], h = bc[0] * A[1] + bc[1] * B[1] + bc[2] * C[1];
      if (h < y - tol - below || h > y + tol) continue;
      if (!best || h > best[2]) best = [id, bc, h];
    }
    return best;
  }
}

// a model's connected shapes (triangles sharing corners, or corners in the same place across its parts)
const shapeCache = new WeakMap();
function shapesOf(stored, entries) {
  const key = entries;
  if (shapeCache.has(key)) return shapeCache.get(key);
  const parent = new Map(), find = a => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  const unite = (a, b) => { a = find(a); b = find(b); if (a !== b) parent.set(a, b); };
  const byPlace = new Map();
  entries.forEach(({ part, world, tris }, pi) => {
    for (const t of tris) for (let j = 0; j < 3; j++) {
      const v = part.index[t * 3 + j], id = `${pi}:${v}`;
      if (!parent.has(id)) {
        parent.set(id, id);
        const place = `${Math.round(world[v * 3])},${Math.round(world[v * 3 + 1])},${Math.round(world[v * 3 + 2])}`;
        if (byPlace.has(place)) unite(id, byPlace.get(place)); else byPlace.set(place, id);
      }
      if (j) unite(id, `${pi}:${part.index[t * 3]}`);
    }
  });
  const groups = new Map();
  entries.forEach(({ part, world, tris }, pi) => {
    for (const t of tris) {
      const root = find(`${pi}:${part.index[t * 3]}`);
      if (!groups.has(root)) groups.set(root, []);
      const g = groups.get(root);
      for (let j = 0; j < 3; j++) { const v = part.index[t * 3 + j]; g.push(world[v * 3], world[v * 3 + 1], world[v * 3 + 2]); }
    }
  });
  const out = [...groups.values()];
  shapeCache.set(key, out);
  return out;
}

function hull(points) { // 2D convex hull (monotone chain), anticlockwise
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// The shadows model of a level: { model, shadows, skipped } (model null: no shadow could be placed).
// opts: { az, el } where the sun stands (degrees), strength (0..1, how dark inside), soft (a fading rim).
function bakeShadows(project, opts) {
  const DEG = Math.PI / 180, az = (Number(opts.az) || 0) * DEG, el = Math.max(5, Math.min(89, Number(opts.el) || 50)) * DEG;
  const L = [-Math.sin(az) * Math.cos(el), -Math.sin(el), -Math.cos(az) * Math.cos(el)]; // the light's way, down
  const strength = Math.max(0.05, Math.min(0.9, Number(opts.strength) || 0.5));
  const models = new Map((project.models || []).filter(m => !/^Baked shadows/.test(m.label || '')).map(m => [m.id, m]));
  const pieces = (project.pieces || []).filter(p => p.kind === 'model' && !p.hidden && models.has(p.ref));
  const floors = new Floors(), casters = [];
  for (const piece of pieces) {
    const stored = models.get(piece.ref);
    let entries;
    try { entries = placedParts(stored, piece); } catch (_) { continue; }
    entries.forEach(({ raw, part, world, tris }) => {
      const key = JSON.stringify([raw.png.length, raw.png.slice(0, 48), raw.png.slice(-48), (raw.wrap || [1, 1]).join(','), Boolean(raw.cutout)]);
      floors.keys ||= new Map();
      if (!floors.keys.has(key)) floors.keys.set(key, raw);
      for (const t of tris) floors.add(key, raw, part, world, t);
    });
    for (const V of shapesOf(stored, entries)) casters.push(V);
  }
  const out = new Map();
  let made = 0, skipped = 0;
  const hor = Math.hypot(L[0], L[2]), dirX = L[0] / hor, dirZ = L[2] / hor, per = hor / -L[1];
  for (const V of casters) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < V.length; i += 3) for (let j = 0; j < 3; j++) { lo[j] = Math.min(lo[j], V[i + j]); hi[j] = Math.max(hi[j], V[i + j]); }
    const h = hi[1] - lo[1], ex = hi[0] - lo[0], ez = hi[2] - lo[2];
    if (h < 20 || Math.max(ex, ez) > 3000 || Math.min(ex, ez) < 8) continue;
    const ctr = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const f0 = floors.at(ctr[0], ctr[2], lo[1], 6, 1500) || floors.at(ctr[0], ctr[2], hi[1], 6, h + 1500);
    if (!f0) { skipped++; continue; }
    const fy = f0[2], key = floors.f[f0[0]].key;
    const pts = [];
    for (let i = 0; i < V.length; i += 3) {
      const up = V[i + 1] - fy;
      if (up < 40) pts.push([V[i], V[i + 2]]);
      const d = Math.max(0, Math.min(900, up * per));
      pts.push([V[i] + d * dirX, V[i + 2] + d * dirZ]);
    }
    let inner = hull(pts);
    if (inner.length < 3) continue;
    if (inner.length > 14) inner = Array.from({ length: 14 }, (_, i) => inner[Math.round(i * (inner.length - 1) / 13)]);
    const k = inner.length, c2 = [inner.reduce((s, q) => s + q[0], 0) / k, inner.reduce((s, q) => s + q[1], 0) / k];
    const margin = opts.soft ? Math.max(25, Math.min(140, 0.15 * h)) : 6;
    const outer = inner.map(q => { const d = Math.hypot(q[0] - c2[0], q[1] - c2[1]) || 1; return [q[0] + (q[0] - c2[0]) / d * margin, q[1] + (q[1] - c2[1]) / d * margin]; });
    let ring = [c2, ...inner, ...outer];
    const look = ring.map(q => floors.at(q[0], q[1], fy, 60, 60, key));
    if (!look[0] || look.slice(1, k + 1).filter(Boolean).length < 2) { skipped++; continue; }
    const gone = new Set(look.map((l, j) => l ? -1 : j).filter(j => j >= 0));
    const yr = 1.0 + (made % 4) * 0.2, yc = 1.8 + (made % 5) * 0.25; made++;
    if (!out.has(key)) out.set(key, { P: [], UV: [], C: [], I: [] });
    const sh = out.get(key), base = sh.P.length / 3;
    ring.forEach((q, j) => {
      const l = look[j] || look[0], f = floors.f[l[0]], bc = l[1];
      const dark = j <= k ? 1 - strength : 1;
      sh.P.push(q[0], l[2] + (j <= k ? yc : yr), q[1]);
      sh.UV.push(bc[0] * f.uv[0][0] + bc[1] * f.uv[1][0] + bc[2] * f.uv[2][0], bc[0] * f.uv[0][1] + bc[1] * f.uv[1][1] + bc[2] * f.uv[2][1]);
      for (let c = 0; c < 3; c++) sh.C.push(Math.round((bc[0] * f.color[0][c] + bc[1] * f.color[1][c] + bc[2] * f.color[2][c]) * dark));
      sh.C.push(255);
    });
    const add = t => {
      if (t.some(v => gone.has(v))) return;
      const p = t.map(v => [sh.P[(base + v) * 3], sh.P[(base + v) * 3 + 2]]);
      const ny = (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]) - (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]); // its normal's height (facing up: positive)
      sh.I.push(...(ny < 0 ? [t[0], t[2], t[1]] : t).map(v => base + v));
    };
    for (let j = 0; j < k; j++) {
      const a = 1 + j, b = 1 + (j + 1) % k;
      add([0, a, b]); add([a, k + a, k + b]); add([a, k + b, b]);
    }
  }
  // the most used floors' pictures first: a model holds 32
  const kept = [...out.entries()].filter(([, sh]) => sh.I.length).sort((a, b) => b[1].I.length - a[1].I.length).slice(0, MAX_PARTS);
  let triangles = 0;
  const b64 = (Type, a) => Buffer.from(Type.from(a).buffer).toString('base64');
  const parts = [];
  for (const [key, sh] of kept) {
    if (triangles + sh.I.length / 3 > MAX_TRIANGLES) break;
    triangles += sh.I.length / 3;
    const raw = floors.keys.get(key), n = sh.P.length / 3;
    parts.push({ png: raw.png, cutout: Boolean(raw.cutout), wrap: raw.wrap || [1, 1], position: b64(Float32Array, sh.P), normal: b64(Float32Array, Array.from({ length: n }, () => [0, 1, 0]).flat()),
      uv: b64(Float32Array, sh.UV), color: b64(Uint8Array, sh.C), index: b64(Uint32Array, sh.I) });
  }
  if (!parts.length) return { model: null, shadows: made, skipped };
  const id = `model-${require('crypto').randomBytes(6).toString('hex')}`;
  return { model: { id, label: 'Baked shadows', triangles, size: [0, 0, 0], parts }, shadows: made, skipped };
}

module.exports = { bakeShadows };
