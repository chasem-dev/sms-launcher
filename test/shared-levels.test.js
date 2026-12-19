'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const levels = require('../src/shared-levels');

test('the level list keeps only levels it can offer', () => {
  const list = levels.normalizeCatalog([
    { id: 'christmas-mountain', name: 'Christmas Mountain', author: 'Allebale', repository: 'Allebale/christmas-mountain', description: 'Snow\nand Santa' },
    { id: 'christmas-mountain', name: 'Again', repository: 'a/b' },
    { id: '../up', repository: 'a/b' },
    { id: 'no-repo' },
    { id: 'newer', repository: 'a/b', minLauncher: '9.0.0' },
  ], '1.2.0');
  assert.deepEqual(list.map(l => l.id), ['christmas-mountain']);
  assert.equal(list[0].description, 'Snow and Santa');
});

test('installed levels, the downloaded and the player\'s own, and a failed install keeps the old one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-'));
  levels.install(dir, 'snow', { tag: 'v1.0.0' }, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), 'x'); fs.writeFileSync(path.join(out, 'level.ini'), 'name = Snow\nauthor = Me\n'); });
  fs.mkdirSync(path.join(dir, 'mine')); fs.writeFileSync(path.join(dir, 'mine', 'stage0.szs'), 'x');
  assert.throws(() => levels.install(dir, 'snow', { tag: 'v2.0.0' }, () => { throw new Error('no disc'); }), /no disc/);
  const list = levels.installed(dir).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(list.map(l => [l.id, l.name, l.version, l.downloaded]), [['mine', 'mine', '', false], ['snow', 'Snow', '1.0.0', true]]);
  levels.remove(dir, 'snow');
  assert.deepEqual(levels.installed(dir).map(l => l.id), ['mine']);
  assert.throws(() => levels.remove(dir, '..'), /not a level/);
});

const { zip } = require('./zip-fixture');

test('a level list entry may give a download link (a zip of finished levels) instead of a repository', () => {
  const list = levels.normalizeCatalog([
    { id: 'arcade-2', name: 'Arcade 2 levels', download: 'https://drive.google.com/file/d/1Iat2hs7R26qYAlGjbqA2qVPXAX5LuU34/view?usp=sharing', version: '2' },
    { id: 'plain-http', download: 'http://example.com/a.zip' },
  ]);
  assert.deepEqual(list.map(l => [l.id, l.version, l.repository]), [['arcade-2', '2', '']]);
});

test('share links made download links, and Google Drive\'s download-anyway page followed', () => {
  assert.equal(levels.directLink('https://drive.google.com/file/d/1Iat2hs7R26qYAlGjbqA2qVPXAX5LuU34/view?usp=sharing'),
    'https://drive.usercontent.google.com/download?id=1Iat2hs7R26qYAlGjbqA2qVPXAX5LuU34&export=download&confirm=t');
  assert.equal(levels.directLink('https://drive.google.com/open?id=1Iat2hs7R26qYAlGjbqA2qVPXAX5LuU34'),
    'https://drive.usercontent.google.com/download?id=1Iat2hs7R26qYAlGjbqA2qVPXAX5LuU34&export=download&confirm=t');
  assert.equal(levels.directLink('https://www.dropbox.com/s/abc/levels.zip?dl=0'), 'https://www.dropbox.com/s/abc/levels.zip?dl=1');
  assert.equal(levels.directLink('https://example.com/levels.zip'), 'https://example.com/levels.zip');
  const page = '<form id="download-form" action="https://drive.usercontent.google.com/download" method="get"><input type="hidden" name="id" value="abc"><input type="hidden" name="export" value="download"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="u-1"></form>';
  assert.equal(levels.driveConfirm(page), 'https://drive.usercontent.google.com/download?id=abc&export=download&confirm=t&uuid=u-1');
  assert.equal(levels.driveConfirm('<html>nothing</html>'), null);
});

test('a zip of several levels installs each under its own name as one pack; a zip of one under the entry\'s', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-'));
  const file = (name, text) => ({ name, data: Buffer.from(text), deflate: true });
  const pack = zip([
    file('Arcade 2/Level One/level.ini', 'id = level-one\nname = Level One\n'), file('Arcade 2/Level One/stage0.szs', 'a'), file('Arcade 2/Level One/stage1.szs', 'b'),
    file('Arcade 2/Second Level/level.ini', 'name = Second\n'), file('Arcade 2/Second Level/stage0.szs', 'c'),
    file('Arcade 2/readme.txt', 'hi'), file('__MACOSX/Arcade 2/._x', 'junk'),
  ]);
  assert.deepEqual(levels.zipLevels(pack).map(l => [l.id, l.files.map(f => f.name).sort()]), [['level-one', ['level.ini', 'stage0.szs', 'stage1.szs']], ['second-level', ['level.ini', 'stage0.szs']]]);
  assert.deepEqual(levels.installZip(dir, 'arcade-2', { tag: '2' }, pack), ['level-one', 'second-level']);
  assert.equal(fs.readFileSync(path.join(dir, 'level-one', 'stage1.szs'), 'utf8'), 'b');
  assert.deepEqual(levels.installed(dir).map(l => [l.id, l.pack, l.version]).sort(), [['level-one', 'arcade-2', '2'], ['second-level', 'arcade-2', '2']]);
  const one = zip([file('level.ini', 'name = Solo\n'), file('stage0.szs', 'z')]);
  assert.deepEqual(levels.installZip(dir, 'solo', { tag: '1' }, one), ['solo']);
  assert.throws(() => levels.installZip(dir, 'none', {}, zip([file('readme.txt', 'x')])), /no level/);
  levels.remove(dir, 'arcade-2');
  assert.deepEqual(levels.installed(dir).map(l => l.id), ['solo']);
});

test('levels a mod brings are built from its levels/ folder, put aside while it is off and removed with it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-levels-'));
  const levelsDir = path.join(root, 'levels'), modDir = path.join(root, 'christmas');
  fs.mkdirSync(path.join(modDir, 'levels'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'levels', 'Christmas Mountain.smsworld'), JSON.stringify({ name: 'Christmas Mountain' }));
  fs.writeFileSync(path.join(modDir, 'levels', 'notes.txt'), 'not a level');
  fs.writeFileSync(path.join(modDir, 'levels', 'mine.smslevel'), JSON.stringify({ format: 'sms-level' }));
  assert.deepEqual(levels.modLevelFiles(modDir).map(l => l.id), ['christmas-mountain', 'mine']);
  assert.deepEqual(levels.modLevelFiles(path.join(root, 'none')), []);

  // a level of the player's own named as one of the mod's is left alone
  fs.mkdirSync(path.join(levelsDir, 'mine'), { recursive: true }); fs.writeFileSync(path.join(levelsDir, 'mine', 'stage0.szs'), 'own');
  // one downloaded from the Levels page gives way to the mod's
  levels.install(levelsDir, 'christmas-mountain', { tag: 'v1.0.0' }, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), 'catalog'); });

  const builds = [];
  const build = async (input, id, release) => {
    builds.push([id, input.name, release.mod, release.tag]);
    levels.install(levelsDir, id, release, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), `built ${builds.length}`); fs.writeFileSync(path.join(out, 'level.ini'), `name = ${input.name || id}\n`); });
  };
  const mod = { id: 'christmas-additions', name: 'Christmas Additions', version: '1.18.1', dir: modDir, enabled: true };
  let result = await levels.syncModLevels(levelsDir, [mod], build);
  assert.deepEqual(builds, [['christmas-mountain', 'Christmas Mountain', 'christmas-additions', 'v1.18.1']]);
  assert.deepEqual(result.built, ['christmas-mountain']);
  assert.deepEqual(result.skipped.map(s => s.id), ['mine']);
  assert.equal(fs.readFileSync(path.join(levelsDir, 'mine', 'stage0.szs'), 'utf8'), 'own');
  const listed = levels.installed(levelsDir).find(l => l.id === 'christmas-mountain');
  assert.deepEqual([listed.mod, listed.version], ['christmas-additions', '1.18.1']);
  assert.equal(levels.list(levelsDir, { 'christmas-additions': 'Christmas Additions' }).levels.find(l => l.id === 'christmas-mountain').installed.modName, 'Christmas Additions');

  // unchanged: not built again; the mod's file changed: built again
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 1);
  fs.writeFileSync(path.join(modDir, 'levels', 'Christmas Mountain.smsworld'), JSON.stringify({ name: 'Christmas Mountain', v: 2 }));
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);

  // switched off: put aside, out of the game's and the Levels page's sight; on again: back, without building
  await levels.syncModLevels(levelsDir, [{ ...mod, enabled: false }]);
  assert.ok(!fs.existsSync(path.join(levelsDir, 'christmas-mountain')));
  assert.ok(!levels.installed(levelsDir).some(l => l.id === 'christmas-mountain'));
  await levels.syncModLevels(levelsDir, [{ ...mod, enabled: false }], build);
  assert.equal(builds.length, 2);
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);
  assert.equal(fs.readFileSync(path.join(levelsDir, 'christmas-mountain', 'stage0.szs'), 'utf8'), 'built 2');

  // a build that fails is reported, and leaves the rest
  const failing = async () => { throw new Error('no disc'); };
  fs.writeFileSync(path.join(modDir, 'levels', 'Christmas Mountain.smsworld'), JSON.stringify({ name: 'Christmas Mountain', v: 3 }));
  result = await levels.syncModLevels(levelsDir, [mod], failing);
  assert.deepEqual(result.failed.map(f => [f.id, f.error]), [['christmas-mountain', 'no disc']]);
  assert.ok(fs.existsSync(path.join(levelsDir, 'christmas-mountain', 'stage0.szs')));

  // the mod removed: its levels go, the player's own stays
  await levels.syncModLevels(levelsDir, []);
  assert.deepEqual(levels.installed(levelsDir).map(l => l.id), ['mine']);
  fs.rmSync(root, { recursive: true, force: true });
});
