'use strict';

// A level hack shared as an xdelta patch of the whole disc (xdelta.js), made a custom level: the patch is applied to the
// player's own disc in a temporary file, the stages the hack rebuilt are found in it, and those its first stage leads to
// (warp surfaces and stage exits) are written as a level's folder as the zips of finished levels have them, its warps
// leading to its own stages. The patched disc is deleted again. Everything comes from the player's disc and patch file.
//
// A hack whose stages don't lead to each other (Super Mario Sunshine Arcade 2: the game takes Mario to the next one after
// each Shine) becomes a level for each of its worlds, the areas of the stage table, with its stages as the episodes: a
// pack, each level in a folder of its own.
//
// Hacks built on the Better Sunshine Engine keep settings for each stage (data/scene/params/<stage>.prm): the music it
// streams and whether Yoshi's egg is there. Those go into level.ini for the Map Teleport mod, which plays the music:
//   stage<N>_music = music<N>.adp     the track of stage<N>.szs, a GameCube disc stream (DTK ADPCM, 48 kHz stereo)
//   stage<N>_music_volume = 75        percent
//   stage<N>_music_loop = 768018      the sample the track goes back to at its end (its start, if not said)
//   yoshi_egg = 1                     Yoshi's eggs are there whatever Shines the level's save has
//
// How Mario jumps, runs and so on (data/params.szs, a .prm for each) is the hack's too where it changed that: the game
// looks for each in the stage's own map/params first (TParams::load), so they are put there, in the level's stages only.

const fs = require('node:fs');
const path = require('node:path');
const archive = require('./archive');
const sceneBin = require('./scene-bin');
const world = require('./world');
const xdelta = require('./xdelta');
const { Disc } = require('./disc');

const DISC_SIZE = 1459978240; // every GameCube disc
const WARP = 0x300;           // the ground type that takes Mario to the stage its value says (TMario::checkEnforceJump)
const EXITS = new Set(['MapObjChangeStage', 'MapObjChangeStageHipDrop']);
const SHINES = 120;
const MAP_TELEPORT = 'mod0 = map-teleport|1.4.0|Map Teleport\n';
// the game's music for an area, by level.ini's names (ext/levels' musicArea); 20 to 51 are the secret courses
const MUSIC = { 0: 'airstrip', 1: 'plaza', 2: 'bianco', 3: 'ricco', 4: 'gelato', 5: 'pinna-beach', 6: 'sirena', 7: 'hotel', 8: 'pianta',
  9: 'noki', 13: 'pinna', 14: 'casino', 16: 'undersea', 52: 'corona', 55: 'boss' };
// (an area the game has no music for: by its stage's name)
const musicOf = (area, scene = '') => area >= 20 && area <= 51 ? 'secret' : MUSIC[area] || /^(undersea|corona|secret)/.exec(scene)?.[1];
const EPISODES = 8; // the most a custom level can have (ext/levels)
const BLUES = 50;   // the blue coins a level's save keeps

// Where a hack's own files don't play as its maker shows it, by its id: `warps` { from: { to: instead } }, the stage a
// stage's ways to another lead to instead, and `fludd` { stage: whether Mario starts it with FLUDD }.
// `stages`: the level's stages, its first one first, where the hack starts somewhere else than its first stage or its disc
// holds more than belongs to it. `shines` and `blues`: how many the level has. `tracks` { number: { size, frames, loop } }:
// a track of that many bytes that repeats itself for up to an hour, played up to `frames` samples and again from `loop`.
// Adventure in Darkice Mines 1.2: a new game starts in dolpic0 (changeScene__9TCardLoadFv), whose sign says 9 Shines and
// 16 blue coins; its way to Noki Bay leads to the mines, those to a cave and its boss. The disc has older hacks of its
// maker's too, and copies of the mines as the bay's other episodes.
// Super Mario Sunburn 1.3 (any of its patches: `match`, by the name it goes by): the whole game changed, with a hub of its
// own (dolpic_ex5) that leads to its three custom stages and the expert course (mare_ex1). Only those are the level; the
// hub's 100-coin Shine is one it shares with them and has no coins for, so 4 Shines. Its beach stage (dolpic_ex7) is
// Outset Island from Nintendo's The Legend of Zelda: The Wind Waker (its textures OutsSS00..., Outs for Outset): left out
// (`closed`), the hub's way to it back to the hub's start, so 3 Shines.
// Yoshi's Dreamscape 1.1.2 (checked against its gameplay videos): two of the fortress's three pipes are the other way
// round, and only the fortress starts with FLUDD (a nozzle box or Yoshi gives it back in the others).
const FIXES = {
  'adventure-in-darkice-mines': {
    stages: ['dolpic0', 'mare0', 'monte_ex0', 'ricco8'], shines: 9, blues: 16,
    tracks: { 16: { size: 107380736, frames: 23367064, loop: 1344015 }, 17: { size: 202866688, frames: 17355968, loop: 4800025 },
      19: { size: 83951616, frames: 16043216, loop: 768018 } }
  },
  'super-mario-sunburn-custom-stages': {
    match: /^super-mario-sunburn/, name: 'Super Mario Sunburn Custom Stages', author: 'Epicwade123',
    stages: ['dolpic_ex5', 'dolpic_ex6', 'coro_ex3', 'mare_ex1'], closed: ['dolpic_ex7'], shines: 3
  },
  'yoshis-dreamscape': {
    warps: { airport0: { rico_ex1: 'coro_ex4', coro_ex4: 'rico_ex1' } },
    fludd: { airport0: true, coro_ex2: false, rico_ex1: false, coro_ex4: false }
  }
};

const WRONG_DISC = 'This patch was made from a different disc than yours. It needs a full 1:1 copy of the North American (USA) disc: ' +
  'one that is trimmed, compressed, modified or from another region won\'t do (CleanRip on a Wii makes a full ISO).';

// ---- the stages -------------------------------------------------------------

const unpacked = data => archive.yaz0(data);
// A warp's number: (area + 1) << 8 | episode, or only the area (its first episode).
const target = value => value >= 0x100 ? { area: (value >> 8) - 1, episode: value & 0xff } : { area: value, episode: 0 };

// Every place in a stage that says which stage to go to: [{ value, set(value) }], set writing into the tree's own files.
function warps(tree) {
  const out = [];
  const col = archive.treeFile(tree, 'map/map.col');
  if (col) {
    const data = col.file.data, count = data.readUInt32BE(8), at = data.readUInt32BE(12);
    for (let g = 0; g < count; g++) {
      const o = at + g * 0x18, values = data.readUInt32BE(o + 20);
      if (data.readUInt16BE(o) !== WARP || !(data.readUInt16BE(o + 4) & 1) || !values) continue;
      for (let i = 0; i < data.readUInt16BE(o + 2); i++) {
        const p = values + i * 2;
        out.push({ value: data.readUInt16BE(p), set: value => data.writeUInt16BE(value, p) });
      }
    }
  }
  return out;
}

function sceneNodes(root, visit) { sceneBin.walk(root, node => visit(node)); }

// A stage opened: its archive's tree (its files copies, to be changed), its scene, the warps in both.
function openStage(data) {
  const tree = archive.readTree(Buffer.from(unpacked(data)));
  const file = archive.treeFile(tree, 'map/scene.bin');
  if (!file) throw new Error('One of the patch\'s stages has no scene in it.');
  const scene = sceneBin.parse(file.file.data), links = warps(tree), shines = [], coins = [];
  let mario = null, egg = false;
  sceneNodes(scene, node => {
    if (EXITS.has(node.type) && node.data.length >= 4) {
      const at = node.data.length - 4;
      links.push({ value: node.data.readUInt32BE(at), set: value => node.data.writeUInt32BE(value, at) });
    } else if (node.type === 'Shine' && node.data.length >= 8) {
      const at = node.data.length - 8;
      shines.push({ value: node.data.readInt32BE(at), set: value => node.data.writeInt32BE(value, at) });
    } else if (node.type === 'Mario' && node.data.length >= 4) mario = node;
    else if (node.type === 'CoinBlue' && node.data.length >= 4) {
      const at = node.data.length - 4;
      coins.push({ value: node.data.readInt32BE(at), set: value => node.data.writeInt32BE(value, at) });
    } else if (node.type === 'EggYoshi') egg = true;
  });
  const pack = () => {
    file.file.data = sceneBin.serialize(scene);
    return archive.yaz0Encode(archive.writeTree(tree));
  };
  // whether Mario starts with FLUDD: the lowest bit of his last word, set for none (TMario::load)
  const flags = () => mario.data.readUInt32BE(mario.data.length - 4);
  const fludd = { get: () => Boolean(mario) && !(flags() & 1), set: on => { if (mario) mario.data.writeUInt32BE((flags() & ~1 | (on ? 0 : 1)) >>> 0, mario.data.length - 4); } };
  const put = (name, data) => { if (!archive.treeFile(tree, `map/params/${name}`)) archive.treePut(tree, `map/params/${name}`, data); };
  return { links, shines, coins, blues: coins.length, egg, fludd, put, pack };
}

// The Better Sunshine Engine's settings of a stage (a .prm: u32 count, then u16 key, u16 length, name, u32 size, value).
function readParams(data) {
  const out = {};
  for (let i = 0, at = 4, count = data.readUInt32BE(0); i < count; i++) {
    const length = data.readUInt16BE(at + 2), name = data.toString('latin1', at + 4, at + 4 + length), size = data.readUInt32BE(at + 4 + length);
    at += 8 + length;
    if (at + size > data.length) break;
    out[name] = data.subarray(at, at + size);
    at += size;
  }
  return out;
}
// The game's settings files (.prm) the hack changed: [{ name: 'Mario/Jump.prm', data, before }], before null for a new one.
function changedParams(hack, original) {
  const read = disc => {
    const file = ['data/params.szs', 'data/params.arc'].find(name => disc.files.has(name)), out = new Map();
    if (!file) return out;
    const walk = (dir, prefix) => { for (const e of dir.entries) if (e.dir) walk(e.dir, `${prefix}${e.dir.name}/`); else if (/\.prm$/i.test(e.file.name)) out.set(`${prefix}${e.file.name}`.toLowerCase(), { name: `${prefix}${e.file.name}`, data: e.file.data }); };
    walk(archive.readTree(Buffer.from(unpacked(disc.file(file)))).root, '');
    return out;
  };
  const mine = read(original), out = [];
  for (const [key, { name, data }] of read(hack)) if (!mine.get(key)?.data.equals(data)) out.push({ name, data, before: mine.get(key)?.data || null });
  return { changed: out, jump: read(hack).get('mario/jump.prm') || null };
}
// Jump.prm with another gravity (a number kept in the file as it is: the same length).
function withGravity(data, gravity) {
  const out = Buffer.from(data), at = readParams(out).mGravity;
  if (at?.length !== 4) return null;
  at.writeFloatBE(gravity, 0);
  return out;
}
// What changed between two .prm files, for the log: 'mGravity 1 to 0.5'.
function paramChanges(before, after) {
  const show = bytes => bytes.length === 4 ? Number(bytes.readFloatBE(0).toPrecision(4)) : bytes.length === 2 ? bytes.readInt16BE(0) : bytes[0];
  try {
    const a = readParams(before), b = readParams(after);
    return Object.keys(b).filter(key => a[key] && b[key].length && !a[key].equals(b[key])).map(key => `${key} ${show(a[key])} to ${show(b[key])}`);
  } catch (_) { return []; }
}
function stageSettings(hack, scene, tracks = {}) {
  const file = `data/scene/params/${scene}.prm`;
  if (!hack.files.has(file)) return {};
  let params;
  try { params = readParams(hack.file(file)); } catch (_) { return {}; }
  const flag = name => Boolean(params[name]?.length && params[name][0]);
  const out = { egg: flag('mIsEggFree') };
  // (the engine puts it in place of Mario's own jump gravity in every stage with settings, though it calls it a multiplier)
  if (params.mGravityMultiplier?.length === 4) out.gravity = params.mGravityMultiplier.readFloatBE(0);
  if (params.mPlayerHasFludd?.length) out.fludd = flag('mPlayerHasFludd'); // (over the stage's own)
  const id = params.mMusicID?.length === 2 ? params.mMusicID.readUInt16BE(0) : 0;
  // 0x400 and up are the streams of the engine's own: AudioRes/Streams/Music/<number>.adp
  if (flag('mMusicEnabled') && flag('mMusicSetCustom') && id & ~0x3ff) {
    const track = `audiores/streams/music/${id & 0x3ff}.adp`;
    if (hack.files.has(track)) {
      out.track = track;
      const cut = tracks[id & 0x3ff];
      if (cut && cut.size === hack.files.get(track).size) out.cut = cut;
      out.volume = params.mMusicVolume?.length === 4 ? Math.round(Math.min(Math.max(params.mMusicVolume.readFloatBE(0), 0), 1) * 100) : 75;
    }
  }
  return out;
}

// ---- which stages are the level's -------------------------------------------

// The scenes on `hack`'s disc that aren't the same on `original`'s (names in lower case).
function changedScenes(hack, original) {
  const out = new Set();
  for (const [file, entry] of hack.files) {
    const match = /^data\/scene\/([^/]+)\.szs$/.exec(file);
    if (!match) continue;
    const before = original.files.get(file);
    if (before && sameStage(hack.file(file), original.file(file))) continue;
    out.add(match[1]);
  }
  return out;
}
// Whether two stage archives hold the same files (one only packed again, as some tools do to all of them, is the same).
function sameStage(a, b) {
  if (a.equals(b)) return true;
  try {
    const mine = archive.rarc(a), other = archive.rarc(b);
    return mine.size === other.size && [...mine].every(([name, data]) => other.get(name)?.equals(data));
  } catch (_) { return false; }
}

// The hack's stages: its first one (where a new game starts, if the hack rebuilt it, else the first rebuilt one in the
// game's order), then those it leads to, one after another. [{ scene, area, episode }] If it leads nowhere and the hack
// rebuilt several of an area's: `worlds` too, those areas' stages, each an episode.
// `only`: the scenes that are its stages, where that is known (FIXES).
function findStages(hack, original, only = null) {
  const table = world.stageTable({ read: file => hack.file(file) });
  const changed = changedScenes(hack, original);
  const known = new Map(); // the first area and episode that load each scene
  table.forEach((episodes, area) => { if (area !== 15) episodes.forEach((scene, episode) => { if (changed.has(scene) && !known.has(scene)) known.set(scene, { scene, area, episode }); }); });
  if (!known.size) throw new Error('The launcher found no stages of its own in that patch.');
  if (only) {
    const stages = only.map(scene => known.get(scene)).filter(Boolean);
    if (stages.length < only.length) throw new Error(`This version of the patch has other stages than the one the launcher knows (${only.filter(scene => !known.has(scene)).join(', ')} not found).`);
    return { table, stages, opened: new Map(only.map(scene => [scene, openStage(hack.file(`data/scene/${scene}.szs`))])), worlds: [], left: [...known.keys()].filter(scene => !only.includes(scene)) };
  }
  const first = known.get(table[0]?.[0]) || [...known.values()][0];
  const stages = [first], opened = new Map();
  for (let i = 0; i < stages.length; i++) {
    const stage = openStage(hack.file(`data/scene/${stages[i].scene}.szs`));
    opened.set(stages[i].scene, stage);
    for (const link of stage.links) {
      const to = target(link.value), scene = table[to.area]?.[to.episode === 0xff ? 0 : to.episode];
      if (known.has(scene) && !stages.some(s => s.scene === scene)) stages.push({ scene, area: to.area, episode: to.episode });
    }
  }
  const worlds = stages.length > 1 ? [] : areaWorlds(table, changed);
  const mine = worlds.length ? new Set(worlds.flat().map(s => s.scene)) : new Set(opened.keys());
  return { table, stages, opened, worlds, left: [...known.keys()].filter(scene => !mine.has(scene)) };
}
// The areas with two or more rebuilt stages, each stage in the first area that has it: [[{ scene, area, episode }]]
function areaWorlds(table, changed) {
  const seen = new Set();
  return table.map((episodes, area) => area === 15 ? [] : episodes.flatMap((scene, episode) => {
    if (!changed.has(scene) || seen.has(scene)) return [];
    seen.add(scene);
    return [{ scene, area, episode }];
  }).slice(0, EPISODES)).filter(world => world.length > 1);
}

// ---- the level --------------------------------------------------------------

// The hack's name and maker, from its disc's banner (opening.bnr), if it has one of its own.
function banner(hack, original) {
  try {
    const data = hack.file('opening.bnr');
    if (data.toString('latin1', 0, 3) !== 'BNR' || (original.files.has('opening.bnr') && data.equals(original.file('opening.bnr')))) return {};
    const text = (at, length) => data.toString('latin1', at, at + length).split('\0')[0].replace(/[^\x20-\x7e\xa0-\xff]+/g, ' ').trim();
    return { name: text(0x1860, 0x40) || text(0x1820, 0x20), author: text(0x1840, 0x20).replace(/^(\(c\)|\xa9)?\s*\d{4}\s+/i, '') };
  } catch (_) { return {}; }
}
const nameOfFile = file => path.basename(file, path.extname(file)).replace(/_s_/g, '\'s ').replace(/_+/g, ' ').trim();
const idOf = name => String(name).toLowerCase().normalize('NFD').replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'my-level';

// Writes the hack's level into `dir` from its patched disc and the player's own (both Disc). `slot`: the area custom
// levels play in and how many stages it has room for. Returns { id, name, stages, music, left }.
// Or a pack, { id, name, levels: [each as above, in the folder `dir`/id], left }.
function writeLevel(hack, original, slot, dir, patchFile, onStage = null) {
  const about = banner(hack, original);
  let name = about.name || nameOfFile(patchFile), id = idOf(name);
  const known = Object.entries(FIXES).find(([, fix]) => fix.match?.test(id) || fix.match?.test(idOf(nameOfFile(patchFile))));
  if (known) { id = known[0]; ({ name, author: about.author } = known[1]); }
  const found = findStages(hack, original, FIXES[id]?.stages), params = changedParams(hack, original), { left } = found;
  const write = (stages, opened, what, to) => writeStages(hack, { ...found, stages, opened, params, author: about.author, ...what }, slot, to);
  if (!found.worlds.length) return { ...write(found.stages, found.opened, { id, name }, dir), left };
  const total = found.worlds.flat().length;
  let done = 0;
  const open = world => new Map(world.map(({ scene }) => { onStage?.(++done, total); return [scene, openStage(hack.file(`data/scene/${scene}.szs`))]; }));
  if (found.worlds.length === 1) return { ...write(found.worlds[0], open(found.worlds[0]), { id, name, episodes: true }, dir), left };
  // (the game's name left out where the hack has more to its own: 'Super Mario Sunshine Arcade 2'. Two digits, as the
  // levels are listed by name)
  const short = name.replace(/^super mario sunshine\s*[:-]?\s*(?=\S)/i, ''), pack = idOf(short);
  const levels = found.worlds.map((world, index) => {
    const number = String(index + 1).padStart(2, '0'), level = { id: `${pack.slice(0, 50)}-world-${number}`, name: `${short} World ${number}`, episodes: true };
    return write(world, open(world), level, path.join(dir, level.id));
  });
  return { id: pack, name: short, levels, left };
}

// One level's folder: its stages (each an episode if `episodes`) and its level.ini.
function writeStages(hack, { id, name, author, stages, opened, table, params, episodes = false }, slot, dir) {
  if (stages.length > slot.episodes) throw new Error(`The patch's level has ${stages.length} stages, more than the ${slot.episodes} your game has room for.`);
  const fix = FIXES[id] || {}, settings = stages.map(stage => stageSettings(hack, stage.scene, fix.tracks));
  const jumpChange = params.changed.find(change => change.name === params.jump?.name), ownJump = jumpChange ? jumpChange.before : params.jump?.data;
  // its Shines, each with a number of its own (the save keeps them by it): as the hack has them, unless two stages share one
  const used = new Set();
  const shineOf = []; // each episode's
  let blues = 0;
  if (episodes) {
    // any Shine of an episode's stage is that episode's; its blue coins numbered apart from the others' too
    const coinsUsed = new Set();
    for (const { scene } of stages) {
      const { shines, coins } = opened.get(scene);
      let value = shines.length ? shines[0].value : -1;
      if (shines.length) {
        if (value < 0 || value >= SHINES || used.has(value)) for (value = 0; used.has(value);) value++;
        used.add(value);
        for (const shine of shines) shine.set(value);
      }
      shineOf.push(value);
      const own = new Map(); // (the same coin twice in one stage stays one)
      for (const coin of coins) {
        if (!own.has(coin.value)) {
          let flag = coin.value;
          if (flag < 0 || flag >= BLUES || coinsUsed.has(flag)) for (flag = 0; coinsUsed.has(flag);) flag++;
          if (flag >= BLUES) continue;
          own.set(coin.value, flag); coinsUsed.add(flag);
        }
        coin.set(own.get(coin.value));
      }
    }
    blues = coinsUsed.size;
  } else for (const { scene } of stages) {
    const mine = new Set();
    for (const shine of opened.get(scene).shines) {
      let value = shine.value;
      if (mine.has(value)) continue; // the same Shine twice in one stage
      if (value < 0 || value >= SHINES || used.has(value)) { value = 0; while (used.has(value) || mine.has(value)) value++; if (value >= SHINES) continue; shine.set(value); }
      mine.add(value);
    }
    for (const value of mine) used.add(value);
    blues += opened.get(scene).blues;
  }
  fs.mkdirSync(dir, { recursive: true });
  stages.forEach(({ scene }, index) => {
    const stage = opened.get(scene), fludd = fix.fludd?.[scene] ?? settings[index].fludd;
    if (fludd !== undefined) stage.fludd.set(fludd);
    const gravity = settings[index].gravity, jump = gravity > 0 && gravity < 10 && params.jump ? withGravity(params.jump.data, gravity) : null;
    if (jump && !(ownJump && ownJump.equals(jump))) stage.put(params.jump.name, jump); // (before the hack's plain one, which then stays out)
    for (const { name: file, data } of params.changed) if (!(jump && file === params.jump.name)) stage.put(file, data);
    for (const link of stage.links) {
      const to = target(link.value), leads = table[to.area]?.[to.episode === 0xff ? 0 : to.episode];
      const wanted = fix.warps?.[scene]?.[leads] || leads, next = fix.closed?.includes(wanted) ? 0 : stages.findIndex(s => s.scene === wanted);
      if (next >= 0) link.set((slot.area + 1) << 8 | next); // (a stage left out: the way to it back to the first stage)
    }
    fs.writeFileSync(path.join(dir, `stage${index}.szs`), stage.pack());
  });
  const line = text => String(text || '').replace(/[\r\n]+/g, ' ').trim();
  const tracks = new Map(); // a track two stages share is there once
  let music = '';
  settings.forEach(({ track, volume, cut }, index) => {
    if (!track) return;
    if (!tracks.has(track)) { tracks.set(track, `music${index}.adp`); fs.writeFileSync(path.join(dir, tracks.get(track)), hack.read(hack.files.get(track).offset, cut ? cut.frames / 28 * 32 : hack.files.get(track).size)); }
    music += `stage${index}_music = ${tracks.get(track)}\nstage${index}_music_volume = ${volume}\n${cut ? `stage${index}_music_loop = ${cut.loop}\n` : ''}`;
  });
  // the stages with no track of their own: the game's music where the hack has them (the first such stage's, for them all)
  const plain = stages.find((_, index) => !settings[index].track), theme = plain && musicOf(plain.area, plain.scene);
  // (Yoshi's Shine is never in a level made of a hack's world, so its eggs are there anyway)
  const egg = settings.some(setting => setting.egg) || (episodes && stages.some(({ scene }) => opened.get(scene).egg));
  fs.writeFileSync(path.join(dir, 'level.ini'), `id = ${id}\nname = ${line(name)}\nauthor = ${line(author)}\ndescription = \nshines = ${fix.shines ?? used.size}\nblue_coins = ${fix.blues ?? Math.min(blues, 50)}\n`
    + (episodes ? `episodes = ${stages.length}\n` + stages.map((_, index) => `episode${index} = Level ${index + 1}\nepisode${index}_shine = ${shineOf[index]}\n`).join('') : '')
    + (theme ? `music = ${theme}\n` : '') + 'stage_objects = 1\n' + music + (egg ? 'yoshi_egg = 1\n' : '') + (music || egg ? MAP_TELEPORT : ''));
  return { id, name, stages: stages.map(s => s.scene), music: tracks.size, shines: fix.shines ?? used.size, ...(episodes ? { without: stages.filter((_, index) => shineOf[index] < 0).map(s => s.scene) } : {}),
    moves: [...params.changed.map(({ name: file, data, before }) => { const what = before ? paramChanges(before, data) : ['new']; return `${file}${what.length ? `: ${what.join(', ')}` : ''}`; }),
      ...stages.flatMap(({ scene }, index) => settings[index].gravity === undefined ? [] : [`${scene}: jump gravity ${Number(settings[index].gravity.toPrecision(4))}`])] };
}

// The whole of it: the patch applied to the disc at `rom` in the temporary file `temp` (deleted again), and its level
// written into `dir`. `onProgress(percent)` while it is applied, then (100, { done, total }) for each stage of a pack.
function build({ rom, patchFile, slot, dir, temp }, onProgress = null) {
  const original = new Disc(rom);
  let hack = null;
  try {
    if (original.gameId !== 'GMSE01') throw new Error(WRONG_DISC);
    const size = original.blocks ? DISC_SIZE : fs.fstatSync(original.fd).size;
    let shown = -1;
    try {
      xdelta.applyPatch(patchFile, { size, read: (offset, length) => original.read(offset, length) }, temp, (done, total) => {
        const percent = Math.floor(done / total * 100);
        if (percent !== shown) onProgress?.(shown = percent);
      });
    } catch (error) { throw error.wrongSource ? new Error(WRONG_DISC) : error; }
    try { hack = new Disc(temp); } catch (_) { throw new Error('That patch doesn\'t make a Super Mario Sunshine disc.'); }
    if (!hack.files.has('data/stagearc.bin')) throw new Error('That patch doesn\'t make a Super Mario Sunshine disc.');
    return writeLevel(hack, original, slot, dir, patchFile, (done, total) => onProgress?.(100, { done, total }));
  } finally {
    hack?.close();
    original.close();
    fs.rmSync(temp, { force: true });
  }
}

module.exports = { build, writeLevel, findStages, openStage, readParams, idOf, nameOfFile, DISC_SIZE, WRONG_DISC };
