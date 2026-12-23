'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const archive = require('../src/archive');
const sceneBin = require('../src/scene-bin');
const levelHack = require('../src/level-hack');
const { node, str, u16, u32, f32 } = require('./world-fixture');

// ---- made-up discs ----
function disc(files, id = 'GMSE01') {
  // folders as they come, each name its own
  const root = { dirs: new Map(), files: [] };
  for (const [name, data] of Object.entries(files)) {
    const parts = name.split('/');
    let at = root;
    for (const part of parts.slice(0, -1)) { if (!at.dirs.has(part)) at.dirs.set(part, { dirs: new Map(), files: [] }); at = at.dirs.get(part); }
    at.files.push({ name: parts.at(-1), data });
  }
  const entries = [[1, 0, 0, 0]], names = [];
  let strings = 0, offset = 0x8000;
  const blobs = [], name = text => { const at = strings; names.push(Buffer.from(`${text}\0`, 'latin1')); strings += text.length + 1; return at; };
  const walk = (dir, parent) => {
    for (const file of dir.files) { entries.push([0, name(file.name), offset, file.data.length]); blobs.push([offset, file.data]); offset += Math.ceil(file.data.length / 32) * 32; }
    for (const [text, child] of dir.dirs) { const entry = [1, name(text), parent, 0], index = entries.push(entry) - 1; walk(child, index); entry[3] = entries.length; }
  };
  walk(root, 0);
  entries[0][3] = entries.length;
  const fst = Buffer.concat([...entries.map(([dir, at, a, b]) => Buffer.concat([u32((dir << 24 | at) >>> 0), u32(a), u32(b)])), ...names]);
  assert.ok(fst.length < 0x4000);
  const out = Buffer.alloc(offset);
  out.write(id, 0, 'latin1'); out.writeUInt32BE(0xc2339f3d, 0x1c); out.writeUInt32BE(0x4000, 0x424); out.writeUInt32BE(fst.length, 0x428);
  fst.copy(out, 0x4000);
  for (const [at, data] of blobs) data.copy(out, at);
  return out;
}
// A patch holding all of the new file (one window, one ADD), as RFC 3284 has it.
const number = value => { const out = [value % 128]; while ((value = Math.floor(value / 128)) > 0) out.unshift(value % 128 | 128); return Buffer.from(out); };
function patchTo(data) {
  const codes = Buffer.concat([Buffer.from([1]), number(data.length)]);
  const body = Buffer.concat([number(data.length), Buffer.from([0]), number(data.length), number(codes.length), number(0), data, codes]);
  return Buffer.concat([Buffer.from([0xd6, 0xc3, 0xc4, 0, 0, 0]), number(body.length), body]);
}
// The game's stage table: { area: [scenes] }.
function stageArc(areas) {
  const list = [];
  for (let area = 0; area <= Math.max(...Object.keys(areas).map(Number)); area++) list.push(areas[area] || ['none']);
  return node('GroupObj', 'x', Buffer.concat([u32(1), node('Areas', 'y', Buffer.concat([u32(list.length),
    ...list.map(scenes => node('Area', 'z', Buffer.concat([u32(scenes.length), ...scenes.map(scene => node('Scene', 's', str(`${scene}.arc`)))])))]))]));
}
const shine = value => node('Shine', 's', Buffer.concat([f32(0, 0, 0), u32(value), u32(1)]));
const exit = value => node('MapObjChangeStage', 'e', Buffer.concat([f32(0, 0, 0), u32(value)]));
// ground with one group of warps, a triangle for each value
function ground(values) {
  const n = values.length, group = Buffer.concat([u16(0x300), u16(n), u16(1), u16(0xffff), u32(0x28 + 36), u32(0), u32(0), u32(0x28 + 36 + n * 6)]);
  return Buffer.concat([u32(3), u32(0x28), u32(1), u32(0x10), group, Buffer.alloc(36), Buffer.alloc(n * 6), ...values.map(u16)]);
}
function scene(objects, warps = null, extra = 'x') {
  const file = (name, data) => ({ file: { name, flags: 0x11, id: 0, data } });
  return archive.writeTree({ syncIds: true, root: { name: 'scene', entries: [{ dir: { name: 'map', entries: [
    file('scene.bin', node('GroupObj', 'root', Buffer.concat([u32(objects.length), ...objects]))), file('note.txt', Buffer.from(extra)),
    ...(warps ? [file('map.col', ground(warps))] : [])] } }] } });
}
const param = (name, value) => Buffer.concat([u16(sceneBin.keyCode(Buffer.from(name))), u16(name.length), Buffer.from(name), u32(value.length), value]);
const params = music => Buffer.concat([u32(5), param('mIsEggFree', Buffer.from([1])), param('mMusicVolume', f32(0.5)), param('mMusicID', u16(0x400 | music)), param('mMusicEnabled', Buffer.from([1])), param('mMusicSetCustom', Buffer.from([1]))]);
function banner() {
  const out = Buffer.alloc(0x1960);
  out.write('BNR1'); out.write('Dream', 0x1820); out.write('2025 Someone', 0x1840); out.write('Someone\'s Dream', 0x1860);
  return out;
}

const AREAS = { 0: ['airport0', 'airport1'], 1: ['dolpic0'], 3: ['ricco0'], 31: ['rico_ex1'], 48: ['coro_ex2'], 50: ['coro_ex4'] };
const table = stageArc(AREAS), plain = Object.fromEntries(['airport0', 'airport1', 'dolpic0', 'ricco0', 'rico_ex1', 'coro_ex2', 'coro_ex4'].map(name => [name, scene([shine(5)], null, name)]));
const onDisc = scenes => Object.fromEntries(Object.entries(scenes).map(([name, data]) => [`data/scene/${name}.szs`, data]));
const ORIGINAL = { 'opening.bnr': Buffer.alloc(0x1960, 1), 'data/stageArc.bin': table, ...onDisc(plain) };
const HACK = { 'opening.bnr': banner(), 'data/stageArc.bin': table, ...onDisc({ ...plain,
  airport0: scene([shine(3), exit(3 << 8 | 0)], [0x30, 0x1f, 0x3300]), // two by area alone, one with its episode; the exit to an area as it was
  coro_ex2: scene([shine(43), exit(1 << 8 | 0)]), rico_ex1: archive.yaz0Encode(scene([shine(43)])), coro_ex4: scene([shine(31), shine(38)]),
  ricco0: scene([shine(9)]) }), // changed, but nothing leads there
  'data/scene/params/coro_ex2.prm': params(1), 'data/scene/params/rico_ex1.prm': params(1), 'data/scene/params/airport0.prm': params(7),
  'AudioRes/Streams/Music/1.adp': Buffer.from('first track'), 'AudioRes/Streams/Music/7.adp': Buffer.from('seventh') };

const mario = flags => node('Mario', 'm', Buffer.concat([f32(0, 0, 0), u32(100), u32(flags)]));

function setup(t, original, patch) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-hack-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const job = { rom: path.join(folder, 'mine.iso'), patchFile: path.join(folder, 'A_s_Dream.xdelta'), temp: path.join(folder, 'temp.iso'), dir: path.join(folder, 'level'), slot: { area: 11, episodes: 20 } };
  fs.writeFileSync(job.rom, original); fs.writeFileSync(job.patchFile, patch);
  return job;
}

test('a patched disc\'s first stage and those it leads to become a level', t => {
  const job = setup(t, disc(ORIGINAL), patchTo(disc(HACK))), seen = [];
  const built = levelHack.build(job, percent => seen.push(percent));
  assert.deepEqual(built.stages, ['airport0', 'coro_ex2', 'rico_ex1', 'coro_ex4']);
  assert.deepEqual(built.left, ['ricco0']);
  assert.equal(built.id, 'someones-dream');
  assert.equal(seen.at(-1), 100);
  assert.equal(fs.existsSync(job.temp), false);
  const stage = index => levelHack.openStage(fs.readFileSync(path.join(job.dir, `stage${index}.szs`)));
  // to its own stages in the slot; one to a stage of the game's as it was
  assert.deepEqual(stage(0).links.map(link => link.value), [0xc01, 0xc02, 0xc03, 0x300]);
  assert.deepEqual(stage(1).links.map(link => link.value), [0xc00]);
  // each Shine its own number
  const shines = [0, 1, 2, 3].flatMap(index => stage(index).shines.map(s => s.value));
  assert.deepEqual([shines.length, new Set(shines).size, shines[0], shines[1]], [5, 5, 3, 43]);
  assert.equal(archive.rarc(fs.readFileSync(path.join(job.dir, 'stage1.szs'))).get('map/note.txt').toString(), 'x');
  const ini = fs.readFileSync(path.join(job.dir, 'level.ini'), 'utf8').split('\n');
  for (const line of ['name = Someone\'s Dream', 'author = Someone', 'shines = 5', 'music = secret', 'stage0_music = music0.adp', 'stage0_music_volume = 50',
    'stage1_music = music1.adp', 'stage2_music = music1.adp', 'yoshi_egg = 1', 'mod0 = map-teleport|1.4.0|Map Teleport']) assert.ok(ini.includes(line), line);
  assert.equal(ini.some(line => line.startsWith('stage3_music')), false);
  assert.equal(fs.readFileSync(path.join(job.dir, 'music1.adp'), 'utf8'), 'first track');
});

test('a hack without settings or a banner of its own', t => {
  const job = setup(t, disc(ORIGINAL), patchTo(disc({ ...ORIGINAL, ...onDisc({ ricco0: scene([shine(200)]) }) })));
  const built = levelHack.build(job);
  assert.deepEqual([built.stages, built.id, built.music], [['ricco0'], 'as-dream', 0]);
  const ini = fs.readFileSync(path.join(job.dir, 'level.ini'), 'utf8');
  assert.match(ini, /^name = A's Dream$/m); assert.match(ini, /^music = ricco$/m);
  assert.doesNotMatch(ini, /mod0|yoshi_egg|_music/);
});

test('says what is wrong, and never leaves the patched disc behind', t => {
  const wrong = (original, patch, message) => {
    const job = setup(t, original, patch);
    assert.throws(() => levelHack.build(job), message);
    assert.equal(fs.existsSync(job.temp), false);
  };
  wrong(disc(ORIGINAL, 'GMSP01'), patchTo(disc(HACK)), /North American \(USA\) disc/);
  wrong(disc(ORIGINAL), patchTo(disc(ORIGINAL)), /no stages of its own/);
  wrong(disc(ORIGINAL), patchTo(Buffer.from('something else')), /doesn't make a Super Mario Sunshine disc/);
  wrong(disc(ORIGINAL), Buffer.from('hello there'), /not an xdelta patch/);
});

test('Yoshi\'s Dreamscape: two pipes the other way round, and FLUDD only in the fortress', t => {
  const named = banner();
  named.fill(0, 0x1860, 0x18a0); named.write('Yoshi\'s Dreamscape', 0x1860);
  const stages = { airport0: scene([shine(3), mario(1)], [0x30, 0x1f, 0x32]), coro_ex2: scene([mario(1)]), rico_ex1: scene([mario(0), shine(9)]), coro_ex4: scene([mario(0)]) };
  const fluddOf = job => [0, 1, 2, 3].map(index => levelHack.openStage(fs.readFileSync(path.join(job.dir, `stage${index}.szs`))));
  const job = setup(t, disc(ORIGINAL), patchTo(disc({ ...HACK, ...onDisc(stages), 'opening.bnr': named })));
  const built = levelHack.build(job);
  assert.deepEqual([built.id, built.stages], ['yoshis-dreamscape', ['airport0', 'coro_ex2', 'rico_ex1', 'coro_ex4']]);
  assert.deepEqual(fluddOf(job)[0].links.map(link => link.value), [0xc01, 0xc03, 0xc02]);
  assert.deepEqual(fluddOf(job).map(stage => stage.fludd.get()), [true, false, false, false]);
  // any other hack: as its files have it, a stage's settings over the stage itself
  const withFludd = on => Buffer.concat([u32(1), param('mPlayerHasFludd', Buffer.from([on]))]);
  const other = setup(t, disc(ORIGINAL), patchTo(disc({ ...HACK, ...onDisc(stages), 'data/scene/params/coro_ex2.prm': withFludd(1), 'data/scene/params/rico_ex1.prm': withFludd(0) })));
  levelHack.build(other);
  assert.deepEqual(fluddOf(other)[0].links.map(link => link.value), [0xc01, 0xc02, 0xc03]);
  assert.deepEqual(fluddOf(other).map(stage => stage.fludd.get()), [false, true, false, true]);
});

test('how Mario jumps in the hack goes into its stages, with each stage\'s own gravity', t => {
  const prm = values => Buffer.concat([u32(Object.keys(values).length), ...Object.entries(values).map(([name, value]) => param(name, f32(value)))]);
  const paramsArchive = files => archive.yaz0Encode(archive.writeTree({ syncIds: true, root: { name: 'params', entries: [{ dir: { name: 'mario', entries:
    Object.entries(files).map(([name, data]) => ({ file: { name, flags: 0x11, id: 0, data } })) } }] } }));
  const run = prm({ mMaxSpeed: 32 }), own = { 'jump.prm': prm({ mGravity: 1, mTurnJumpForce: 60 }), 'run.prm': run };
  const settings = gravity => Buffer.concat([u32(1), param('mGravityMultiplier', f32(gravity))]);
  const original = { ...ORIGINAL, 'data/params.szs': paramsArchive(own) };
  const build = (jump, extra) => {
    const job = setup(t, disc(original), patchTo(disc({ ...HACK, 'data/params.szs': paramsArchive({ ...own, 'jump.prm': jump }), 'data/scene/params/coro_ex2.prm': settings(0.75), 'data/scene/params/rico_ex1.prm': settings(1), ...extra })));
    const built = levelHack.build(job);
    const files = index => archive.rarc(fs.readFileSync(path.join(job.dir, `stage${index}.szs`)));
    const gravity = index => { const file = files(index).get('map/params/mario/jump.prm'); return file ? levelHack.readParams(file).mGravity.readFloatBE(0) : null; };
    return { built, files, gravity };
  };
  // the hack's jumps everywhere, their gravity a stage's own where it has settings; what it left alone isn't there
  const changed = build(prm({ mGravity: 0.5, mTurnJumpForce: 70 }));
  assert.deepEqual([0, 1, 2, 3].map(changed.gravity), [0.5, 0.75, 1, 0.5]);
  assert.equal(levelHack.readParams(changed.files(1).get('map/params/mario/jump.prm')).mTurnJumpForce.readFloatBE(0), 70);
  assert.equal(changed.files(0).has('map/params/mario/run.prm'), false);
  assert.ok(changed.built.moves.includes('mario/jump.prm: mGravity 1 to 0.5, mTurnJumpForce 60 to 70'), changed.built.moves.join('; '));
  // jumps as in the player's own game: only the stage with another gravity has any
  assert.deepEqual([0, 1, 2, 3].map(build(own['jump.prm']).gravity), [null, 0.75, null, null]);
});

test('a hack whose stages lead nowhere becomes a level for each of its worlds, its stages the episodes', t => {
  const coin = value => node('CoinBlue', 'c', Buffer.concat([f32(0, 0, 0), str('coin_blue'), u32(value)])), egg = node('EggYoshi', 'e', f32(0, 0, 0));
  const areas = { 1: ['dolpic0', 'dolpic1'], 2: ['bianco0', 'bianco1', 'bianco2'], 10: ['undersea0', 'undersea1'], 13: ['bianco0', 'bianco1'], 14: ['casino0'] };
  const scenes = { dolpic0: scene([shine(86), coin(1)]), dolpic1: scene([shine(87), coin(1), coin(1)]), bianco0: scene([shine(0)]), bianco1: scene([shine(23), shine(1), egg]),
    bianco2: scene([shine(0)]), undersea0: scene([shine(48)]), undersea1: scene([shine(49)]), casino0: scene([shine(87)]) };
  const named = banner();
  named.fill(0, 0x1860, 0x18a0); named.write('Super Mario Sunshine Arcade 2', 0x1860);
  const job = setup(t, disc(ORIGINAL), patchTo(disc({ 'opening.bnr': named, 'data/stageArc.bin': stageArc(areas), ...onDisc(scenes) }))), seen = [];
  const built = levelHack.build(job, (percent, stages) => { if (stages) seen.push(stages); });
  assert.deepEqual([built.id, built.name, built.left], ['arcade-2', 'Arcade 2', ['casino0']]);
  assert.deepEqual(built.levels.map(level => [level.id, level.name, level.stages]), [['arcade-2-world-01', 'Arcade 2 World 01', ['dolpic0', 'dolpic1']],
    ['arcade-2-world-02', 'Arcade 2 World 02', ['bianco0', 'bianco1', 'bianco2']], ['arcade-2-world-03', 'Arcade 2 World 03', ['undersea0', 'undersea1']]]);
  assert.deepEqual(seen.at(-1), { done: 7, total: 7 });
  const stage = (level, index) => levelHack.openStage(fs.readFileSync(path.join(job.dir, built.levels[level].id, `stage${index}.szs`)));
  const ini = built.levels.map(level => fs.readFileSync(path.join(job.dir, level.id, 'level.ini'), 'utf8'));
  // each episode a Shine of its own, whichever of the stage's Mario gets; blue coins apart too
  assert.match(ini[1], /^episodes = 3\nepisode0 = Level 1\nepisode0_shine = 0\nepisode1 = Level 2\nepisode1_shine = 23\nepisode2 = Level 3\nepisode2_shine = 1$/m);
  assert.deepEqual([0, 1, 2].map(index => stage(1, index).shines.map(s => s.value)), [[0], [23, 23], [1]]);
  assert.deepEqual([0, 1].map(index => stage(0, index).coins.map(c => c.value)), [[1], [0, 0]]);
  assert.deepEqual(ini.map(text => [/^music = (.*)$/m.exec(text)[1], /^shines = (.*)$/m.exec(text)[1], /^blue_coins = (.*)$/m.exec(text)[1], /yoshi_egg = 1/.test(text)]),
    [['plaza', '2', '2', false], ['bianco', '3', '0', true], ['undersea', '2', '0', false]]);

  // installed as one pack: one row on the Levels page, removed together
  const shared = require('../src/shared-levels'), levels = path.join(path.dirname(job.dir), 'levels');
  shared.installPack(levels, built, { tag: '', asset: 'a.xdelta' }, job.dir);
  const rows = () => shared.list(levels).levels.filter(row => row.installed);
  assert.deepEqual(rows().map(row => [row.id, row.name, row.installed.levels]), [['arcade-2', 'Arcade 2', ['Arcade 2 World 01', 'Arcade 2 World 02', 'Arcade 2 World 03']]]);
  shared.remove(levels, 'arcade-2');
  assert.deepEqual([rows(), fs.readdirSync(levels)], [[], []]);
});

test('a stage only packed again is not the hack\'s', t => {
  const again = archive.yaz0Encode(plain.airport0);
  const job = setup(t, disc(ORIGINAL), patchTo(disc({ ...ORIGINAL, ...onDisc({ airport0: again, ricco0: scene([shine(9)]) }) })));
  assert.deepEqual([levelHack.build(job).stages, levelHack.build(job).left], [['ricco0'], []]);
});

test('Adventure in Darkice Mines: its own four stages of all on its disc, and its long tracks cut to a loop', t => {
  const named = banner();
  named.fill(0, 0x1860, 0x18a0); named.write('Adventure in Darkice Mines', 0x1860);
  const areas = { 0: ['airport0'], 1: ['dolpic0'], 3: ['ricco0'], 9: ['mare0', 'mare1'], 42: ['monte_ex0'], 59: ['ricco8'] };
  const stages = { airport0: scene([shine(86)]), dolpic0: scene([exit(3), exit(9)]), ricco0: scene([shine(9)]), mare0: scene([shine(50), exit(0x2a)]), mare1: scene([shine(50)]),
    monte_ex0: scene([shine(64), exit(0x3b)]), ricco8: scene([shine(57)]) };
  const build = track => {
    const job = setup(t, disc(ORIGINAL), patchTo(disc({ 'opening.bnr': named, 'data/stageArc.bin': stageArc(areas), ...onDisc(stages),
      'data/scene/params/mare0.prm': params(19), 'AudioRes/Streams/Music/19.adp': track })));
    return { built: levelHack.build(job), job, ini: fs.readFileSync(path.join(job.dir, 'level.ini'), 'utf8') };
  };
  const { built, job, ini } = build(Buffer.from('another track'));
  assert.deepEqual([built.stages, built.left], [['dolpic0', 'mare0', 'monte_ex0', 'ricco8'], ['airport0', 'ricco0', 'mare1']]);
  assert.deepEqual([0, 1, 2].map(index => levelHack.openStage(fs.readFileSync(path.join(job.dir, `stage${index}.szs`))).links.map(link => link.value)), [[3, 0xc01], [0xc02], [0xc03]]);
  assert.match(ini, /^shines = 9\nblue_coins = 16$/m);
  assert.doesNotMatch(ini, /_loop/); // (not the track it knows: whole)
  assert.equal(fs.readFileSync(path.join(job.dir, 'music1.adp'), 'utf8'), 'another track');
});

test('Super Mario Sunburn: only its custom hub and the stages it leads to, whatever its patch is called', t => {
  const areas = { 1: ['dolpic0'], 25: ['dolpic_ex5'], 26: ['dolpic_ex6'], 27: ['dolpic_ex7'], 45: ['mare_ex1'], 49: ['coro_ex3'] };
  const stages = { dolpic0: scene([shine(98), exit(0x19)]), dolpic_ex5: scene([shine(107), exit(1), exit(0x2d), exit(0x1b), exit(0x31), exit(0x1a)]), dolpic_ex6: scene([shine(107), shine(47)]),
    dolpic_ex7: scene([shine(107), shine(91)]), coro_ex3: scene([shine(107), shine(61)]), mare_ex1: scene([shine(89)]) };
  const named = banner();
  named.fill(0, 0x1860, 0x18a0); named.write('Super Mario Sunburn!', 0x1860);
  const hack = scenes => patchTo(disc({ 'opening.bnr': named, 'data/stageArc.bin': stageArc(areas), ...onDisc(scenes) }));
  const job = setup(t, disc(ORIGINAL), hack(stages)), built = levelHack.build(job);
  // its beach stage, Nintendo's Outset Island, left out: the hub's way there leads back to the hub
  assert.deepEqual([built.id, built.name, built.stages, built.left.sort()], ['super-mario-sunburn-custom-stages', 'Super Mario Sunburn Custom Stages', ['dolpic_ex5', 'dolpic_ex6', 'coro_ex3', 'mare_ex1'], ['dolpic0', 'dolpic_ex7']]);
  assert.ok(!fs.existsSync(path.join(job.dir, 'stage4.szs')));
  const stage = index => levelHack.openStage(fs.readFileSync(path.join(job.dir, `stage${index}.szs`)));
  assert.deepEqual(stage(0).links.map(link => link.value), [1, 0xc03, 0xc00, 0xc02, 0xc01]); // the plaza stays the plaza
  const shines = [0, 1, 2, 3].flatMap(index => stage(index).shines.map(s => s.value));
  assert.equal(new Set(shines).size, shines.length);
  const ini = fs.readFileSync(path.join(job.dir, 'level.ini'), 'utf8');
  for (const line of ['author = Epicwade123', 'shines = 3', 'music = secret']) assert.ok(ini.split('\n').includes(line), line);
  // a version without one of them says so
  const { mare_ex1: _, ...fewer } = stages;
  assert.throws(() => levelHack.build(setup(t, disc(ORIGINAL), hack(fewer))), /mare_ex1 not found/);
});
