'use strict';
// A World editor level written as a custom level's folder (level.ini and its stages' archives), on the launcher's
// main thread or in level-build-worker.js.
const fs = require('node:fs');
const path = require('node:path');
const world = require('./world');

// A level as the game's custom levels take it (ext/levels/README.md): a folder with level.ini and
// stage0.szs, stage1.szs... (its episodes, then the levels its stage exits lead to), each a stage of
// the slot's area; its stage exits between them lead to those stages. Its Shines are numbered here,
// each episode's after the one before (the game keeps them as the level's own), and level.ini says
// which is each episode's own (the first it has), for the episode select.
// `onProgress(done, total)`: after each stage's archive is written.
function writeLevelFolder(library, project, slot, dir, onProgress = null) {
  const { episodes, main, sublevels, subStages, subStageOf, usedBy } = world.stagePlan(project);
  const stages = [...main, ...subStages];
  if (stages.length > slot.episodes) throw new Error(`A level has room for ${slot.episodes} stages (its episodes and the levels its stage exits lead to), not ${stages.length}.`);
  // each stage's exits: an episode's lead to its own copy of each sublevel; a sublevel's lead back to the episode
  // that has it (one shared by several: to the first, and the game takes Mario back to the one he came from)
  const exitsFor = s => { const k = s < main.length ? s : usedBy[s - main.length].length === 1 ? usedBy[s - main.length][0] : 0, kk = s < main.length ? s : usedBy[s - main.length][0];
    return Object.fromEntries([[project.base, { area: slot.area, episode: k }], ...sublevels.map((sub, i) => [sub.base, { area: slot.area, episode: subStageOf[i][kk] }])]); };
  // each Shine its number as the editor gave it (kept from export to export), or the first free one where it has
  // none or another Shine of the same stage has it. The same number in several stages (an episode's copies, a
  // sublevel's versions) is the same Shine: taken in one, it is taken in all, and counted once
  const used = new Set();
  for (const stage of stages) for (const added of stage.added || []) if (added.type === 'Shine' && Number.isInteger(added.shine)) used.add(added.shine);
  const stageShines = stages.map(stage => { const mine = new Set(); return (stage.added || []).map(added => {
    if (added.type !== 'Shine') return undefined;
    if (Number.isInteger(added.shine) && !mine.has(added.shine)) { mine.add(added.shine); return added.shine; }
    return null;
  }); });
  let free = 0;
  const numbered = stages.map((stage, s) => ({ ...stage, levelExits: exitsFor(s), levelFlyIn: s < main.length ? 'fly' : 'none', added: (stage.added || []).map((added, a) => {
    if (added.type !== 'Shine') return added;
    let shine = stageShines[s][a];
    if (shine === null) {
      while (used.has(free) && free < 120) free++;
      if (free >= 120) return added;
      shine = free; used.add(free);
    }
    return { ...added, shine };
  }) }));
  // each blue coin a number of its own in the level (0..49, the flags the game keeps for a level's blue coins):
  // copied coins keep the number of the one they were copied from, so one taken took them all. The same place
  // in another episode of the same stage is the same coin (its number the same)
  const blueIds = new Map();
  for (const stage of numbered) stage.added = stage.added.map(added => {
    if (added.type !== 'CoinBlue') return added;
    const key = `${stage.base}|${added.transform.position.map(v => Math.round(v)).join(',')}`;
    if (!blueIds.has(key) && blueIds.size < 50) blueIds.set(key, blueIds.size);
    return blueIds.has(key) ? { ...added, blue: blueIds.get(key) } : added;
  });
  fs.mkdirSync(dir, { recursive: true });
  numbered.forEach((stage, index) => {
    let data;
    try { data = world.buildArchive(library, stage).data; }
    catch (error) { throw new Error(`${stage.name || 'A stage'}${index < main.length && main.length > 1 ? ` (episode ${index + 1})` : ''}: ${error.message}`); }
    fs.writeFileSync(path.join(dir, `stage${index}.szs`), data);
    onProgress?.(index + 1, numbered.length);
  });
  const id = project.name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'my-level';
  const line = text => String(text || '').replace(/[\r\n]+/g, ' ').trim();
  // the texts in other languages a level file may carry ({ sv: '...', 'pt-br': '...' }): name.sv = ..., the game
  // shows the one in its language. packNames has them in letters only a language pack's own fonts have (Cyrillic,
  // Arabic, Chinese...): name_ru = ..., a key of its own, as a game too old to show them would show question marks
  const translated = (key, texts, mark = '.') => Object.entries(texts && typeof texts === 'object' ? texts : {})
    .filter(([code, text]) => /^[a-z]{2}(-[a-z]{2})?$/i.test(code) && line(text)).map(([code, text]) => `${key}${mark}${code.toLowerCase()} = ${line(text)}\n`).join('');
  // its Shines and blue coins, for the pause menu's count of them (what it has of its own, of how many)
  // each Shine once: the same Shine (its number) in several stages, such as a sublevel's versions, is one
  const shineCount = new Set(numbered.flatMap(stage => stage.added.filter(a => a.type === 'Shine' && Number.isInteger(a.shine)).map(a => a.shine))).size;
  const episodeLines = main.length > 1 ? `episodes = ${main.length}\n` + numbered.slice(0, main.length).map((stage, i) => {
    // the Shine the editor names as the episode's own, else its first
    // (its sublevels' Shines too, as that episode has them: one there may be the episode's own)
    const theirs = numbered.slice(main.length).filter((_, j) => usedBy[j].includes(i)).flatMap(sub => sub.added);
    const own = [...stage.added, ...theirs].filter(a => a.type === 'Shine' && Number.isInteger(a.shine)).map(a => a.shine);
    const shine = own.includes(episodes[i].shine) ? episodes[i].shine : own.length ? own[0] : -1;
    return `episode${i} = ${line(episodes[i].name)}\n` + translated(`episode${i}`, episodes[i].names) + translated(`episode${i}`, episodes[i].packNames, '_') + `episode${i}_shine = ${shine}\n`;
  }).join('') : '';
  // its picture, for Map Teleport's Custom levels page (the editor's, 480 by 270)
  if (project.picture) fs.writeFileSync(path.join(dir, 'picture.png'), Buffer.from(project.picture.slice(project.picture.indexOf(',') + 1), 'base64'));
  // the mods it needs: modN = id|oldest version|name (Map Teleport checks them before letting a player in)
  const modLines = (project.requires || []).map((mod, i) => `mod${i} = ${mod.id}|${mod.version || ''}|${mod.name}\n`).join('');
  fs.writeFileSync(path.join(dir, 'level.ini'), `id = ${id}\nname = ${line(project.name)}\n` + translated('name', project.names) + translated('name', project.packNames, '_') + `author = ${line(project.author)}\ndescription = ${line(project.description)}\n` + translated('description', project.descriptions)
    + `shines = ${shineCount}\nblue_coins = ${blueIds.size}\n` + episodeLines + modLines
    // its stages' own objects made to work (the World editor's choice): the game loads what they need
    + ([project, ...(project.sublevels || [])].some(stage => stage.stageObjects) ? 'stage_objects = 1\n' : '')
    // the stages where Mario has no FLUDD (an episode's, a sublevel's every version)
    + (() => { const none = stages.map((stage, s) => s < main.length ? (project.episodes?.length ? project.episodes[s]?.noFludd : project.noFludd) : stage.noFludd).flatMap((on, s) => on ? [s] : []);
      return none.length ? `no_fludd = ${none.join(',')}\n` : ''; })());
  return { stages: stages.length, episodes: main.length };
}

module.exports = { writeLevelFolder };
