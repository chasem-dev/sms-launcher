'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const pd = require('../src/patch-download');

// A zip of { name: data }, each entry deflated or stored, as zip tools write them.
function makeZip(files, deflate = true) {
  const locals = [], central = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const packed = deflate ? zlib.deflateRawSync(data) : data, n = Buffer.from(name);
    const crc = zlib.crc32 ? zlib.crc32(data) : 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc >>> 0, 14); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46); dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(deflate ? 8 : 0, 10);
    dir.writeUInt32LE(crc >>> 0, 16); dir.writeUInt32LE(packed.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(at, 42);
    locals.push(local, n, packed); central.push(dir, n);
    at += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}
const vcdiff = text => Buffer.concat([Buffer.from([0xd6, 0xc3, 0xc4, 0]), Buffer.from(text.repeat(2000))]);

test('a downloaded zip gives up its xdelta patch: the only one, or the one named, deflated or stored', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-dl-'));
  const one = path.join(dir, 'one.zip'), out = path.join(dir, 'out.xdelta');
  fs.writeFileSync(one, makeZip({ 'Readme.txt': Buffer.from('hi'), 'Yoshis Dreamscape/patch.xdelta': vcdiff('yoshi') }));
  await pd.extractPatch(one, out);
  assert.deepEqual(fs.readFileSync(out), vcdiff('yoshi'));
  const several = path.join(dir, 'several.zip');
  fs.writeFileSync(several, makeZip({ 'Sunburn (120 Shines).xdelta': vcdiff('120'), 'Sunburn (70 Shines).xdelta': vcdiff('70'), '__MACOSX/._x.xdelta': Buffer.from('x') }, false));
  await assert.rejects(pd.extractPatch(several, out), /holds 2 xdelta patches/);
  await pd.extractPatch(several, out, '70 shines');
  assert.deepEqual(fs.readFileSync(out), vcdiff('70'));
  await assert.rejects(pd.extractPatch(several, out, 'shadow'), /none with "shadow"/);
  fs.writeFileSync(path.join(dir, 'none.zip'), makeZip({ 'a.txt': Buffer.from('a') }));
  await assert.rejects(pd.extractPatch(path.join(dir, 'none.zip'), out), /has no xdelta patch/);
  fs.writeFileSync(path.join(dir, 'x.7z'), Buffer.from("7z\xbc\xaf'\x1c", 'latin1'));
  await assert.rejects(pd.extractPatch(path.join(dir, 'x.7z'), out), /neither a zip nor an xdelta/);
  // a download that is the patch itself
  fs.writeFileSync(path.join(dir, 'raw'), vcdiff('raw'));
  await pd.extractPatch(path.join(dir, 'raw'), out);
  assert.deepEqual(fs.readFileSync(out), vcdiff('raw'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ModDB\'s download page leads to its file', async () => {
  const page = '<a href="/downloads/mirror/199261/130/0c4a6ea1b8b4b6c5f6d93fb12c1e3d23/?referer=x&amp;y=1" class="buttondownload">download</a>';
  assert.equal(pd.moddbMirror(page), 'https://www.moddb.com/downloads/mirror/199261/130/0c4a6ea1b8b4b6c5f6d93fb12c1e3d23/?referer=x&y=1');
  assert.equal(pd.moddbMirror('<p>nothing</p>'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-dl-'));
  const asked = [];
  const fetch = async url => {
    asked.push(url);
    if (url.includes('/start/')) return new Response(page, { headers: { 'content-type': 'text/html' } });
    return new Response(makeZip({ 'p.xdelta': vcdiff('m') }), { headers: { 'content-type': 'application/zip' } });
  };
  const file = path.join(dir, 'got');
  const seen = [];
  await pd.download('https://www.moddb.com/downloads/start/199261', file, fetch, percent => seen.push(percent));
  assert.equal(asked.length, 2);
  await pd.extractPatch(file, path.join(dir, 'p.xdelta'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'p.xdelta')), vcdiff('m'));
  await assert.rejects(pd.download('https://example.com/x', file, async () => new Response('no', { status: 404 })), /404/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Google Drive share link is downloaded through its download link and its download-anyway page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-dl-'));
  const asked = [];
  const page = '<form id="download-form" action="https://drive.usercontent.google.com/download" method="get"><input type="hidden" name="id" value="1oJQpr4gxgAyoTSQHjd85saYRKmfofknP"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="u1"></form>';
  const fetch = async url => {
    asked.push(url);
    if (asked.length === 1) return new Response(page, { headers: { 'content-type': 'text/html' } });
    return new Response(vcdiff('drive'), { headers: { 'content-type': 'application/octet-stream' } });
  };
  const file = path.join(dir, 'got');
  await pd.download('https://drive.google.com/file/d/1oJQpr4gxgAyoTSQHjd85saYRKmfofknP/view?usp=sharing', file, fetch);
  assert.match(asked[0], /^https:\/\/drive\.usercontent\.google\.com\/download\?id=1oJQpr4gxgAyoTSQHjd85saYRKmfofknP/);
  assert.match(asked[1], /uuid=u1/);
  await pd.extractPatch(file, path.join(dir, 'p.xdelta'));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'p.xdelta')), vcdiff('drive'));
  fs.rmSync(dir, { recursive: true, force: true });
});
