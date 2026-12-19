'use strict';

// Maker command: a level folder of whole stage archives (level.ini, stage0.szs...) -> <id>.smslevel, a level patch
// that holds only what its maker changed or added (see src/level-patch.js).
//   node scripts/make-level-patch.js <level folder> <the game's own scene folder (data/scene) or a .iso> [out.smslevel]
const fs = require('fs');
const path = require('path');
const levelPatch = require('../src/level-patch');

const [folder, game, out] = process.argv.slice(2);
if (!folder || !game) { console.error('node scripts/make-level-patch.js <level folder> <data/scene folder or .iso> [out.smslevel]'); process.exit(1); }
let archives;
if (fs.statSync(game).isDirectory()) archives = fs.readdirSync(game).filter(name => /\.(szs|arc)$/i.test(name)).map(name => fs.readFileSync(path.join(game, name)));
else {
  const { Disc } = require('../src/disc');
  const disc = new Disc(game);
  try { archives = [...disc.files.keys()].filter(file => /^data\/scene\/[^/]+\.szs$/.test(file)).map(file => disc.file(file)); } finally { disc.close(); }
}
const { patch, kept, carried, carriedBytes } = levelPatch.make(folder, archives);
const id = (/^id\s*=\s*(.+)$/m.exec(patch.ini) || [])[1]?.trim() || path.basename(folder);
const file = out || `${id}.smslevel`;
fs.writeFileSync(file, JSON.stringify(patch));
console.log(`${file}: ${patch.stages.length} stages, ${kept} files from the game's disc, ${carried} of the maker's own (${(carriedBytes / 1048576).toFixed(1)} MB), ${(fs.statSync(file).size / 1048576).toFixed(1)} MB`);
