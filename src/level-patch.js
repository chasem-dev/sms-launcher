'use strict';

// Levels made as whole stage archives (stage0.szs, stage1.szs... and a level.ini, as other tools make them, such as
// the Arcade 2 levels) shared without the game's own files: a level patch (<id>.smslevel) holds each archive's
// folders and files, where a file that is on the game disc as it is is named only by its SHA-1, and only what its
// maker changed or added is in it. Installing it builds each archive again from the player's own disc.
//
// { format: 'sms-level', version: 1, ini: '<level.ini>', picture?: '<base64 PNG>',
//   stages: [{ file: 'stage0.szs', syncIds, root: { name, entries: [{ dir }, { file: { name, flags, id, sha1, size } | { name, flags, id, data } }] } }] }

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const archive = require('./archive');

const FORMAT = 'sms-level';
const sha1 = data => crypto.createHash('sha1').update(data).digest('hex');
const STAGE = /^stage\d{1,2}\.szs$/;
const NAME = /^[^/\\\0]{1,200}$/;

// Every file of the game's own archives (the disc's), by SHA-1: (sha1) => Buffer or undefined.
function discFiles(archives) {
  const index = new Map();
  for (const buffer of archives) {
    let files;
    try { files = archive.rarc(buffer); } catch (_) { continue; }
    for (const data of files.values()) { const h = sha1(data); if (!index.has(h)) index.set(h, data); }
  }
  return index;
}

// A level folder (level.ini, stageN.szs, picture.png) and the game's own archives -> a level patch.
function make(folder, gameArchives) {
  const index = new Set(discFiles(gameArchives).keys());
  let kept = 0, carried = 0, carriedBytes = 0;
  const node = dir => ({ name: dir.name, entries: dir.entries.map(e => {
    if (e.dir) return { dir: node(e.dir) };
    const f = e.file, h = sha1(f.data), head = { name: f.name, flags: f.flags, id: f.id };
    if (index.has(h)) { kept++; return { file: { ...head, sha1: h, size: f.data.length } }; }
    carried++, carriedBytes += f.data.length;
    return { file: { ...head, data: Buffer.from(f.data).toString('base64') } };
  }) });
  const stages = fs.readdirSync(folder).filter(name => STAGE.test(name)).sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0])).map(file => {
    const tree = archive.readTree(fs.readFileSync(path.join(folder, file)));
    return { file, syncIds: tree.syncIds, root: node(tree.root) };
  });
  if (!stages.length) throw new Error(`${folder} has no stage0.szs.`);
  const patch = { format: FORMAT, version: 1, ini: fs.readFileSync(path.join(folder, 'level.ini'), 'utf8'), stages };
  const picture = path.join(folder, 'picture.png');
  if (fs.existsSync(picture)) patch.picture = fs.readFileSync(picture).toString('base64');
  return { patch, kept, carried, carriedBytes };
}

const isPatch = data => Boolean(data) && data.format === FORMAT;

// The SHA-1s a patch needs from the disc.
function needs(patch) {
  const out = new Set();
  const walk = dir => { for (const e of dir.entries || []) if (e.dir) walk(e.dir); else if (e.file && e.file.sha1) out.add(e.file.sha1); };
  for (const stage of patch.stages || []) walk(stage.root);
  return out;
}

// Builds a level patch into `dir` from the game's own archives (an iterable of Buffers, read as needed, stopping
// once every file the level needs is found).
function build(patch, gameArchives, dir) {
  if (!isPatch(patch) || patch.version !== 1 || !Array.isArray(patch.stages) || !patch.stages.length || typeof patch.ini !== 'string')
    throw new Error('This is not a level the launcher can install.');
  const want = needs(patch), found = new Map();
  if (want.size)
    for (const buffer of gameArchives) {
      let files;
      try { files = archive.rarc(buffer); } catch (_) { continue; }
      for (const data of files.values()) { const h = sha1(data); if (want.has(h) && !found.has(h)) found.set(h, data); }
      if (found.size === want.size) break;
    }
  if (found.size < want.size) throw new Error(`Your game disc is missing ${want.size - found.size} of the files this level is built from: it needs the game's own disc (the GameCube's Super Mario Sunshine, not a modified one).`);
  const tree = d => {
    if (!NAME.test(String(d.name))) throw new Error('This level file is damaged.');
    return { name: d.name, entries: d.entries.map(e => {
      if (e.dir) return { dir: tree(e.dir) };
      const f = e.file;
      if (!f || !NAME.test(String(f.name))) throw new Error('This level file is damaged.');
      const data = f.sha1 ? found.get(f.sha1) : Buffer.from(String(f.data || ''), 'base64');
      return { file: { name: f.name, flags: f.flags & 0xff, id: f.id & 0xffff, data } };
    }) };
  };
  fs.mkdirSync(dir, { recursive: true });
  for (const stage of patch.stages) {
    if (!STAGE.test(String(stage.file))) throw new Error('This level file is damaged.');
    fs.writeFileSync(path.join(dir, stage.file), archive.yaz0Encode(archive.writeTree({ root: tree(stage.root), syncIds: stage.syncIds !== false })));
  }
  fs.writeFileSync(path.join(dir, 'level.ini'), patch.ini.replace(/\r\n/g, '\n'));
  if (typeof patch.picture === 'string') fs.writeFileSync(path.join(dir, 'picture.png'), Buffer.from(patch.picture, 'base64'));
  return { stages: patch.stages.length };
}

module.exports = { FORMAT, make, build, isPatch, needs, discFiles, sha1 };
