'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const archive = require('../src/archive');
const levelPatch = require('../src/level-patch');

const arc = (files, syncIds = true) => {
  const tree = { root: { name: 'scene', entries: [] }, syncIds };
  for (const [name, data] of Object.entries(files)) archive.treePut(tree, name, Buffer.from(data));
  return archive.writeTree(tree);
};

test('a level patch carries only what is not on the disc, and builds the same archives from it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-level-patch-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const disc = [arc({ 'map/map.bmd': 'the game\'s map', 'map/map.col': 'the game\'s ground' }), Buffer.from('not an archive')];
  const level = path.join(dir, 'level'), out = path.join(dir, 'out');
  fs.mkdirSync(level);
  fs.writeFileSync(path.join(level, 'stage0.szs'), archive.yaz0Encode(arc({ 'map/map.bmd': 'the game\'s map', 'map/scene.bin': 'the maker\'s objects' })));
  fs.writeFileSync(path.join(level, 'stage1.szs'), arc({ 'map/map.col': 'the game\'s ground' }));
  fs.writeFileSync(path.join(level, 'level.ini'), 'id = test-level\nname = Test\n');
  const { patch, kept, carried } = levelPatch.make(level, disc);
  assert.equal(kept, 2);
  assert.equal(carried, 1);
  assert.ok(!JSON.stringify(patch).includes(Buffer.from('the game\'s map').toString('base64')), 'the game\'s own file is not in it');
  const round = JSON.parse(JSON.stringify(patch));
  assert.ok(levelPatch.isPatch(round));
  levelPatch.build(round, disc, out);
  for (const stage of ['stage0.szs', 'stage1.szs']) {
    const want = archive.rarc(fs.readFileSync(path.join(level, stage))), got = archive.rarc(fs.readFileSync(path.join(out, stage)));
    assert.deepEqual([...got.keys()], [...want.keys()]);
    for (const [name, data] of want) assert.ok(got.get(name).equals(data), `${stage} ${name}`);
  }
  assert.equal(fs.readFileSync(path.join(out, 'level.ini'), 'utf8'), 'id = test-level\nname = Test\n');
  assert.throws(() => levelPatch.build(round, [arc({ 'x': 'another game' })], path.join(dir, 'none')), /missing 2 of the files/);
});
