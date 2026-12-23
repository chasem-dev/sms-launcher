'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const levels = require('../src/shared-levels');

test('the level list keeps only levels it can offer', () => {
  const list = levels.normalizeCatalog([
    { id: 'snow-mountain', name: 'Snow Mountain', author: 'Allebale', repository: 'Allebale/snow-mountain', description: 'Snow\nand Santa' },
    { id: 'snow-mountain', name: 'Again', repository: 'a/b' },
    { id: '../up', repository: 'a/b' },
    { id: 'no-repo' },
    { id: 'newer', repository: 'a/b', minLauncher: '9.0.0' },
  ], '1.2.0');
  assert.deepEqual(list.map(l => l.id), ['snow-mountain']);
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
    { id: 'level-pack', name: 'A level pack', download: 'https://drive.google.com/file/d/0ExampleLevelPack0/view?usp=sharing', version: '2' },
    { id: 'plain-http', download: 'http://example.com/a.zip' },
  ]);
  assert.deepEqual(list.map(l => [l.id, l.version, l.repository]), [['level-pack', '2', '']]);
});

test('share links made download links, and Google Drive\'s download-anyway page followed', () => {
  assert.equal(levels.directLink('https://drive.google.com/file/d/0ExampleLevelPack0/view?usp=sharing'),
    'https://drive.usercontent.google.com/download?id=0ExampleLevelPack0&export=download&confirm=t');
  assert.equal(levels.directLink('https://drive.google.com/open?id=0ExampleLevelPack0'),
    'https://drive.usercontent.google.com/download?id=0ExampleLevelPack0&export=download&confirm=t');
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
    file('Level Pack/Level One/level.ini', 'id = level-one\nname = Level One\n'), file('Level Pack/Level One/stage0.szs', 'a'), file('Level Pack/Level One/stage1.szs', 'b'),
    file('Level Pack/Second Level/level.ini', 'name = Second\n'), file('Level Pack/Second Level/stage0.szs', 'c'),
    file('Level Pack/readme.txt', 'hi'), file('__MACOSX/Level Pack/._x', 'junk'),
  ]);
  assert.deepEqual(levels.zipLevels(pack).map(l => [l.id, l.files.map(f => f.name).sort()]), [['level-one', ['level.ini', 'stage0.szs', 'stage1.szs']], ['second-level', ['level.ini', 'stage0.szs']]]);
  assert.deepEqual(levels.installZip(dir, 'level-pack', { tag: '2' }, pack), ['level-one', 'second-level']);
  assert.equal(fs.readFileSync(path.join(dir, 'level-one', 'stage1.szs'), 'utf8'), 'b');
  assert.deepEqual(levels.installed(dir).map(l => [l.id, l.pack, l.version]).sort(), [['level-one', 'level-pack', '2'], ['second-level', 'level-pack', '2']]);
  const one = zip([file('level.ini', 'name = Solo\n'), file('stage0.szs', 'z')]);
  assert.deepEqual(levels.installZip(dir, 'solo', { tag: '1' }, one), ['solo']);
  assert.throws(() => levels.installZip(dir, 'none', {}, zip([file('readme.txt', 'x')])), /no level/);
  levels.remove(dir, 'level-pack');
  assert.deepEqual(levels.installed(dir).map(l => l.id), ['solo']);
});

test('levels a mod brings are built from its levels/ folder, put aside while it is off and removed with it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-levels-'));
  const levelsDir = path.join(root, 'levels'), modDir = path.join(root, 'christmas');
  fs.mkdirSync(path.join(modDir, 'levels'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'levels', 'Snow Mountain.smsworld'), JSON.stringify({ name: 'Snow Mountain' }));
  fs.writeFileSync(path.join(modDir, 'levels', 'notes.txt'), 'not a level');
  fs.writeFileSync(path.join(modDir, 'levels', 'mine.smslevel'), JSON.stringify({ format: 'sms-level' }));
  assert.deepEqual(levels.modLevelFiles(modDir).map(l => l.id), ['snow-mountain', 'mine']);
  assert.deepEqual(levels.modLevelFiles(path.join(root, 'none')), []);

  // a level of the player's own named as one of the mod's is left alone
  fs.mkdirSync(path.join(levelsDir, 'mine'), { recursive: true }); fs.writeFileSync(path.join(levelsDir, 'mine', 'stage0.szs'), 'own');
  // one downloaded from the Levels page gives way to the mod's
  levels.install(levelsDir, 'snow-mountain', { tag: 'v1.0.0' }, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), 'catalog'); });

  const builds = [];
  const build = async (input, id, release) => {
    builds.push([id, input.name, release.mod, release.tag]);
    levels.install(levelsDir, id, release, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), `built ${builds.length}`); fs.writeFileSync(path.join(out, 'level.ini'), `name = ${input.name || id}\n`); });
  };
  const mod = { id: 'christmas-additions', name: 'Christmas Additions', version: '1.18.1', dir: modDir, enabled: true };
  let result = await levels.syncModLevels(levelsDir, [mod], build);
  assert.deepEqual(builds, [['snow-mountain', 'Snow Mountain', 'christmas-additions', 'v1.18.1']]);
  assert.deepEqual(result.built, ['snow-mountain']);
  assert.deepEqual(result.skipped.map(s => s.id), ['mine']);
  assert.equal(fs.readFileSync(path.join(levelsDir, 'mine', 'stage0.szs'), 'utf8'), 'own');
  const listed = levels.installed(levelsDir).find(l => l.id === 'snow-mountain');
  assert.deepEqual([listed.mod, listed.version], ['christmas-additions', '1.18.1']);
  assert.equal(levels.list(levelsDir, { 'christmas-additions': 'Christmas Additions' }).levels.find(l => l.id === 'snow-mountain').installed.modName, 'Christmas Additions');

  // unchanged: not built again; the mod's file changed: built again
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 1);
  fs.writeFileSync(path.join(modDir, 'levels', 'Snow Mountain.smsworld'), JSON.stringify({ name: 'Snow Mountain', v: 2 }));
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);

  // switched off: put aside, out of the game's and the Levels page's sight; on again: back, without building
  await levels.syncModLevels(levelsDir, [{ ...mod, enabled: false }]);
  assert.ok(!fs.existsSync(path.join(levelsDir, 'snow-mountain')));
  assert.ok(!levels.installed(levelsDir).some(l => l.id === 'snow-mountain'));
  await levels.syncModLevels(levelsDir, [{ ...mod, enabled: false }], build);
  assert.equal(builds.length, 2);
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);
  assert.equal(fs.readFileSync(path.join(levelsDir, 'snow-mountain', 'stage0.szs'), 'utf8'), 'built 2');

  // a build that fails is reported, and leaves the rest
  const failing = async () => { throw new Error('no disc'); };
  fs.writeFileSync(path.join(modDir, 'levels', 'Snow Mountain.smsworld'), JSON.stringify({ name: 'Snow Mountain', v: 3 }));
  result = await levels.syncModLevels(levelsDir, [mod], failing);
  assert.deepEqual(result.failed.map(f => [f.id, f.error]), [['snow-mountain', 'no disc']]);
  assert.ok(fs.existsSync(path.join(levelsDir, 'snow-mountain', 'stage0.szs')));

  // the mod removed: its levels go, the player's own stays
  await levels.syncModLevels(levelsDir, []);
  assert.deepEqual(levels.installed(levelsDir).map(l => l.id), ['mine']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a level hack\'s xdelta patch a mod brings: built once, its levels (one or a pack) credited, put aside and removed with the mod', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-hacks-'));
  const levelsDir = path.join(root, 'levels'), modDir = path.join(root, 'community-level-pack');
  fs.mkdirSync(path.join(modDir, 'levels'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'levels', 'yoshis-dreamscape.xdelta'), 'patch one');
  fs.writeFileSync(path.join(modDir, 'levels', 'yoshis-dreamscape.ini'), 'author = tealmoony\ndescription = Yoshi is asleep.\n');
  fs.writeFileSync(path.join(modDir, 'levels', 'arcade-2.xdelta'), 'patch two');
  fs.writeFileSync(path.join(modDir, 'levels', 'arcade-2.ini'), 'name = Not used for a pack\nauthor = Augs\n');
  assert.deepEqual(levels.modLevelFiles(modDir).map(l => l.id), ['arcade-2', 'yoshis-dreamscape']);
  const level = (out, name) => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), 'x'); fs.writeFileSync(path.join(out, 'level.ini'), `id = x\nname = ${name}\nauthor = \n`); };
  const builds = [];
  const build = async (input, id, release) => {
    builds.push([id, path.basename(input.patchFile), release.modLevel]);
    assert.ok(input.patchFile && release.source && release.mod === 'community-level-pack');
    if (id === 'arcade-2') for (const n of ['01', '02']) levels.install(levelsDir, `arcade-2-world-${n}`, { ...release, pack: 'arcade-2-pack', packName: 'Arcade 2' }, out => level(out, `World ${n}`));
    else levels.install(levelsDir, 'yoshis-dreamscape-level', release, out => level(out, "Yoshi's Dreamscape"));
  };
  const mod = { id: 'community-level-pack', name: 'Community Level Pack', version: '1.0.0', dir: modDir, enabled: true };
  const result = await levels.syncModLevels(levelsDir, [mod], build);
  assert.deepEqual(result.built.sort(), ['arcade-2', 'yoshis-dreamscape']);
  assert.deepEqual(levels.installed(levelsDir).map(l => [l.id, l.name, l.author]).sort(),
    [['arcade-2-world-01', 'World 01', 'Augs'], ['arcade-2-world-02', 'World 02', 'Augs'], ['yoshis-dreamscape-level', "Yoshi's Dreamscape", 'tealmoony']]);
  assert.equal(levels.installed(levelsDir).find(l => l.id === 'yoshis-dreamscape-level').description, 'Yoshi is asleep.');
  // unchanged: none built again (a pack's levels named otherwise than its file are known by it)
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);
  // switched off and on: put aside and back, without building
  await levels.syncModLevels(levelsDir, [{ ...mod, enabled: false }]);
  assert.deepEqual(levels.installed(levelsDir), []);
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.equal(builds.length, 2);
  assert.equal(levels.installed(levelsDir).length, 3);
  // its file changed: built again
  fs.writeFileSync(path.join(modDir, 'levels', 'yoshis-dreamscape.xdelta'), 'patch one, v2');
  await levels.syncModLevels(levelsDir, [mod], build);
  assert.deepEqual(builds.slice(2).map(b => b[0]), ['yoshis-dreamscape']);
  // the mod removed: all its levels go
  await levels.syncModLevels(levelsDir, []);
  assert.deepEqual(levels.installed(levelsDir), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('a level hack a mod names by its link (levels/<id>.ini, download =): downloaded into the mod\'s levels folder, built once, credited, again for a new link', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-dl-'));
  const levelsDir = path.join(root, 'levels'), modDir = path.join(root, 'yoshis-dreamscape');
  fs.mkdirSync(path.join(modDir, 'levels'), { recursive: true });
  const ini = path.join(modDir, 'levels', 'yoshis-dreamscape.ini'), patch = path.join(modDir, 'levels', 'yoshis-dreamscape.xdelta');
  fs.writeFileSync(ini, 'download = https://gamebanana.com/dl/1365733\nauthor = tealmoony\ndescription = Yoshi is asleep.\n');
  fs.writeFileSync(path.join(modDir, 'levels', 'other.ini'), 'author = nobody\n'); // no link: no level
  fs.writeFileSync(path.join(modDir, 'levels', 'yoshis-dreamscape.png'), 'png');
  assert.deepEqual(levels.modLevelFiles(modDir).map(l => [l.id, path.basename(l.file), l.download, l.pick]), [['yoshis-dreamscape', 'yoshis-dreamscape.xdelta', 'https://gamebanana.com/dl/1365733', '']]);
  const fetched = [], builds = [];
  const fetchPatch = async (url, pick, file) => { fetched.push([url, pick]); fs.writeFileSync(file, `patch from ${url}`); };
  const build = async (input, id, release) => {
    builds.push([id, fs.readFileSync(input.patchFile, 'utf8')]);
    levels.install(levelsDir, 'yoshis-dreamscape', release, out => { fs.mkdirSync(out); fs.writeFileSync(path.join(out, 'stage0.szs'), 'x'); fs.writeFileSync(path.join(out, 'level.ini'), 'name = Yoshi\n'); });
  };
  const mod = { id: 'yoshis-dreamscape', name: "Yoshi's Dreamscape", version: '1.0.0', dir: modDir, enabled: true };
  // without a way to download: not built, said why
  let result = await levels.syncModLevels(levelsDir, [mod], build);
  assert.deepEqual(result.failed.map(f => f.error), ['it is not downloaded yet']);
  result = await levels.syncModLevels(levelsDir, [mod], build, { fetchPatch });
  assert.deepEqual(fetched, [['https://gamebanana.com/dl/1365733', '']]);
  assert.deepEqual(builds, [['yoshis-dreamscape', 'patch from https://gamebanana.com/dl/1365733']]);
  assert.ok(fs.existsSync(patch) && fs.existsSync(`${patch}.link`));
  assert.equal(levels.installed(levelsDir)[0].author, 'tealmoony');
  assert.equal(fs.readFileSync(path.join(levelsDir, 'yoshis-dreamscape', 'picture.png'), 'utf8'), 'png');
  // its credit changed: written over, nothing downloaded or built again
  fs.writeFileSync(ini, 'download = https://gamebanana.com/dl/1365733\nauthor = tealmoony and friends\n');
  await levels.syncModLevels(levelsDir, [mod], build, { fetchPatch });
  assert.deepEqual([fetched.length, builds.length], [1, 1]);
  assert.equal(levels.installed(levelsDir)[0].author, 'tealmoony and friends');
  // build = 2: built again from the download it has
  fs.writeFileSync(ini, 'download = https://gamebanana.com/dl/1365733\nbuild = 2\nauthor = tealmoony\n');
  await levels.syncModLevels(levelsDir, [mod], build, { fetchPatch });
  assert.deepEqual([fetched.length, builds.length], [1, 2]);
  builds.pop();
  // a new link (an update): downloaded and built again
  fs.writeFileSync(ini, 'download = https://gamebanana.com/dl/9999999\npatch = hotfix\nauthor = tealmoony\n');
  await levels.syncModLevels(levelsDir, [mod], build, { fetchPatch });
  assert.deepEqual(fetched[1], ['https://gamebanana.com/dl/9999999', 'hotfix']);
  assert.equal(builds[1][1], 'patch from https://gamebanana.com/dl/9999999');
  await levels.syncModLevels(levelsDir, []);
  assert.deepEqual(levels.installed(levelsDir), []);
  fs.rmSync(root, { recursive: true, force: true });
});
