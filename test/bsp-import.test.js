'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bspImport = require('../src/bsp-import');

test('LZMA: Valve\'s compressed lumps decode', () => {
  const blob = Buffer.from('XQAAAQAAJBlJmG8QEMigHrj1pbtTVTGCQ7L+ONHCS475zNZmItQeJID+9NkUnjysEDqxVpomPt1ptGJHF10EVTf3C3rVA6oQXkGkCy9LzJHwkm4g/8SIVAEJjkdUNRrRkoR5zrinQSuYdJFWleqftrxyWGMC71J2UHxCz7VewzbPxwe8nWAN0wChRBpI1m90IFstb/4Q+ZoWg76wQtZ4EQBBvTDSticcBNSdZj+Lp7k/LBlWIg9w6FHyJ3gSjqzYVu+KYgdGuXLhN1YetHrUcO+ih+tMBmv0iI6x5xAS7FVKvq6KvrN4OnMbmtSzgCX7BqPTLWkMBUSNEsR3YPCqJZP+yPu+3AH//zKIAAA=', 'base64');
  const expected = Buffer.concat([Buffer.from('Hello Source map! '.repeat(40)), Buffer.from([...Array(256).keys()])]);
  assert.deepEqual(bspImport.lzmaDecode(blob.subarray(0, 5), blob.subarray(5), expected.length), expected);
});

test('VTF: an uncompressed picture reads as RGBA', () => {
  const head = Buffer.alloc(80);
  head.write('VTF\0', 0, 'latin1');
  head.writeUInt32LE(7, 4); head.writeUInt32LE(2, 8); head.writeUInt32LE(80, 12);
  head.writeUInt16LE(2, 16); head.writeUInt16LE(1, 18); head.writeUInt16LE(1, 24);
  head.writeInt32LE(0, 52); head[56] = 1; head.writeInt32LE(-1, 57);
  const vtf = Buffer.concat([head, Buffer.from([255, 0, 0, 255, 0, 0, 255, 128])]);
  const img = bspImport.readVtf(vtf);
  assert.equal(img.width, 2);
  assert.deepEqual([...img.rgba], [255, 0, 0, 255, 0, 0, 255, 128]);
});

// A map of one square floor (a face of four corners) and a player start over it.
function tinyMap() {
  const lump = [];
  const f32 = v => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeFloatLE(x, 4 * i)); return b; };
  const i32 = v => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeInt32LE(x, 4 * i)); return b; };
  lump[0] = Buffer.from('{\n"classname" "worldspawn"\n}\n{\n"classname" "info_player_start"\n"origin" "0 0 64"\n"angles" "0 90 0"\n}\n\0', 'latin1');
  lump[1] = Buffer.concat([f32([0, 0, 1, 0]), i32([2])]); // the floor's plane
  lump[3] = f32([-128, -128, 0, 128, -128, 0, 128, 128, 0, -128, 128, 0]);
  const edges = Buffer.alloc(20); [[0, 0], [0, 1], [1, 2], [2, 3], [3, 0]].forEach(([a, b], i) => { edges.writeUInt16LE(a, 4 * i); edges.writeUInt16LE(b, 4 * i + 2); });
  lump[12] = edges;
  lump[13] = i32([-4, -3, -2, -1]); // (clockwise from above, as Source has its faces)
  const face = Buffer.alloc(56); face.writeUInt16LE(0, 0); face.writeInt32LE(0, 4); face.writeInt16LE(4, 8); face.writeInt16LE(0, 10); face.writeInt16LE(-1, 12);
  lump[7] = face;
  lump[6] = Buffer.concat([f32([1 / 4, 0, 0, 0, 0, 1 / 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), i32([0, 0])]);
  lump[2] = Buffer.concat([f32([0.5, 0.25, 0.1]), i32([0, 64, 64, 64, 64])]);
  lump[43] = Buffer.from('BRICK/FLOOR\0', 'latin1'); lump[44] = i32([0]);
  lump[14] = Buffer.concat([f32([-128, -128, 0, 128, 128, 0, 0, 0, 0]), i32([0, 0, 1])]);
  const header = Buffer.alloc(1036);
  header.write('VBSP', 0, 'latin1'); header.writeInt32LE(20, 4);
  const blobs = [];
  let at = header.length;
  for (let i = 0; i < 64; i++) {
    const b = lump[i] || Buffer.alloc(0);
    header.writeInt32LE(at, 8 + 16 * i); header.writeInt32LE(b.length, 12 + 16 * i);
    blobs.push(b); at += b.length;
  }
  return Buffer.concat([header, ...blobs]);
}

test('a Source map comes over as a level: its floor, its own colour, where Mario starts', () => {
  const { level, stats } = bspImport.convert(tinyMap(), { name: 'Tiny', source: 'tiny.bsp' });
  assert.equal(level.format, 'sms-world');
  assert.equal(stats.models, 1);
  const model = level.models[0];
  assert.equal(model.label, 'Tiny: ground and walls');
  assert.equal(model.triangles, 2);
  const pos = new Float32Array(new Uint8Array(Buffer.from(model.parts[0].position, 'base64')).buffer);
  const ys = [...pos].filter((_, i) => i % 3 === 1);
  assert.ok(ys.every(y => y === 0), 'the floor is level, at the map\'s height');
  assert.deepEqual(model.size, [512, 0, 512]); // (twice the map's size)
  // the triangles face up (the game's floors: counter-clockwise from above)
  const idx = new Uint32Array(new Uint8Array(Buffer.from(model.parts[0].index, 'base64')).buffer);
  const p = i => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
  const [a, b, c] = [p(idx[0]), p(idx[1]), p(idx[2])];
  const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  assert.ok(ny > 0);
  assert.deepEqual(level.start.position, [0, 138, 0]);
  assert.equal(level.pieces[0].solid, true);
  assert.ok(level.pieces[0].separate === undefined);
});

test('not a Source map: said plainly', () => {
  assert.throws(() => bspImport.convert(Buffer.alloc(2000)), /isn't a Source engine map/);
});
