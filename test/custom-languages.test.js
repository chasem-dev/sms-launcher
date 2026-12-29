'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const custom = require('../src/custom-languages');
const port = require('../src/port');

// an archive of `dir`'s contents made with the same 7-Zip the launcher unpacks with
async function archive(dir, file) {
  const SevenZip = require('7z-wasm');
  const sz = await SevenZip({ print: () => {}, printErr: () => {} });
  sz.FS.mkdir('/src'); sz.FS.mount(sz.NODEFS, { root: dir }, '/src');
  sz.FS.mkdir('/dst'); sz.FS.mount(sz.NODEFS, { root: path.dirname(file) }, '/dst');
  sz.FS.chdir('/src');
  sz.callMain(['a', '-bd', `/dst/${path.basename(file)}`, '.']);
}

function packFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-'));
  const msg = path.join(dir, 'suomi', 'files', 'data', 'scene', 'bianco0.szs', 'map');
  fs.mkdirSync(msg, { recursive: true });
  fs.writeFileSync(path.join(msg, 'message.bmg'), 'MESGbmg1');
  fs.writeFileSync(path.join(dir, 'suomi', '.release'), '{"name":"another pack"}');
  return dir;
}

for (const ext of ['zip', '7z']) {
  test(`a translation in a ${ext} file is found, named and installed, then copied into the game`, async () => {
    const src = packFolder(), file = path.join(os.tmpdir(), `sms-test-finnish.${ext}`);
    fs.rmSync(file, { force: true });
    await archive(src, file);
    const found = await custom.pick(file);
    assert.equal(found.folder, 'suomi');
    assert.equal(found.code, 'fi');
    assert.equal(found.game, 'sunshine');
    const store = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
    const entry = custom.install(store, found, { code: 'FI', name: 'Suomi', game: 'sunshine' }, ['sv']);
    assert.equal(entry.code, 'fi');
    assert.ok(fs.existsSync(path.join(store, 'fi', 'files', 'data', 'scene', 'bianco0.szs', 'map', 'message.bmg')));
    assert.ok(!fs.existsSync(path.join(store, 'fi', '.release')));
    assert.deepEqual(custom.byCode(store), { fi: { name: 'Suomi', sunshine: true, eclipse: false } });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'root-'));
    assert.equal(custom.copied(store, root, 'fi'), false);
    custom.copyToGame(store, root, 'fi');
    assert.equal(custom.copied(store, root, 'fi'), true);
    assert.ok(!fs.existsSync(path.join(root, 'mods', 'languages', 'fi', 'translation.json')));
    custom.remove(store, 'fi', 'sunshine');
    assert.deepEqual(custom.list(store), []);
  });
}

test('a translation is not installed under a code the launcher has, English, or a bad code', async () => {
  const src = packFolder(), file = path.join(os.tmpdir(), 'sms-test-codes.zip');
  fs.rmSync(file, { force: true });
  await archive(src, file);
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  for (const code of ['sv', 'en', 'x', 'finnish!']) {
    const found = await custom.pick(file);
    assert.throws(() => custom.install(store, found, { code, name: 'Suomi', game: 'sunshine' }, ['sv']));
    custom.discard(found);
  }
});

test('a file with no translation in it is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-'));
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'nothing here');
  const file = path.join(os.tmpdir(), 'sms-test-empty.zip');
  fs.rmSync(file, { force: true });
  await archive(dir, file);
  await assert.rejects(custom.pick(file), /No translation found/);
});

test('an installed translation is offered in the Language setting and played from its own folder', () => {
  port.setCustomLanguages({ fi: { name: 'Suomi', sunshine: true, eclipse: false }, sv: { name: 'Mine', sunshine: true } });
  try {
    assert.ok(port.languageCodes().includes('fi'));
    assert.equal(port.languageCodes().filter(c => c === 'sv').length, 1);   // the launcher's own Svenska stays its own
    assert.equal(port.normalizeSettings({ language: 'fi' }).language, 'fi');
    assert.equal(port.gameLanguage({ language: 'fi', eclipse: false }), 'fi');
    assert.equal(port.gameLanguage({ language: 'fi', eclipse: true }), 'en');   // no Eclipse translation installed
    const choice = port.languageChoices(null).find(c => c.code === 'fi');
    assert.equal(choice.name, 'Suomi');
    assert.equal(choice.custom, true);
  } finally { port.setCustomLanguages({}); }
});

test('the game reads the guesses: a jp folder is Japanese, an eclipse one is for Eclipse', () => {
  assert.equal(custom.guess('/x/jp.rar', '/tmp/x/jp').code, 'ja');
  assert.equal(custom.guess('/x/Korean Eclipse.7z', '/tmp/x/files-root').game, 'eclipse');
  assert.equal(custom.guess('/x/Korean Eclipse.7z', '/tmp/x/files-root').code, 'ko');
});
