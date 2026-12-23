'use strict';

// The patches in test/xdelta were made by xdelta3 3.3.0 from made-up data (old.bin): lzma.xdelta with its LZMA packing
// and several windows (-S lzma -W 16384), plain.xdelta with none (-S none).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const xdelta = require('../src/xdelta');

const fixture = name => path.join(__dirname, 'xdelta', name);
const OLD = fs.readFileSync(fixture('old.bin'));
const NEW_SIZE = 67394, NEW_SHA256 = 'c9c8ee143d0bfe002e67ba25d38783de6c899f3fe14bb47aeefdcb7e50fa9bf6';
const from = data => ({ size: data.length, read: (offset, length) => data.subarray(offset, offset + length) });
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-xdelta-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

for (const name of ['lzma.xdelta', 'plain.xdelta']) test(`applies ${name} as xdelta3 does`, t => {
  const out = path.join(folder(t), 'new.bin'), progress = [];
  assert.equal(xdelta.applyPatch(fixture(name), from(OLD), out, (done, total) => progress.push([done, total])), NEW_SIZE);
  assert.equal(sha256(fs.readFileSync(out)), NEW_SHA256);
  const size = fs.statSync(fixture(name)).size;
  assert.deepEqual(progress.at(-1), [size, size]);
});

test('says when the patch was made from another file, and leaves nothing behind', t => {
  const out = path.join(folder(t), 'new.bin'), other = Buffer.from(OLD);
  for (let i = 0; i < other.length; i += 50) other[i] ^= 1;
  for (const source of [other, OLD.subarray(0, 100)])
    assert.throws(() => xdelta.applyPatch(fixture('lzma.xdelta'), from(source), out), error => error.wrongSource === true);
  assert.equal(fs.existsSync(out), false);
});

test('never writes over a file that is there', t => {
  const out = path.join(folder(t), 'new.bin');
  fs.writeFileSync(out, 'mine');
  assert.throws(() => xdelta.applyPatch(fixture('lzma.xdelta'), from(OLD), out), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(out, 'utf8'), 'mine');
});

test('refuses damaged, cut off and other files', t => {
  const dir = folder(t), patch = fs.readFileSync(fixture('lzma.xdelta')), file = path.join(dir, 'bad.xdelta'), out = path.join(dir, 'new.bin');
  const apply = data => { fs.writeFileSync(file, data); xdelta.applyPatch(file, from(OLD), out); };
  assert.throws(() => apply(Buffer.from('PK\x03\x04 not a patch')), /not an xdelta patch/);
  assert.throws(() => apply(patch.subarray(0, patch.length - 40)), /damaged or incomplete/);
  const other = Buffer.from(patch); other[5] = 1; // packed another way (DJW)
  assert.throws(() => apply(other), /can't read/);
  for (let at = 5; at < patch.length; at += 97) {
    const bad = Buffer.from(patch); bad[at] ^= 0x55;
    // (a byte in the names it keeps changes nothing)
    try { apply(bad); assert.equal(sha256(fs.readFileSync(out)), NEW_SHA256); fs.rmSync(out); }
    catch (error) { assert.ok(!(error instanceof TypeError || error instanceof RangeError || error.code === 'ERR_ASSERTION'), `byte ${at}: ${error.stack}`); }
    assert.equal(fs.existsSync(out), false);
  }
});

test('tells the names a patch keeps', () => {
  const about = xdelta.describe(fixture('lzma.xdelta'));
  assert.equal(about.secondary, 2);
  assert.equal(about.target, 'sn');
  assert.equal(about.source, 'so');
});

test('a window may name more of the old file than there is, if it copies none of that', t => {
  // one window: a range of 200 bytes from an old file of 100, copying `length` bytes from its start
  const patch = length => { const out = path.join(folder(t), 'p.xdelta');
    fs.writeFileSync(out, Buffer.from([0xd6, 0xc3, 0xc4, 0, 0, 1, 0x81, 0x48, 0, 8, length, 0, 0, 2, 1, 19, length, 0])); return out; };
  const old = Buffer.from(Array.from({ length: 100 }, (_, i) => i)), seen = [];
  xdelta.applyWindows(patch(100), from(old), bytes => seen.push(Buffer.from(bytes)));
  assert.deepEqual(seen, [old]);
  assert.throws(() => xdelta.applyWindows(patch(101), from(old), () => {}), error => error.wrongSource === true);
});
