// World editor: a stage from the player's disc in 3D, with a catalog of
// everything the game places in any stage. Players move, add and remove
// objects, paint ground types onto the stage's collision, walk around it, and
// export the result as the game's own scene files.
import * as THREE from '../node_modules/three/build/three.module.js';
import { tevMaterial, LIGHT } from './world-tev.js';
import { Reflector } from './world-mirror.js';
import { createGizmo } from './world-gizmo.js';

const $ = id => document.getElementById(id);
const page = $('world-editor');
const WRAP = [THREE.ClampToEdgeWrapping, THREE.RepeatWrapping, THREE.MirroredRepeatWrapping];
const DEG = Math.PI / 180;
const HISTORY = 100;

let levels = null, catalog = null, surfaces = [];
let level = null, project = null, view = null;
let selected = null, tool = 'select', placing = null;
// More selected with it (Ctrl+A, Ctrl+click, a paste): moved, deleted, copied and duplicated together with `selected`.
let group = [];
let clipboard = null; // what Ctrl+C copied: [{ piece } | { added }], kept across stages
let brush = { id: null, radius: 400 };
// Paint either textures onto the stage's own faces or ground types onto its collision.
let paintMode = 'texture', textureBrush = 'delfino-sand';
let buildKind = 'floor', buildTextures = { top: 'delfino-tiles', side: 'delfino-white-wall' };
let texturePaintVersion = 0;
// The level's own textures: their settings are in project.textures (and its
// undo history); their pictures (PNG, base64) are kept here by id, once.
const texturePngs = new Map();
let userPalette = [], paletteVersion = 0;
// The level's own 3D models likewise: project.models has their names, sizes
// and triangle counts; their parts (arrays and pictures, base64) are kept here.
const modelData = new Map();
let catalogBase = null;
// Retextures: project.retextures maps "file|texture name" to { id } (a
// picture in texturePngs); decoded once each for the 3D view.
const retextureImages = new Map();  // picture id -> Promise<{ width, height, data }>
let pictureCounter = 0;
// Pieces of these kinds are drawn from a model; the rest are built from their size and textures.
const MODEL_PIECES = new Set(['prefab', 'model']);
const BUILD = window.smsWorldBuild;
let undoStack = [], redoStack = [], dirty = false, busy = false;
// Editing one of the level's own levels (its sublevels, project.sublevels): the whole level as it was
// when it was switched to, and which one; project is that sublevel then.
let parentLevel = null;
let filter = { text: '', category: 'all', world: 'all' };
let booting = null;

window.smsOnPage('world', {
  show() {
    // Back before an earlier start finished: show the stage once it has.
    if (booting) booting.then(() => { if (!page.hidden && level && !view && !busy) showLevel(savedCamera); });
    else booting = boot().finally(() => { booting = null; });
  },
  hide() {
    if (tool === 'walk') setTool('select');
    savedCamera = view?.getCamera() || savedCamera;
    view?.dispose();
    view = null;
    window.sms.worldRelease().catch(() => {});
  }
});
// three.js can take longer to load than the launcher takes to show its tabs:
// if the page opened before this module ran, start now.
if (!page.hidden) booting ||= boot().finally(() => { booting = null; });

// --- Loading -------------------------------------------------------------------

async function boot() {
  try {
    if (!levels) {
      setStatus('Reading the stages on your disc…', true);
      levels = await window.sms.worldLevels();
      surfaces = levels.surfaces;
      renderLevelPicker();
      renderSurfaceSwatches();
      renderTextureSwatches();
      renderBuildPanel();
    }
    if (!catalog) {
      setStatus('Cataloguing everything placed in every stage… (only the first time)', true);
      catalogBase = withFlyInPoints(withStagePieces(await window.sms.worldCatalog()));
      catalog = withUserModels(catalogBase);
      renderFilters();
      renderCatalog();
    }
    if (page.hidden) return;
    await loadModMarkers();
    syncScene();
    if (!project) await openLevel(levels.defaultScene);
    else if (!view) await showLevel(savedCamera);
  } catch (error) {
    setStatus(error.message || String(error), false, true);
  }
}

// Loads a stage, with a saved level's edits if given; false if it didn't.
async function openLevel(scene, saved = null, part = false) {
  if (busy) return false;
  if (!part) parentLevel = null; // another level: not a part of the one before
  busy = true;
  stopWalk();
  setStatus(`Loading ${sceneLabel(scene)}…`, true);
  try {
    level = await window.sms.worldLoad(scene);
    texturePngs.clear();
    modelData.clear();
    project = saved ? normalizeProject(saved, scene) : newProject(scene);
    // a stage emptied of all its objects (a plain level's sublevel): none of them shown or exported, as a
    // new plain level does (the export's emptyAll leaves some kinds, Bianco Hills' poles and palms)
    if (project.emptyAll) for (const object of level.objects) if (object.transform && object.type !== 'Mario' && !project.edits[object.id]) project.edits[object.id] = { removed: true };
    undoStack = []; redoStack = []; dirty = false; selected = null;
    $('world-level').value = pickerValue();
    $('world-name').value = project.name;
    await syncTextures();
    await syncModels();
    await showLevel();
    await syncRetextures();
    renderOutline();
    renderInspector();
    syncButtons();
    scheduleBudget();
    setStatus('');
    return true;
  } catch (error) {
    setStatus(error.message || String(error), false, true);
    return false;
  } finally { busy = false; }
}

function newProject(scene) {
  return { format: 'sms-world', version: 1, name: `My ${sceneLabel(scene)}`, base: scene, disc: levels.disc.gameId, edits: {}, added: [], paint: {}, pieces: [], texturePaint: {}, blank: false, plain: false, textures: [], models: [], retextures: {}, wires: [], sun: '' };
}

// A plain level: a stage emptied of everything but Mario's start, its sea too (its sky stays),
// with a floor below that ends a fall. Built on Delfino Plaza, or the first stage there is.
const PLAIN = '__plain__';
const BIG_MODEL = 20000;  // triangles: a model this big starts in a file of its own
const plainBase = () => levels.scenes.dolpic0 ? 'dolpic0' : Object.keys(levels.scenes)[0];
async function openPlainLevel() {
  if (!await openLevel(plainBase())) return;
  project.name = 'My plain level';
  project.blank = project.plain = true;
  for (const object of level.objects) if (object.transform && object.type !== 'Mario') project.edits[object.id] = { removed: true };
  $('world-name').value = project.name;
  $('world-level').value = PLAIN;
  dirty = false;
  syncScene(); renderOutline(); renderInspector(); syncButtons(); scheduleBudget();
}

function normalizeProject(saved, scene) {
  return {
    ...newProject(scene), ...saved, base: scene, edits: { ...saved.edits }, added: [...(saved.added || [])], paint: { ...saved.paint },
    pieces: (saved.pieces || []).map(piece => ({ ...piece })), editorHidden: [...(saved.editorHidden || [])], texturePaint: { ...saved.texturePaint }, blank: Boolean(saved.blank || saved.plain), plain: Boolean(saved.plain),
    textures: (saved.textures || []).flatMap(({ png, ...texture }) => {
      if (png) texturePngs.set(texture.id, png);
      return texturePngs.has(texture.id) ? [texture] : [];
    }),
    models: (saved.models || []).flatMap(model => {
      if (model.parts) modelData.set(model.id, model);
      return modelData.has(model.id) ? [{ id: model.id, label: model.label, triangles: model.triangles, size: model.size, ...(model.separate ? { separate: true } : {}) }] : [];
    }),
    retextures: Object.fromEntries(Object.entries(saved.retextures || {}).flatMap(([key, texture]) => {
      if (texture?.png) { const id = `loaded-${pictureCounter++}`; texturePngs.set(id, texture.png); return [[key, { id }]]; }
      return texture?.id && texturePngs.has(texture.id) ? [[key, { id: texture.id }]] : [];
    })),
  };
}

// The level as it's saved, exported and played: its textures with their pictures.
const fullProject = () => (numberShines(), {
  ...withEpisodesInPlace(project), textures: (project.textures || []).filter(t => texturePngs.has(t.id)).map(t => ({ ...t, png: texturePngs.get(t.id) })),
  models: (project.models || []).filter(m => modelData.has(m.id)).map(m => ({ ...modelData.get(m.id), label: m.label, separate: Boolean(m.separate) })),
  retextures: Object.fromEntries(Object.entries(project.retextures || {}).filter(([, t]) => texturePngs.has(t.id)).map(([key, t]) => [key, { png: texturePngs.get(t.id) }])),
});


// --- Parts: the level and its own levels (sublevels: an interior, a secret level) --------------------
// The whole level, the part being edited in its place: what's saved, exported and played.
function wholeProject() {
  const full = fullProject();
  if (!parentLevel) return full;
  const whole = { ...parentLevel.project, sublevels: [...parentLevel.project.sublevels] };
  const { file, playEpisode, ...part } = full;
  whole.sublevels[parentLevel.index] = part;
  return whole;
}
function renderParts() {
  const subs = parentLevel ? parentLevel.project.sublevels : project?.sublevels || [];
  $('world-part-row').hidden = !subs.length;
  // (a part: the level's episodes, to edit what it has in each)
  $('world-episode-row').hidden = parentLevel ? !(parentLevel.project.episodes?.length > 1) : false;
  $('world-episodes').hidden = Boolean(parentLevel);
  $('world-level-panel').hidden = Boolean(parentLevel); // (the level's, not a part's)
  if (!subs.length) return;
  const select = $('world-part');
  const main = parentLevel ? parentLevel.project.name : project.name;
  select.replaceChildren(new Option(`${main} (the level)`, '-1'), ...subs.map((sub, i) => new Option(parentLevel?.index === i ? project.name : sub.name, String(i))));
  select.value = String(parentLevel ? parentLevel.index : -1);
  $('world-part-remove').hidden = !parentLevel;
}
async function switchPart(index) {
  if (index === (parentLevel ? parentLevel.index : -1)) return;
  const wasDirty = dirty, whole = wholeProject(), file = parentLevel ? parentLevel.file : project.file;
  const target = index < 0 ? whole : whole.sublevels[index];
  if (!target) return;
  const before = parentLevel;
  parentLevel = index < 0 ? null : { project: whole, index, file };
  if (!await openLevel(target.base, target, true)) { parentLevel = before; renderParts(); return; }
  if (!parentLevel) project.file = file;
  // a part of a level with episodes: the level's episodes (by name), shown in the one the level was in
  if (parentLevel && parentLevel.project.episodes?.length > 1) {
    const names = parentLevel.project.episodes.map(e => e.name);
    project.episodes = names.map((name, i) => ({ ...(project.episodes?.[i] || {}), name }));
    const at = Math.min(Number(parentLevel.project.playEpisode) || 0, names.length - 1);
    if (at) switchEpisode(at);
    renderEpisodes(); syncScene(); renderOutline(); renderInspector(); scheduleBudget();
  }
  dirty = wasDirty;
  syncButtons();
}
$('world-part').addEventListener('change', event => switchPart(Number(event.target.value)));
// the part chosen at the top, removed: back to the level first, as the part is the level's
$('world-part-remove').addEventListener('click', async () => {
  if (!parentLevel) return;
  const i = parentLevel.index;
  await switchPart(-1);
  if (!parentLevel) removePart(i);
});

// --- Episodes (a custom level's: one map, each with its own name and objects) ----------------------
// The episode being edited keeps its objects in the project's own edits and added (so everything
// that edits objects works on it); the others keep theirs in project.episodes. project.episode says
// which is being edited, and is part of the project so undo brings the right one back.
const episodeCount = () => Math.max(1, project?.episodes?.length || 0);
const currentEpisode = () => Math.min(project?.episode || 0, episodeCount() - 1);
function withEpisodesInPlace(p) {
  const { episode = 0, ...rest } = p;
  if (!rest.episodes?.length) return rest;
  const objectsOf = i => i === episode ? { edits: rest.edits, added: rest.added, flyIn: rest.flyIn } : { edits: rest.episodes[i].edits || {}, added: rest.episodes[i].added || [], flyIn: rest.episodes[i].flyIn };
  // (a part's episode it has nothing of its own in: none saved, it has the first's)
  const own = i => i === episode || rest.episodes[i].added || rest.episodes[i].edits;
  const first = objectsOf(0);
  return {
    ...rest, edits: first.edits, added: first.added, flyIn: first.flyIn, playEpisode: episode,
    episodes: rest.episodes.map((e, i) => ({ name: e.name, ...Number.isInteger(e.shine) ? { shine: e.shine } : {}, ...e.noFludd ? { noFludd: true } : {}, ...i === 0 || !own(i) ? {} : objectsOf(i) })),
  };
}
// Every Shine of the level its own number (0..119), kept once given (saved with the level), so a
// player's progress stays with the Shine however the level changes: a copy in a new episode, or one
// placed with no number, gets the first free one.
function numberShines() {
  if (!project) return;
  const lists = project.episodes?.length ? project.episodes.map((e, i) => i === currentEpisode() ? project.added : (e.added || [])) : [project.added];
  const used = new Set(), redo = [];
  // (in a part: the numbers the rest of the level has are taken)
  if (parentLevel) { const whole = parentLevel.project, rest = [whole.added || [], ...(whole.episodes || []).map(e => e.added || []), ...(whole.sublevels || []).filter((_, i) => i !== parentLevel.index).flatMap(sub => [sub.added || [], ...(sub.episodes || []).map(e => e.added || [])])];
    for (const a of rest.flat()) if (a.type === 'Shine' && Number.isInteger(a.shine)) used.add(a.shine); }
  // the same number in two episodes' lists is the same Shine (one Shine in several episodes, such as a 100-coin
  // Shine): kept; twice in one list, or one the rest of the level has, a new number
  const mine = new Set();
  for (const list of lists) {
    const here = new Set();
    for (const a of list) {
      if (a.type !== 'Shine') continue;
      if (Number.isInteger(a.shine) && a.shine >= 0 && a.shine < 120 && !used.has(a.shine) && !here.has(a.shine)) here.add(a.shine), mine.add(a.shine);
      else redo.push(a);
    }
  }
  for (const n of mine) used.add(n);
  let free = 0;
  for (const a of redo) {
    while (used.has(free)) free++;
    if (free >= 120) { delete a.shine; continue; }
    a.shine = free; used.add(free);
  }
}
const shineLabel = (a, i) => `${a.name || 'Shine'} ${i + 1}${a.shine === undefined ? '' : ` (number ${a.shine})`}`;
function switchEpisode(to) {
  const from = currentEpisode();
  if (to === from || !project.episodes?.[to]) return;
  project.episodes[from] = { ...project.episodes[from], edits: project.edits, added: project.added, flyIn: project.flyIn };
  let next = project.episodes[to];
  // a part's episode with nothing of its own yet: the first episode's to start from
  if (parentLevel && !next.added && !next.edits) { const first = project.episodes[0]; next = { ...next, edits: JSON.parse(JSON.stringify(first.edits || {})), added: JSON.parse(JSON.stringify(first.added || [])) }; }
  project.edits = next.edits || {};
  project.added = next.added || [];
  project.flyIn = next.flyIn;
  project.episodes[to] = { name: next.name, ...Number.isInteger(next.shine) ? { shine: next.shine } : {}, ...next.noFludd ? { noFludd: true } : {} };
  project.episode = to;
}
function renderEpisodes() {
  const select = $('world-episode');
  if (!project) return;
  const names = project.episodes?.length ? project.episodes.map(e => e.name) : [project.name];
  // (a part: the level's episodes only, made and named on the level)
  select.replaceChildren(...names.map((name, i) => new Option(`${i + 1}. ${name}`, String(i))), ...parentLevel ? [] : [new Option('+ New episode', 'new')]);
  select.value = String(currentEpisode());
  $('world-episode-name').value = names[currentEpisode()];
  // its own Shine: the one named, else its first
  numberShines();
  const shines = project.added.filter(a => a.type === 'Shine'), own = $('world-episode-shine');
  const chosen = project.episodes?.[currentEpisode()]?.shine;
  own.replaceChildren(...shines.map((a, i) => new Option(shineLabel(a, i), String(a.shine))));
  if (!shines.length) own.append(new Option('None placed yet', ''));
  own.value = shines.some(a => a.shine === chosen) ? String(chosen) : shines.length ? String(shines[0].shine) : '';
  own.disabled = shines.length < 2;
  $('world-episode-remove').disabled = episodeCount() < 2;
  $('world-episode-new').disabled = episodeCount() >= 8;
  $('world-episode-up').hidden = $('world-episode-down').hidden = Boolean(parentLevel) || episodeCount() < 2;
  $('world-episode-up').disabled = currentEpisode() === 0;
  $('world-episode-down').disabled = currentEpisode() >= episodeCount() - 1;
}
function newEpisode() {
  if (episodeCount() >= 8) return flash('A level has at most 8 episodes.', true);
  change('New episode', () => {
    if (!project.episodes?.length) project.episodes = [{ name: project.name }];
    const from = currentEpisode();
    project.episodes[from] = { ...project.episodes[from], edits: project.edits, added: project.added, flyIn: project.flyIn };
    // a copy of this one's objects, the added ones with new ids
    const copy = { name: `Episode ${project.episodes.length + 1}`, edits: JSON.parse(JSON.stringify(project.edits)), added: project.added.map(a => { const { shine, ...rest } = JSON.parse(JSON.stringify(a)); return { ...rest, uid: uid() }; }), ...project.flyIn ? { flyIn: JSON.parse(JSON.stringify(project.flyIn)) } : {} };
    project.episodes.push(copy);
    // the copy has this episode's pieces too
    for (const piece of project.pieces) if (Array.isArray(piece.episodes) && piece.episodes.includes(from)) piece.episodes.push(project.episodes.length - 1);
    project.episodes[from] = { name: project.episodes[from].name, ...Number.isInteger(project.episodes[from].shine) ? { shine: project.episodes[from].shine } : {} };
    project.episode = from;
    switchEpisode(project.episodes.length - 1);
    selected = null; group = [];
  });
}
function removeEpisode() {
  if (episodeCount() < 2) return;
  const at = currentEpisode();
  if (!confirm(`Remove episode ${at + 1} (${project.episodes[at].name}) and its objects?`)) return;
  change('Remove episode', () => {
    const to = at === 0 ? 1 : at - 1;
    switchEpisode(to);
    project.episodes.splice(at, 1);
    // pieces' episode numbers after it move down one; a piece in that episode only is then in none
    for (const piece of project.pieces) if (Array.isArray(piece.episodes)) piece.episodes = piece.episodes.filter(i => i !== at).map(i => i > at ? i - 1 : i);
    // down to one episode: a piece that was only in the removed one goes with it
    if (project.episodes.length === 1) project.pieces = project.pieces.flatMap(piece => {
      if (!Array.isArray(piece.episodes)) return [piece];
      if (!piece.episodes.length) return [];
      const { episodes, ...rest } = piece;
      return [rest];
    });
    project.episode = to > at ? to - 1 : to;
    if (project.episodes.length === 1) { delete project.episodes; project.episode = 0; }
    selected = null; group = [];
  });
}
$('world-episode').addEventListener('change', event => {
  const value = event.target.value;
  if (value === 'new') { newEpisode(); return renderEpisodes(); }
  const to = Number(value);
  if (!project.episodes?.length || to === currentEpisode()) return;
  // not an undoable change of the level: which episode is shown
  switchEpisode(to);
  selected = null; group = [];
  syncScene(); renderOutline(); renderInspector(); syncButtons(); scheduleBudget();
});
$('world-episode-name').addEventListener('change', event => {
  const name = event.target.value.replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  if (!name) return renderEpisodes();
  change('Rename episode', () => {
    if (!project.episodes?.length) project.episodes = [{ name: project.name }];
    project.episodes[currentEpisode()].name = name;
  });
});
$('world-episode-shine').addEventListener('change', event => {
  const shine = Number(event.target.value);
  if (!Number.isInteger(shine)) return;
  chooseEpisodeShine(shine);
  // and shown: selected, and the view taken to it
  const added = project.added.find(a => a.type === 'Shine' && a.shine === shine);
  const object = added && objectById(added.uid);
  if (object) { select(object.id); view?.focus(object); }
});
function chooseEpisodeShine(shine) {
  change('Choose the episode\'s Shine', () => {
    if (!parentLevel && !project.episodes?.length) project.episodes = [{ name: project.name }];
    // (in a part: the level's episode's, a Shine of this part)
    const eps = parentLevel ? parentLevel.project.episodes : project.episodes;
    if (eps?.[currentEpisode()]) eps[currentEpisode()].shine = shine;
  });
}
// a Shine selected in the stage: made the episode's own from its inspector
function syncEpisodeOwn() {
  const object = selected && objectById(selected), button = $('world-episode-own');
  const added = object?.added && object.type === 'Shine' ? project.added.find(a => a.uid === object.id) : null;
  // (in a part: a Shine of it can be the level's episode's own, Allebale)
  button.hidden = !added || (parentLevel && !(parentLevel.project.episodes?.length > 1));
  if (button.hidden) return;
  numberShines();
  const chosen = (parentLevel ? parentLevel.project.episodes : project.episodes)?.[currentEpisode()]?.shine, first = project.added.find(a => a.type === 'Shine');
  const isOwn = parentLevel ? chosen === added.shine : Number.isInteger(chosen) && project.added.some(a => a.type === 'Shine' && a.shine === chosen) ? chosen === added.shine : first === added;
  button.disabled = isOwn;
  button.textContent = isOwn ? 'This episode\'s Shine' : 'Make it this episode\'s Shine';
}
$('world-episode-own').addEventListener('click', () => {
  const object = selected && objectById(selected);
  const added = object && project.added.find(a => a.uid === object.id);
  if (added?.type === 'Shine') { numberShines(); chooseEpisodeShine(added.shine); }
});
$('world-episode-new').addEventListener('click', newEpisode);

// The episodes' order (the episode select's): this one swapped with the one before or after, with its objects, the
// pieces in it, and its version of each part
function moveEpisode(by) {
  const at = currentEpisode(), to = at + by;
  if (parentLevel || !project.episodes?.length || to < 0 || to >= project.episodes.length) return;
  change(by < 0 ? 'Move an episode earlier' : 'Move an episode later', () => {
    const eps = project.episodes;
    eps[at] = { ...eps[at], edits: project.edits, added: project.added, flyIn: project.flyIn };
    [eps[at], eps[to]] = [eps[to], eps[at]];
    const swap = i => i === at ? to : i === to ? at : i;
    const swapPieces = pieces => { for (const piece of pieces || []) if (Array.isArray(piece.episodes)) piece.episodes = piece.episodes.map(swap).sort((a, b) => a - b); };
    swapPieces(project.pieces);
    for (const sub of project.sublevels || []) {
      swapPieces(sub.pieces);
      if (!sub.episodes?.length) continue;
      // a part's version for an episode: its own, or (none) its first's
      const own = k => k === 0 ? { edits: sub.edits || {}, added: sub.added || [] } : sub.episodes[k]?.added || sub.episodes[k]?.edits ? { edits: sub.episodes[k].edits || {}, added: sub.episodes[k].added || [] } : null;
      const first = own(0), A = own(at) || first, B = own(to) || first;
      const set = (k, v) => {
        if (k === 0) { sub.edits = v.edits; sub.added = v.added; return; }
        const e = sub.episodes[k] || (sub.episodes[k] = { name: eps[k]?.name || '' });
        if (v === null) { delete e.edits; delete e.added; } else { e.edits = v.edits; e.added = v.added; }
      };
      const lo = Math.min(at, to), hi = Math.max(at, to), vLo = lo === at ? A : B, vHi = hi === at ? A : B;
      // (the later one gets the earlier's; the earlier the later's; one the same as the first's is the first's)
      set(lo, vHi);
      const newFirst = lo === 0 ? vHi : first;
      set(hi, JSON.stringify(vLo) === JSON.stringify(newFirst) ? null : vLo);
      sub.episodes.forEach((e, k) => { if (e && eps[k]) e.name = eps[k].name; });
    }
    const moved = eps[to];
    project.edits = moved.edits || {}; project.added = moved.added || []; project.flyIn = moved.flyIn;
    eps[to] = { name: moved.name, ...Number.isInteger(moved.shine) ? { shine: moved.shine } : {}, ...moved.noFludd ? { noFludd: true } : {} };
    project.episode = to;
    selected = null; group = [];
  });
}
// (the arrows beside the episode picker at the top)
$('world-episode-up').addEventListener('click', () => moveEpisode(-1));
$('world-episode-down').addEventListener('click', () => moveEpisode(1));

// --- Parts: added, removed; and the stages the level is played as ------------------------------------------
function renderPartsSection() {
  if (!project || parentLevel) return;
  const subs = project.sublevels || [];
  $('world-parts-list').replaceChildren(...subs.map((sub, i) => {
    const row = document.createElement('div'); row.className = 'world-parts-row';
    const text = document.createElement('span'); text.textContent = `${sub.name} (on ${sceneLabel(sub.base)})`;
    row.append(text); return row; // (removed with the ✕ beside the part picker at the top)
  }));
  if (!subs.length) { const none = document.createElement('p'); none.className = 'helper'; none.textContent = 'None yet.'; $('world-parts-list').append(none); }
  const used = new Set([project.base, ...subs.map(sub => sub.base)]), select = $('world-part-base');
  const keep = select.value;
  select.replaceChildren(...levels.worlds.flatMap(world => world.scenes.filter(scene => !used.has(scene)).map(scene => new Option(levels.scenes[scene].label, scene))));
  if ([...select.options].some(o => o.value === keep)) select.value = keep;
  $('world-part-add').disabled = !select.options.length || subs.length >= 8;
  renderStages();
}
$('world-part-add').addEventListener('click', () => {
  if (!project || parentLevel) return;
  const scene = $('world-part-base').value, name = ($('world-part-name').value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40) || sceneLabel(scene);
  if (!scene) return;
  const plain = $('world-part-plain').checked;
  change('Add a part', () => {
    const part = { ...newProject(scene), name, ...plain ? { blank: true, plain: true, emptyAll: true } : {} };
    delete part.disc;
    if (project.episodes?.length) part.episodes = project.episodes.map(e => ({ name: e.name }));
    project.sublevels = [...project.sublevels || [], part];
  });
  $('world-part-name').value = '';
  flash(`Added the part “${name}”. Choose it under Part, at the top, to build it; a stage exit leading to ${sceneLabel(scene)} takes Mario there.`);
});
function removePart(i) {
  const sub = project.sublevels?.[i];
  if (!sub) return;
  if (!confirm(`Remove the part “${sub.name}”, with everything in it? Stage exits leading there will lead nowhere. You can undo this.`)) return;
  change('Remove a part', () => {
    project.sublevels = project.sublevels.filter((_, k) => k !== i);
    if (!project.sublevels.length) delete project.sublevels;
  });
}
let stagesRun = 0;
async function renderStages() {
  if (!project || parentLevel) return;
  const run = ++stagesRun;
  let plan;
  try { plan = await window.sms.worldStagePlan(wholeProject()); } catch (_) { return; }
  if (run !== stagesRun) return;
  const over = plan.room && plan.stages.length > plan.room;
  $('world-stages-room').textContent = plan.room ? `${plan.stages.length} of the ${plan.room} a level has room for${over ? ': too many to install, merge or remove some' : ''}.` : `${plan.stages.length}.`;
  $('world-stages-room').classList.toggle('world-over', Boolean(over));
  const subs = project.sublevels || [];
  $('world-stages-list').replaceChildren(...plan.stages.map((stage, n) => {
    const row = document.createElement('div'); row.className = 'world-stages-row';
    const text = document.createElement('span');
    if (stage.kind === 'episode') text.textContent = `${n + 1}. Episode ${stage.episode + 1}: ${stage.name}`;
    else text.textContent = `${n + 1}. ${stage.name}${stage.episodes.length ? `, in episode${stage.episodes.length > 1 ? 's' : ''} ${stage.episodes.map(k => k + 1).join(', ')}` : ' (no episode leads there yet)'}`;
    row.append(text);
    // a part's version an episode has of its own: back to the first's (one stage fewer)
    const sub = stage.kind === 'part' ? subs[stage.part] : null;
    const owners = sub ? stage.episodes.filter(k => k > 0 && (sub.episodes?.[k]?.added || sub.episodes?.[k]?.edits)) : [];
    if (owners.length) {
      const merge = document.createElement('button'); merge.className = 'subtle danger'; merge.textContent = 'Use the first\'s';
      merge.title = `Episode${owners.length > 1 ? 's' : ''} ${owners.map(k => k + 1).join(', ')} then have the part as the first episode has it (this version's own objects go)`;
      merge.addEventListener('click', () => {
        if (!confirm(`Give episode${owners.length > 1 ? 's' : ''} ${owners.map(k => k + 1).join(', ')} the first episode's ${sub.name}? This version's own objects go. You can undo this.`)) return;
        change('Merge a part\'s version', () => { for (const k of owners) { const e = project.sublevels[stage.part].episodes[k]; delete e.added; delete e.edits; } });
      });
      row.append(merge);
    }
    return row;
  }));
  const select = $('world-stage-part'), keep = select.value;
  select.replaceChildren(...subs.map((sub, i) => new Option(sub.name, String(i))));
  if ([...select.options].some(o => o.value === keep)) select.value = keep;
  const k = currentEpisode(), sub = subs[Number(select.value)];
  $('world-stage-own').disabled = !sub || k === 0 || !project.episodes?.length || Boolean(sub.episodes?.[k]?.added || sub.episodes?.[k]?.edits);
}
$('world-stage-part').addEventListener('change', () => renderStages());
$('world-stage-own').addEventListener('click', () => {
  const i = Number($('world-stage-part').value), sub = project.sublevels?.[i], k = currentEpisode();
  if (!sub || k === 0) return;
  change('Give an episode its own version of a part', () => {
    const s = project.sublevels[i];
    s.episodes = project.episodes.map((e, j) => ({ ...(s.episodes?.[j] || {}), name: e.name }));
    s.episodes[k].edits = JSON.parse(JSON.stringify(s.edits || {}));
    s.episodes[k].added = JSON.parse(JSON.stringify(s.added || [])).map(a => { const { shine, ...rest } = a; return a.type === 'Shine' ? rest : a; });
  });
  flash(`Episode ${k + 1} has its own ${sub.name} now: choose it under Part to change it.`);
});

// The level's author, description and picture (a custom level's: Map Teleport's Custom levels page shows them)
function renderLevelDetails() {
  if (!project) return;
  if (document.activeElement !== $('world-author')) $('world-author').value = project.author || '';
  if (document.activeElement !== $('world-description')) $('world-description').value = project.description || '';
  $('world-picture').hidden = !project.picture;
  if (project.picture) $('world-picture').src = project.picture;
  $('world-picture-none').hidden = Boolean(project.picture);
  $('world-picture-remove').disabled = !project.picture;
  $('world-stage-objects').checked = Boolean(project.stageObjects);
  // a plain level: the stage it's built on, its enemies and objects the ones that work when placed
  $('world-built-on-row').hidden = !project.plain || Boolean(parentLevel);
  if (project.plain && !parentLevel) {
    const select = $('world-built-on');
    if (select.options.length !== Object.keys(levels.scenes).length) select.replaceChildren(...levels.worlds.flatMap(world => world.scenes.map(scene => new Option(levels.scenes[scene].label, scene))));
    select.value = project.base;
  }
}
$('world-stage-objects').addEventListener('change', event => {
  const on = event.target.checked;
  change(on ? 'Stage objects work' : 'Stage objects as they are', () => { if (on) project.stageObjects = true; else delete project.stageObjects; });
});
$('world-built-on').addEventListener('change', async event => {
  const scene = event.target.value;
  if (!project?.plain || scene === project.base) return;
  if ((project.sublevels || []).some(sub => sub.base === scene)) { flash('One of the level\'s own levels is built on that stage already.', true); event.target.value = project.base; return; }
  if (!confirm(`Build this plain level on ${sceneLabel(scene)}? What you built and placed stays; its enemies and objects are the ones that work.`)) { event.target.value = project.base; return; }
  const saved = { ...fullProject(), base: scene, edits: {} };
  if (!await openLevel(scene, saved)) return;
  for (const object of level.objects) if (object.transform && object.type !== 'Mario') project.edits[object.id] = { removed: true };
  dirty = true;
  syncScene(); renderOutline(); renderInspector(); syncButtons(); scheduleBudget();
});
// The mods the level needs (project.requires): each with the oldest version that will do.
let installedMods = null; // the launcher's Mods page's mods, asked once
function renderRequires() {
  const list = project?.requires || [];
  $('world-requires').replaceChildren(...list.map((mod, i) => {
    const row = document.createElement('div'); row.className = 'world-require';
    const name = document.createElement('span'); name.textContent = mod.name; name.title = mod.id;
    const version = document.createElement('input'); version.value = mod.version || ''; version.placeholder = 'Any'; version.title = 'The oldest version that will do';
    version.addEventListener('change', () => {
      const value = version.value.trim();
      if (value && !/^\d+(\.\d+){0,3}$/.test(value)) { flash('A version is numbers with dots, such as 1.8.1.', true); version.value = mod.version || ''; return; }
      change('Mod version', () => { project.requires[i].version = value; });
    });
    const remove = document.createElement('button'); remove.className = 'subtle danger'; remove.textContent = '×'; remove.title = `Not needed any more`;
    remove.addEventListener('click', () => change('Mod not needed', () => { project.requires.splice(i, 1); if (!project.requires.length) delete project.requires; }));
    row.append(name, version, remove);
    return row;
  }));
  const add = $('world-requires-add'), have = new Set(list.map(mod => mod.id));
  const choices = (installedMods || []).filter(mod => !have.has(mod.id));
  add.replaceChildren(new Option(installedMods ? (choices.length ? 'A mod it needs…' : 'No other mods downloaded') : 'Loading mods…', ''),
    ...choices.map(mod => new Option(`${mod.name}${mod.version ? ` ${mod.version}` : ''}`, mod.id)));
  if (!installedMods) {
    installedMods = [];
    window.sms.nativeMods?.().then(state => {
      installedMods = (state.mods || []).filter(mod => mod.installed).map(mod => ({ id: mod.id, name: mod.installed.name || mod.name, version: mod.installed.version || '' }));
      renderRequires();
    }).catch(() => {});
  }
}
$('world-requires-add').addEventListener('change', event => {
  const mod = (installedMods || []).find(item => item.id === event.target.value);
  event.target.value = '';
  if (!mod) return;
  change('Mod needed', () => { project.requires = [...(project.requires || []), { id: mod.id, name: mod.name, version: mod.version }]; });
});
$('world-author').addEventListener('change', event => {
  const author = event.target.value.replace(/[\r\n]+/g, ' ').trim().slice(0, 40);
  change('Author', () => { if (author) project.author = author; else delete project.author; });
});
$('world-description').addEventListener('change', event => {
  const description = event.target.value.replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  change('Description', () => { if (description) project.description = description; else delete project.description; });
});
$('world-picture-take').addEventListener('click', () => {
  if (!view) return;
  const picture = view.snapshot();
  change('Take level picture', () => { project.picture = picture; });
  flash('Took the level\'s picture from this view.');
});
$('world-picture-remove').addEventListener('click', () => change('Remove level picture', () => { delete project.picture; }));
$('world-episode-remove').addEventListener('click', removeEpisode);

// A picture as pixels, for the 3D view.
function retextureImage(id) {
  if (!retextureImages.has(id)) {
    const bytes = Uint8Array.from(atob(texturePngs.get(id) || ''), c => c.charCodeAt(0));
    retextureImages.set(id, createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).then(bitmap => {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      return { width: bitmap.width, height: bitmap.height, data: new Uint8Array(context.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer) };
    }));
  }
  return retextureImages.get(id);
}
// The level's retextures into the 3D view.
async function syncRetextures() {
  const entries = await Promise.all(Object.entries(project.retextures || {}).map(async ([key, t]) => [key, await retextureImage(t.id).catch(() => null)]));
  view?.setRetextures(new Map(entries.filter(([, image]) => image)));
}

// The level's models to the launcher (which draws them) and into the catalog, under Your models.
async function syncModels() {
  await window.sms.worldModels(project.base, fullProject().models);
  // each model's pieces (what of it doesn't touch the rest), to place one on its own
  for (const model of project.models || []) if (!modelPieceList.has(model.id)) {
    try { modelPieceList.set(model.id, await window.sms.worldModelPieces(model.id)); } catch (_) { modelPieceList.set(model.id, []); }
  }
  if (!catalogBase) return;
  catalog = withUserModels(catalogBase);
  renderFilters();
  renderCatalog();
}

// The level's textures to the launcher (which draws them) and into the pickers.
async function syncTextures() {
  const entries = await window.sms.worldTextures(project.base, fullProject().textures);
  userPalette = entries.map(entry => ({ ...entry, src: `data:image/png;base64,${texturePngs.get(entry.id)}` }));
  paletteVersion++;
  texturePaintVersion++;
  renderTextureSwatches();
  renderBuildPanel();
  renderUserTexture();
}

const sceneLabel = scene => levels?.scenes?.[scene]?.label || scene;

// A fresh 3D view on fresh canvases (a canvas whose context was let go can't
// make another). Nothing of the editor stays on the GPU while another page shows.
function ensureView() {
  if (view) return true;
  for (const id of ['world-canvas', 'world-preview-canvas']) {
    const canvas = $(id).cloneNode(false);
    $(id).replaceWith(canvas);
  }
  try { view = createView($('world-canvas')); return true; }
  catch (_) { setStatus('The 3D view couldn\'t start. Restart the launcher to reset its graphics.', false, true); return false; }
}

// The loaded stage in the view, from where the camera last was (or Mario's start).
async function showLevel(camera = null) {
  if (!ensureView()) return;
  const shown = view;
  await shown.setLevel(level);
  if (view !== shown) return;  // the page was left while the stage loaded
  syncScene();
  if (camera) view.setCamera(camera);
  else view.frame(marioStart());
  if (placing) view.setGhost(placing);
  if (previewed) view.preview(previewed);
  syncButtons();
}
let savedCamera = null, previewed = null;

// Where Mario starts: the disc's start point, or where the level moved it.
function marioStart() {
  const mario = level && project && objects().find(object => object.type === 'Mario');
  return mario ? { position: mario.transform.position, rotation: mario.transform.rotation } : level?.start;
}

function setStatus(text, loading = false, stuck = false) {
  $('world-status-text').textContent = text;
  $('world-status').classList.toggle('loading', loading);
  $('world-retry').hidden = !stuck;
  $('world-status').hidden = !text;
}
$('world-retry').addEventListener('click', () => { setStatus(''); boot(); });

// --- Project state -----------------------------------------------------------------

// Every object the stage shows: its own, with the player's edits, and the ones they added.
function objects() {
  const out = [];
  for (const object of level.objects) {
    const edit = project.edits[object.id];
    if (edit?.removed) continue;
    out.push({ ...object, transform: edit?.transform || object.transform, edited: Boolean(edit) });
  }
  for (const added of project.added) out.push({ ...added, id: added.uid, added: true });
  for (const piece of project.pieces) out.push(pieceObject(piece));
  for (const k of ['a', 'b']) if (project.flyIn?.[k]) out.push(flyInObject(k));
  return out;
}

// Pieces may be in some episodes only (piece.episodes: their numbers; none: every episode), and anything
// may be hidden in the editor only (project.editorHidden: ids; the game still has it).
const inEpisode = (piece, i = currentEpisode()) => !Array.isArray(piece.episodes) || piece.episodes.includes(i);
const hiddenIds = () => new Set(project.editorHidden || []);
function shownInEditor(object) {
  if (hiddenIds().has(object.id)) return false;
  return !object.piece || inEpisode(object.piece);
}

// Built and copied pieces show up like objects: selectable, movable, turnable.
const paletteById = id => levels.palette.find(entry => entry.id === id) || userPalette.find(entry => entry.id === id) || null;
const paletteIn = group => [...levels.palette, ...userPalette].filter(entry => entry.group === group);
const fitOf = id => paletteById(id)?.fit || 0;
function pieceObject(piece) {
  const kind = BUILD.KIND[piece.kind];
  return {
    id: piece.uid, piece, added: true, category: piece.kind === 'model' ? 'yours' : 'pieces',
    key: piece.kind === 'prefab' ? piece.ref : piece.kind === 'model' ? `usermodel:${piece.ref}` : `build:${piece.kind}`,
    label: piece.label || (piece.kind === 'model' ? project.models?.find(m => m.id === piece.ref)?.label : null) || kind?.label || 'Stage piece',
    type: piece.kind === 'prefab' ? 'Copied stage piece' : piece.kind === 'model' ? 'Your 3D model' : `${kind?.label || 'Built'} piece`,
    name: '', model: piece.kind === 'prefab' ? piece.ref : piece.kind === 'model' ? `usermodel|${piece.ref}${Number.isInteger(piece.group) ? `|g${piece.group}` : ''}` : null,
    transform: { position: piece.position, rotation: [0, piece.yaw || 0, 0], scale: Array(3).fill(piece.kind === 'model' ? piece.scale || 1 : 1) },
  };
}

// The episode's fly-in (a custom level's opening camera): Point A, where it starts, and Point B, where
// it ends, each placed in the stage; the camera looks the way it goes.
const FLY_IN = {
  a: { label: 'Point A', note: 'Where the episode\'s opening fly-in starts. The camera moves from here to Point B, looking the way it goes.' },
  b: { label: 'Point B', note: 'Where the episode\'s opening fly-in ends, before the game\'s camera takes over behind Mario.' },
};
function flyInObject(k) {
  return { id: `flyin-${k}`, flyIn: k, added: true, key: `flyin:${k}`, label: FLY_IN[k].label, type: 'Fly-in point', variant: '', category: 'markers', name: '', model: null, note: FLY_IN[k].note,
    transform: { position: [...project.flyIn[k]], rotation: [0, 0, 0], scale: [1, 1, 1] } };
}
function withFlyInPoints(list) {
  const items = ['a', 'b'].map(k => ({ key: `flyin:${k}`, flyIn: k, type: 'Fly-in point', variant: '', label: FLY_IN[k].label, category: 'markers', worlds: [], scenes: [], count: 1, model: null, source: null, scale: [1, 1, 1],
    note: `${FLY_IN[k].note} One of each in an episode: placing it again moves it.`, search: `${FLY_IN[k].label} fly-in camera opening start point`.toLowerCase() }));
  return { ...list, items: [...items, ...list.items] };
}

function objectById(id) { return objects().find(object => object.id === id) || null; }

// Changes go through here so undo, the outline and the 3D view stay in step.
function change(label, apply) {
  undoStack.push(JSON.stringify(project));
  if (undoStack.length > HISTORY) undoStack.shift();
  redoStack = [];
  apply();
  dirty = true;
  syncScene();
  renderOutline();
  renderInspector();
  syncButtons();
  scheduleBudget();
}

// --- Budget -----------------------------------------------------------------------------

// How much of the game's corner limits the level uses, worked out by the launcher building the level
// as it would export it, a moment after the last change.
let budgetTimer = null, budgetRun = 0;
function scheduleBudget() {
  clearTimeout(budgetTimer);
  budgetTimer = setTimeout(refreshBudget, 1200);
}
async function refreshBudget() {
  if (!project) return;
  const run = ++budgetRun;
  let budget;
  try { budget = await window.sms.worldBudget(fullProject(), currentEpisode()); } catch (error) { budget = { error: error.message || String(error) }; }
  if (run === budgetRun) renderBudget(budget);
}
function renderBudget(budget) {
  const rows = $('world-budget-rows');
  rows.replaceChildren();
  const row = (label, used, detail, limit = budget.limit || 65536) => {
    const share = used / limit, item = document.createElement('div');
    item.className = `world-budget-row${share > 1 ? ' over' : share > 0.85 ? ' warn' : ''}`;
    const head = document.createElement('div'), name = document.createElement('span'), value = document.createElement('span');
    name.textContent = label;
    value.textContent = `${used.toLocaleString()} of ${limit.toLocaleString()} (${Math.round(share * 100)}%)`;
    head.append(name, value);
    const bar = document.createElement('div'), fill = document.createElement('i');
    bar.className = 'world-budget-bar';
    fill.style.width = `${Math.min(100, share * 100)}%`;
    bar.append(fill);
    item.append(head, bar);
    if (detail) item.title = detail;
    rows.append(item);
  };
  const corners = m => Math.max(m.positions, m.normals, m.colors, m.uvs);
  const detail = m => `Positions ${m.positions.toLocaleString()} · normals ${m.normals.toLocaleString()} · colours ${m.colors.toLocaleString()} · texture coordinates ${m.uvs.toLocaleString()}`;
  if (budget.model) row('Stage model corners', corners(budget.model), detail(budget.model));
  if (budget.ground !== undefined) row('Stage model ground corners', budget.ground || 0, '', budget.groundLimit || 32767);
  for (const own of budget.separate || []) {
    row(`${own.label} (own file, drawn)`, corners(own), detail(own));
    if (own.ground) row(`${own.label} (own file, ground)`, own.ground, '', budget.groundLimit || 32767);
  }
  const notes = [];
  if (budget.slots !== undefined) notes.push(`${(budget.separate || []).length} of ${budget.slots} own model files used on this stage.`);
  if (budget.waiting?.length) notes.push(`No own file left for ${budget.waiting.join(', ')}: in the stage model instead.`);
  if (budget.error) notes.push(budget.error);
  $('world-budget-note').textContent = notes.join(' ');
  $('world-budget-note').hidden = !notes.length;
}

function restore(from, to) {
  if (!from.length || view?.gesturing()) return;
  const file = project.file;
  to.push(JSON.stringify(project));
  const before = JSON.stringify(project.textures || []), beforeModels = JSON.stringify(project.models || []);
  project = JSON.parse(from.pop());
  project.file = file;  // undo changes the level, not where it's saved
  if (JSON.stringify(project.models || []) !== beforeModels) syncModels();
  syncRetextures();
  if (JSON.stringify(project.textures || []) !== before) {
    for (const entry of userPalette) view?.forgetModel(`palette|${entry.id}`);
    syncTextures().then(() => syncScene());
  }
  texturePaintVersion++;
  $('world-name').value = project.name;
  dirty = true;
  if (selected && !objectById(selected)) selected = null;
  syncScene();
  view?.repaintAll(project.paint);
  renderOutline();
  renderInspector();
  syncButtons();
  scheduleBudget();
}

function setTransform(id, transform) {
  const object = objectById(id);
  if (!object) return;
  if (object.flyIn) { project.flyIn = { ...project.flyIn, [object.flyIn]: [...transform.position] }; return; }
  if (object.piece) {
    const piece = project.pieces.find(p => p.uid === id);
    piece.position = [...transform.position];
    piece.yaw = transform.rotation[1];
    // A model of the player's grows the same every way: the axis that changed sets it.
    if (piece.kind === 'model') {
      const old = piece.scale || 1, changed = transform.scale.find(v => Math.abs(v - old) > 1e-6) ?? old;
      piece.scale = Math.max(0.05, Math.min(50, Number(changed) || 1));
    }
  } else if (object.added) project.added.find(a => a.uid === id).transform = transform;
  else project.edits[id] = { transform };
}

// Mods' models for what a level marks for them ("Gingerbread 1", an invisible coin the Christmas Additions mod
// puts its gingerbread man on): from each installed mod's editor/markers.ini, read again each time the editor opens.
let modMarkers = [];
const markerPattern = name => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/#/g, '\\d+')}$`);
async function loadModMarkers() {
  try { modMarkers = (await window.sms.worldModMarkers?.() || []).map(marker => ({ ...marker, test: markerPattern(marker.name) })); } catch (_) { modMarkers = []; }
}
function withModMarker(object) {
  const marker = object.name && !object.piece ? modMarkers.find(m => m.test.test(object.name)) : null;
  return marker ? { ...object, model: marker.ref } : object;
}

function syncScene() {
  if (!view || !level) return;
  view.syncObjects(objects().filter(shownInEditor).map(withModMarker), selected, group);
  const hidden = hiddenIds();
  view.setStage({ ...project, pieces: project.pieces.filter(piece => inEpisode(piece) && !hidden.has(piece.uid)) }, texturePaintVersion);
}

let uidCounter = 0;
// A stage with its ground and scenery but none of its objects (only Mario's start): its own enemies and
// objects still work when placed, as the stage's managers and files stay (the export's emptyAll).
const GROUND = '__ground__:';
const pickerValue = () => project.plain ? PLAIN : project.emptyAll && !project.blank && !parentLevel ? GROUND + project.base : project.base;
async function openGroundOnly(scene) {
  if (!await openLevel(scene)) return;
  project.name = `My ${sceneLabel(scene)} (ground only)`;
  project.emptyAll = true;
  for (const object of level.objects) if (object.transform && object.type !== 'Mario') project.edits[object.id] = { removed: true };
  $('world-name').value = project.name;
  $('world-level').value = pickerValue();
  dirty = false;
  syncScene(); renderOutline(); renderInspector(); syncButtons(); scheduleBudget();
}

const uid = () => `new-${Date.now().toString(36)}-${(uidCounter++).toString(36)}`;

// --- Toolbar ----------------------------------------------------------------------

function renderLevelPicker() {
  const select = $('world-level');
  select.replaceChildren();
  const fresh = document.createElement('optgroup');
  fresh.label = 'Start fresh';
  fresh.append(new Option('Plain level (only Mario\'s start)', PLAIN));
  select.append(fresh);
  for (const world of levels.worlds) {
    const group = document.createElement('optgroup');
    group.label = world.name;
    for (const scene of world.scenes) group.append(new Option(levels.scenes[scene].label, scene), new Option(`${levels.scenes[scene].label} (ground only)`, GROUND + scene));
    select.append(group);
  }
}

$('world-level').addEventListener('change', async event => {
  const scene = event.target.value;
  if (dirty && !confirm('Load this stage? Changes you haven\'t saved will be lost.')) { event.target.value = pickerValue(); return; }
  if (scene === PLAIN) await openPlainLevel();
  else if (scene.startsWith(GROUND)) await openGroundOnly(scene.slice(GROUND.length));
  else await openLevel(scene);
});
$('world-name').addEventListener('change', event => { project.name = event.target.value.trim() || project.name; event.target.value = project.name; dirty = true; syncButtons(); });

$('world-save').addEventListener('click', save);
async function save() {
  if (!project) return;
  try {
    const result = await window.sms.worldSave({ ...wholeProject(), file: parentLevel ? parentLevel.file : project.file });
    if (parentLevel) parentLevel.file = result.file;
    else project.file = result.file;
    dirty = false;
    syncButtons();
    flash(`Saved “${project.name}”.`);
  } catch (error) { flash(error.message || String(error), true); }
}

$('world-open').addEventListener('click', async () => {
  const list = await window.sms.worldProjects();
  const menu = $('world-open-menu');
  menu.replaceChildren();
  if (!list.length) {
    const empty = document.createElement('p');
    empty.className = 'world-menu-empty';
    empty.textContent = 'No saved levels yet. Save one with Save.';
    menu.append(empty);
  }
  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'world-menu-row';
    const button = document.createElement('button');
    button.className = 'world-menu-item';
    button.innerHTML = '<strong></strong><small></small>';
    button.querySelector('strong').textContent = item.name;
    button.querySelector('small').textContent = `${sceneLabel(item.base)} · ${new Date(item.savedAt).toLocaleString()}`;
    button.addEventListener('click', async () => {
      menu.hidePopover();
      if (dirty && !confirm('Open this level? Changes you haven\'t saved will be lost.')) return;
      try {
        const saved = await window.sms.worldOpen(item.file);
        await openLevel(saved.base, saved);
      } catch (error) { flash(error.message || String(error), true); }
    });
    const remove = document.createElement('button');
    remove.className = 'world-menu-delete';
    remove.textContent = '×';
    remove.title = `Delete “${item.name}”`;
    remove.setAttribute('aria-label', `Delete ${item.name}`);
    remove.addEventListener('click', async () => {
      if (!confirm(`Delete “${item.name}”? This can't be undone.`)) return;
      await window.sms.worldDelete(item.file);
      row.remove();
    });
    row.append(button, remove);
    menu.append(row);
  }
  const importButton = document.createElement('button');
  importButton.className = 'world-menu-item world-menu-import';
  importButton.textContent = 'Import a level file…';
  importButton.addEventListener('click', async () => {
    menu.hidePopover();
    try {
      const saved = await window.sms.worldImport();
      if (saved) await openLevel(saved.base, saved);
    } catch (error) { flash(error.message || String(error), true); }
  });
  // a Source engine map (Team Fortress 2, Counter-Strike: Source, Half-Life 2) brought over as a level
  const bspButton = document.createElement('button');
  bspButton.className = 'world-menu-item world-menu-import';
  bspButton.textContent = 'Import a Source map (.bsp)…';
  bspButton.addEventListener('click', async () => {
    menu.hidePopover();
    try {
      flash('Bringing the map over…');
      const saved = await window.sms.worldImport('bsp');
      if (saved) await openLevel(saved.base, saved);
    } catch (error) { flash(error.message || String(error), true); }
  });
  menu.append(importButton, bspButton);
  menu.showPopover();
});

for (const button of document.querySelectorAll('[data-world-export]'))
  button.addEventListener('click', async () => {
    $('world-export-menu').hidePopover();
    if (!project) return;
    try {
      // a custom level's picture (Map Teleport's Custom levels page): the one taken, else from Mario's start
      const full = wholeProject();
      if (['level', 'project'].includes(button.dataset.worldExport) && !full.picture && view && !parentLevel) full.picture = view.snapshot(marioStart());
      const result = await window.sms.worldExport(full, button.dataset.worldExport);
      if (result) flash(result.message);
    } catch (error) { flash(error.message || String(error), true); }
  });

// Play in game: the launcher exports the level and starts the game in it;
// this waits until the game is closed again.
$('world-play').addEventListener('click', async () => {
  if (!project || $('world-play').disabled) return;
  if (tool === 'walk') setTool('select');
  $('world-play').disabled = true;
  flash(`Starting the game in “${project.name}”… It goes through the title and file select by itself, about half a minute.`);
  try { await window.sms.worldPlay(wholeProject()); }
  catch (error) { flash(error.message || String(error), true); }
  finally { $('world-play').disabled = false; }
});

$('world-undo').addEventListener('click', () => restore(undoStack, redoStack));
$('world-redo').addEventListener('click', () => restore(redoStack, undoStack));

function syncButtons() {
  renderParts();
  renderRequires();
  renderEpisodes();
  renderLevelDetails();
  renderPartsSection();
  $('world-undo').disabled = !undoStack.length;
  $('world-redo').disabled = !redoStack.length;
  $('world-save').textContent = dirty ? 'Save*' : 'Save';
  for (const button of document.querySelectorAll('[data-world-tool]')) {
    const on = button.dataset.worldTool === tool;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  $('world-paint-panel').hidden = tool !== 'paint';
  $('world-build-panel').hidden = tool !== 'build';
  $('world-own-panel').hidden = !(tool === 'build' || (tool === 'paint' && paintMode === 'texture'));
  if (!$('world-own-panel').hidden) renderUserTexture();
  $('world-paint-texture').hidden = paintMode !== 'texture';
  $('world-paint-ground').hidden = paintMode !== 'ground';
  for (const button of document.querySelectorAll('[data-world-paint-mode]')) button.classList.toggle('active', button.dataset.worldPaintMode === paintMode);
  $('world-walk-hint').hidden = tool !== 'walk';
  page.querySelector('.world-help').hidden = tool === 'walk';
  syncHelp();
  $('world-place-hint').hidden = tool !== 'place';
  $('world-copy-hint').hidden = tool !== 'copy';
  if (placing) $('world-place-name').textContent = placing.label;
  $('world-empty-stage').textContent = project?.blank ? 'Bring back the stage\'s ground' : 'Start from an empty stage';
  view?.setOverlay((tool === 'paint' && paintMode === 'ground') || $('world-show-ground').checked);
  view?.setBuildGhost(tool === 'build' ? buildPieceSpec() : null);
}

let flashTimer = null;
function flash(text, error = false) {
  const note = $('world-flash');
  note.textContent = text;
  note.classList.toggle('error', error);
  note.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { note.hidden = true; }, 4500);
}

// --- Tools ------------------------------------------------------------------------

for (const button of document.querySelectorAll('[data-world-tool]'))
  button.addEventListener('click', () => setTool(button.dataset.worldTool));

function setTool(name) {
  if (name === tool && name !== 'select') name = 'select';
  if (tool === 'walk' && name !== 'walk') stopWalk();
  if (name !== 'place') { placing = null; view?.setGhost(null); markCatalog(); }
  if (name !== 'copy') view?.endCopy();
  tool = name;
  if (tool === 'paint' && brush.id === null) brush.id = surfaces[0]?.id ?? null;
  if (tool === 'walk') startWalk();
  renderSurfaceSwatches();
  syncButtons();
}

function startWalk() {
  if (!view) return;
  const from = selected ? objectById(selected)?.transform?.position : null;
  view.walk(from || null);
}
function stopWalk() { view?.stopWalk(); }

$('world-show-ground').addEventListener('change', syncButtons);
$('world-sun').addEventListener('change', event => { if (project) change('Sun', () => { project.sun = event.target.value; }); });
// No FLUDD: the level (one with no episodes), the episode shown, or a part (all of it)
const noFluddNow = () => parentLevel || !project.episodes?.length ? Boolean(project.noFludd) : Boolean(project.episodes[currentEpisode()]?.noFludd);
$('world-no-fludd').addEventListener('change', event => {
  if (!project) return;
  const on = event.target.checked;
  change(on ? 'No FLUDD' : 'FLUDD back', () => {
    if (parentLevel || !project.episodes?.length) { if (on) project.noFludd = true; else delete project.noFludd; return; }
    const e = project.episodes[currentEpisode()];
    if (on) e.noFludd = true; else delete e.noFludd;
  });
});
$('world-brush-size').addEventListener('input', event => { brush.radius = Number(event.target.value); $('world-brush-size-value').textContent = `${Math.round(brush.radius / 100)} m`; view?.setBrushRadius(brush.radius); });

function renderSurfaceSwatches() {
  const box = $('world-surfaces');
  box.replaceChildren();
  // (not a ground that is the walls' too, an enemy wall: painted on a floor, Mario would fall through it)
  for (const surface of surfaces.filter(s => !s.walls)) {
    const button = document.createElement('button');
    button.className = 'world-surface';
    button.classList.toggle('active', brush.id === surface.id);
    button.setAttribute('aria-pressed', String(brush.id === surface.id));
    button.innerHTML = '<i></i><span><strong></strong><small></small></span>';
    button.querySelector('i').style.background = surface.color;
    button.querySelector('strong').textContent = surface.label;
    button.querySelector('small').textContent = surface.detail;
    button.addEventListener('click', () => { brush.id = surface.id; renderSurfaceSwatches(); });
    box.append(button);
  }
}

for (const button of document.querySelectorAll('[data-world-paint-mode]'))
  button.addEventListener('click', () => { paintMode = button.dataset.worldPaintMode; syncButtons(); });

// Textures from the game's stages, as small images from their own pixels.
const swatchCache = new Map();
function swatchUrl(id) {
  if (!swatchCache.has(id)) {
    const entry = paletteById(id);
    if (!entry) return '';
    if (entry.src) return entry.src;  // the player's own: its picture
    const canvas = document.createElement('canvas');
    canvas.width = entry.thumb.width; canvas.height = entry.thumb.height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(entry.thumb.rgba), entry.thumb.width, entry.thumb.height), 0, 0);
    swatchCache.set(id, canvas.toDataURL());
  }
  return swatchCache.get(id);
}

function renderTextureSwatches() {
  const box = $('world-textures');
  box.replaceChildren();
  const swatch = (id, label, image) => {
    const button = document.createElement('button');
    button.className = 'world-texture';
    button.classList.toggle('active', textureBrush === id);
    button.setAttribute('aria-pressed', String(textureBrush === id));
    button.title = label;
    const img = document.createElement('img');
    img.alt = '';
    if (image) img.src = image;
    button.append(img, label);
    button.addEventListener('click', () => { textureBrush = id; renderTextureSwatches(); renderUserTexture(); });
    return button;
  };
  for (const group of levels.paletteGroups) {
    const entries = paletteIn(group.id);
    if (!entries.length) continue;
    const heading = document.createElement('h3');
    heading.textContent = group.label;
    box.append(heading);
    if (group.id === 'ground') box.append(swatch(null, 'As it was', ''));
    for (const entry of entries) box.append(swatch(entry.id, entry.label, swatchUrl(entry.id)));
  }
}

// Texture pickers: a list of the palette by group, with the chosen one's image.
function fillTexturePicker(select, image, value) {
  if (select.dataset.version !== String(paletteVersion)) {
    select.replaceChildren();
    select.dataset.version = String(paletteVersion);
    for (const group of levels.paletteGroups) {
      const optgroup = document.createElement('optgroup');
      optgroup.label = group.label;
      for (const entry of paletteIn(group.id)) optgroup.append(new Option(entry.user ? `${entry.label} (yours)` : entry.label, entry.id));
      if (optgroup.children.length) select.append(optgroup);
    }
  }
  select.value = value;
  image.src = swatchUrl(value) || '';
}

function renderBuildPanel() {
  const box = $('world-pieces');
  box.replaceChildren();
  for (const kind of BUILD.KINDS) {
    const button = document.createElement('button');
    button.className = 'world-piece';
    button.classList.toggle('active', kind.id === buildKind);
    button.setAttribute('aria-pressed', String(kind.id === buildKind));
    button.textContent = kind.label;
    button.title = kind.detail;
    button.addEventListener('click', () => {
      buildKind = kind.id;
      // Houses and roofs look like what they are from the start.
      if (kind.id === 'house') buildTextures = { top: paletteById('gelato-shingles') ? 'gelato-shingles' : buildTextures.top, side: paletteById('sirena-stucco') ? 'sirena-stucco' : buildTextures.side };
      else if (kind.id === 'roof') buildTextures = { ...buildTextures, top: paletteById('sirena-roof') ? 'sirena-roof' : buildTextures.top };
      renderBuildPanel();
      if (tool !== 'build') setTool('build');
      else syncButtons();
    });
    box.append(button);
  }
  fillTexturePicker($('world-build-top'), $('world-build-top-swatch'), buildTextures.top);
  fillTexturePicker($('world-build-side'), $('world-build-side-swatch'), buildTextures.side);
}
for (const face of ['top', 'side'])
  $(`world-build-${face}`).addEventListener('change', event => { buildTextures[face] = event.target.value; renderBuildPanel(); renderUserTexture(); syncButtons(); });

// --- The level's own textures ------------------------------------------------------

// The texture whose settings show: the paint brush's, else the build top's or
// sides', if one of them is the player's.
const ownShown = () => [tool === 'paint' ? textureBrush : null, buildTextures.top, buildTextures.side].map(id => project?.textures?.find(t => t.id === id)).find(Boolean) || null;

function renderUserTexture() {
  const texture = ownShown();
  $('world-texture-own').hidden = !texture;
  if (!texture) return;
  const entry = paletteById(texture.id);
  $('world-texture-own-image').src = entry?.src || '';
  $('world-texture-own-size').textContent = `${texture.width} × ${texture.height} pixels`;
  $('world-texture-name').value = texture.label;
  const group = $('world-texture-group');
  if (!group.options.length) for (const g of levels.paletteGroups) group.append(new Option(g.label, g.id));
  group.value = texture.group;
  const ground = $('world-texture-ground');
  if (!ground.options.length) for (const s of surfaces.filter(x => !x.walls)) ground.append(new Option(s.label, s.id));
  ground.value = texture.ground;
  $('world-texture-tile').value = texture.tile;
  $('world-texture-tile-value').textContent = `${(texture.tile / 100).toFixed(texture.tile % 100 ? 1 : 0)} m`;
  $('world-texture-cutout').checked = texture.cutout;
}

// A setting of the shown texture changed: through the undo history, then drawn again.
function setUserTexture(label, apply) {
  const texture = ownShown();
  if (!texture) return;
  const id = texture.id, drawn = JSON.stringify([texture.cutout, texture.group]);
  change(label, () => apply(project.textures.find(t => t.id === id)));
  const now = project.textures.find(t => t.id === id);
  if (JSON.stringify([now.cutout, now.group]) !== drawn) view?.forgetModel(`palette|${id}`);
  syncTextures().then(() => syncScene());
}
$('world-texture-name').addEventListener('change', event => {
  const label = event.target.value.trim().slice(0, 40);
  if (label) setUserTexture('Rename a texture', t => { t.label = label; });
});
$('world-texture-group').addEventListener('change', event => setUserTexture('Move a texture', t => { t.group = event.target.value; }));
$('world-texture-ground').addEventListener('change', event => setUserTexture('Change a texture\'s footsteps', t => { t.ground = event.target.value; }));
$('world-texture-tile').addEventListener('input', event => { $('world-texture-tile-value').textContent = `${(Number(event.target.value) / 100).toFixed(1)} m`; });
$('world-texture-tile').addEventListener('change', event => setUserTexture('Resize a texture', t => { t.tile = Number(event.target.value); }));
$('world-texture-cutout').addEventListener('change', event => setUserTexture('Make a texture see-through', t => { t.cutout = event.target.checked; }));

$('world-texture-add').addEventListener('click', async () => {
  if (!project) return;
  if ((project.textures || []).length >= 32) { flash('A level can have 32 textures of its own. Remove one to add another.', true); return; }
  let picked;
  try { picked = await window.sms.worldTextureImport(); } catch (error) { flash(error.message || String(error), true); return; }
  if (!picked) return;
  if (project.textures.some(t => t.id === picked.id)) { flash('That picture is already one of this level\'s textures.'); useOwn(picked.id); return; }
  texturePngs.set(picked.id, picked.png);
  change('Add a texture', () => {
    project.textures.push({ id: picked.id, label: picked.label, group: 'ground', ground: 'stone', tile: 800, cutout: picked.cutout, width: picked.width, height: picked.height });
  });
  await syncTextures();
  useOwn(picked.id);
  if (picked.resized) flash(`Added “${picked.label}”, made ${picked.width} × ${picked.height} pixels (from ${picked.original.width} × ${picked.original.height}): the game needs sides of 8, 16, 32 … 512.`);
  else flash(`Added “${picked.label}”.`);
});
// The new or picked texture in hand: the paint brush, or the build top.
function useOwn(id) {
  if (tool === 'build') { buildTextures.top = id; renderBuildPanel(); }
  else { textureBrush = id; renderTextureSwatches(); }
  renderUserTexture();
  syncButtons();
}

$('world-texture-remove').addEventListener('click', () => {
  const texture = ownShown();
  if (!texture) return;
  const id = texture.id;
  const used = Object.values(project.texturePaint).filter(v => v === id).length + project.pieces.filter(p => p.textures?.top === id || p.textures?.side === id).length;
  if (used && !confirm(`Remove “${texture.label}”? Where it's used, the stage goes back to its own look and built pieces take the first textures in the list. You can undo this.`)) return;
  change('Remove a texture', () => {
    project.textures = project.textures.filter(t => t.id !== id);
    for (const [key, value] of Object.entries(project.texturePaint)) if (value === id) delete project.texturePaint[key];
    const ground = levels.palette.find(e => e.group === 'ground')?.id, wall = levels.palette.find(e => e.group === 'wall')?.id || ground;
    for (const piece of project.pieces) {
      if (piece.textures?.top === id) piece.textures.top = ground;
      if (piece.textures?.side === id) piece.textures.side = wall;
    }
    texturePaintVersion++;
  });
  if (textureBrush === id) textureBrush = levels.palette[0]?.id || null;
  if (buildTextures.top === id) buildTextures.top = levels.palette.find(e => e.group === 'ground')?.id;
  if (buildTextures.side === id) buildTextures.side = levels.palette.find(e => e.group === 'wall')?.id;
  syncTextures().then(() => syncScene());
});

// --- Baked shadows: shadows cast along the sun onto your models' floors, as a model of their own (world-shadows.js) ---


// A small dialog over the editor (classes in style.css: the page allows no inline styles)
function worldDialog(title, about) {
  const back = document.createElement('div'); back.className = 'world-dialog-back';
  const box = document.createElement('div'); box.className = 'world-dialog';
  const head = document.createElement('h3'); head.textContent = title; box.appendChild(head);
  if (about) { const p = document.createElement('p'); p.className = 'world-dialog-about'; p.textContent = about; box.appendChild(p); }
  back.appendChild(box); document.body.appendChild(back);
  return { back, box, close: () => back.remove() };
}
function dialogField(box, label, control) {
  const row = document.createElement('label'); row.className = 'world-dialog-field';
  const span = document.createElement('span'); span.textContent = label; row.append(span, control); box.appendChild(row);
  return control;
}
function dialogButtons(box, buttons) {
  const row = document.createElement('div'); row.className = 'world-dialog-buttons';
  for (const [text, primary, action] of buttons) { const b = document.createElement('button'); b.textContent = text; if (primary) b.className = 'primary'; b.addEventListener('click', action); row.appendChild(b); }
  box.appendChild(row);
}
function askShadows() {
  return new Promise(resolve => {
    const d = worldDialog('Bake shadows', 'Everything on your models casts a shadow along the sun onto the floor under it: patches of the floor\'s own picture, darker inside, laid just over it as a model of their own. Baking again replaces them; Undo takes them off.');
    const number = (value, min, max, step) => { const i = document.createElement('input'); i.type = 'number'; Object.assign(i, { value, min, max, step }); return i; };
    const az = dialogField(d.box, 'Sun from (compass, degrees)', number(135, 0, 360, 5));
    const el = dialogField(d.box, 'Sun height over the horizon (degrees)', number(50, 5, 90, 5));
    const st = dialogField(d.box, 'Shadow strength (percent)', number(50, 5, 90, 5));
    const soft = document.createElement('select'); soft.innerHTML = '<option value="1">Soft</option><option value="0">Hard</option>';
    dialogField(d.box, 'Edge', soft);
    const done = value => { d.close(); resolve(value); };
    dialogButtons(d.box, [['Cancel', false, () => done(null)], ['Bake', true, () => done({ az: Number(az.value) || 0, el: Math.max(5, Math.min(90, Number(el.value) || 50)),
      strength: Math.max(0.05, Math.min(0.9, (Number(st.value) || 45) / 100)), soft: soft.value === '1' })]]);
  });
}

$('world-bake-shadows').addEventListener('click', async () => {
  if (!project) return;
  const own = fullProject();
  const others = (project.models || []).filter(m => m.label !== 'Baked shadows');
  if (!project.pieces.some(p => p.kind === 'model' && others.some(m => m.id === p.ref))) { flash('Place one of your own models first: shadows are cast by and onto your models.', true); return; }
  if (others.length >= 16) { flash('Shadows are a model of their own, and the level already has 16. Remove one to bake shadows.', true); return; }
  const opts = await askShadows();
  if (!opts) return;
  flash('Baking shadows…');
  let result;
  try { result = await window.sms.worldBakeShadows({ models: own.models.filter(m => m.label !== 'Baked shadows'), pieces: project.pieces }, opts); }
  catch (error) { flash(error.message || String(error), true); return; }
  if (!result?.model) { flash('No shadows could be placed: nothing stands on the floors of your models.', true); return; }
  const model = result.model;
  modelData.set(model.id, model);
  const after = [...others, { id: model.id, label: model.label, triangles: model.triangles, size: model.size }];
  await window.sms.worldModels(project.base, after.filter(m => modelData.has(m.id)).map(m => ({ ...modelData.get(m.id), label: m.label, separate: Boolean(m.separate) })));
  change('Bake shadows', () => {
    const old = new Set(project.models.filter(m => m.label === 'Baked shadows').map(m => m.id));
    project.models = after;
    project.pieces = project.pieces.filter(p => !(p.kind === 'model' && old.has(p.ref)));
    project.pieces.push({ uid: uid(), kind: 'model', ref: model.id, label: 'Baked shadows', position: [0, 0, 0], yaw: 0, scale: 1, solid: false, ground: 'stone' });
  });
  await syncModels();
  syncScene();
  flash(`Baked ${result.shadows.toLocaleString()} shadows (${model.triangles.toLocaleString()} triangles) as their own model, Baked shadows. Bake again to change the sun; Undo takes them off.`);
});

// --- The library: models and textures of every level file installed, imported or saved ---------------------

// A list to pick one from (null: none picked)
// A picture of a model of the level's own or the library's (its parts as they are, textured, lit by their colours),
// 192 by 144, as a data URL; byPart: only these triangles of each part (a piece of it)
let thumbRenderer = null;
const thumbCache = new Map();
async function modelThumb(model, byPart = null, key = model.id) {
  if (thumbCache.has(key)) return thumbCache.get(key);
  if (!thumbRenderer) {
    thumbRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    thumbRenderer.setSize(192, 144, false);
    thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  const bytes = text => Uint8Array.from(atob(text || ''), c => c.charCodeAt(0));
  const scene = new THREE.Scene(), made = [];
  for (const [i, part] of (model.parts || []).entries()) {
    if (!part) continue;
    const position = new Float32Array(bytes(part.position).buffer), uv = new Float32Array(bytes(part.uv).buffer), color = bytes(part.color);
    let index = new Uint32Array(bytes(part.index).buffer);
    if (byPart) { const list = byPart[i] || []; if (!list.length) continue; index = Uint32Array.from(list.flatMap(t => [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]])); }
    if (!index.length) continue;
    const rgb = new Float32Array(position.length);
    for (let v = 0; v < position.length / 3; v++) for (let k = 0; k < 3; k++) rgb[v * 3 + k] = color[v * 4 + k] / 255;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    let map = null;
    try {
      const bitmap = await createImageBitmap(new Blob([bytes(part.png)], { type: 'image/png' }));
      map = new THREE.Texture(bitmap); map.flipY = false; map.colorSpace = THREE.SRGBColorSpace;
      map.wrapS = map.wrapT = THREE.RepeatWrapping; map.needsUpdate = true;
    } catch (_) { map = null; }
    const material = new THREE.MeshBasicMaterial({ map, vertexColors: true, side: THREE.DoubleSide, alphaTest: part.cutout ? 0.5 : 0 });
    scene.add(new THREE.Mesh(geometry, material));
    made.push(geometry, material, map);
  }
  let url = null;
  if (scene.children.length) {
    // framed on where most of it is (a model spread wide, its far bits left out of the picture's frame)
    const xs = [], ys = [], zs = [];
    for (const mesh of scene.children) {
      const pos = mesh.geometry.attributes.position.array, idx = mesh.geometry.index.array, step = Math.max(1, Math.floor(idx.length / 6000));
      for (let k = 0; k < idx.length; k += step) { const v = idx[k]; xs.push(pos[v * 3]); ys.push(pos[v * 3 + 1]); zs.push(pos[v * 3 + 2]); }
    }
    const pct = (a, f) => { a.sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(f * (a.length - 1))))]; };
    const mid = new THREE.Vector3(pct(xs.slice(), 0.5), pct(ys.slice(), 0.5), pct(zs.slice(), 0.5));
    const reach = pct(xs.map((x, k) => Math.hypot(x - mid.x, ys[k] - mid.y, zs[k] - mid.z)), 0.8);
    const sphere = new THREE.Sphere(mid, Math.max(reach, 10));
    const size = new THREE.Vector3(pct(xs, 0.9) - pct(xs, 0.1), pct(ys, 0.9) - pct(ys, 0.1), pct(zs, 0.9) - pct(zs, 0.1));
    const camera = new THREE.PerspectiveCamera(35, 192 / 144, Math.max(1, sphere.radius / 100), sphere.radius * 10 + 10);
    const up = size.y < 0.15 * Math.max(size.x, size.z) ? 1.6 : 0.6;
    camera.position.copy(sphere.center).add(new THREE.Vector3(-1, up, -1).normalize().multiplyScalar(sphere.radius * 2.6 + 1));
    camera.lookAt(sphere.center);
    thumbRenderer.render(scene, camera);
    url = thumbRenderer.domElement.toDataURL('image/png');
  }
  for (const thing of made) thing?.dispose?.();
  thumbCache.set(key, url);
  return url;
}

// A list to pick one from (null: none picked), each with a picture when `thumb` gives one
function pickFromLibrary(title, entries, describe, empty = 'Nothing yet. Install or import a level file with models or textures of its own, and they are kept here.', thumb = null) {
  return new Promise(resolve => {
    const d = worldDialog(title);
    d.box.classList.add('world-dialog-wide');
    const list = document.createElement('div'); list.className = thumb ? 'world-dialog-list world-dialog-tiles' : 'world-dialog-list';
    let open = true;
    const done = value => { open = false; d.close(); resolve(value); };
    if (!entries.length) { const none = document.createElement('p'); none.textContent = empty; list.appendChild(none); }
    const pictures = [];
    for (const entry of entries) {
      const b = document.createElement('button'); b.className = 'subtle';
      if (thumb) { const img = document.createElement('img'); img.className = 'world-thumb'; img.alt = ''; b.appendChild(img); pictures.push([img, entry]); }
      const text = document.createElement('span'); text.textContent = describe(entry); b.appendChild(text);
      b.addEventListener('click', () => done(entry)); list.appendChild(b);
    }
    d.box.appendChild(list);
    dialogButtons(d.box, [['Cancel', false, () => done(null)]]);
    d.back.addEventListener('click', event => { if (event.target === d.back) done(null); });
    // the pictures one after another, while the list is open
    (async () => { for (const [img, entry] of pictures) { if (!open) return; try { const url = await thumb(entry); if (url) img.src = url; } catch (_) {} } })();
  });
}

$('world-model-library').addEventListener('click', async () => {
  if (!project) return;
  if ((project.models || []).length >= 16) { flash('A level can have 16 models of its own. Remove one to add another.', true); return; }
  const list = await window.sms.worldLibraryList();
  const picked = await pickFromLibrary('Add a model from the library', list.models, m => `${m.label} (${Number(m.triangles || 0).toLocaleString()} triangles)`, undefined,
    async m => { const full = modelData.get(m.id) || await window.sms.worldLibraryGet('models', m.id); return full?.parts ? modelThumb(full) : null; });
  if (!picked) return;
  const model = await window.sms.worldLibraryGet('models', picked.id);
  if (!model?.parts) { flash('That model could not be read from the library.', true); return; }
  if (!project.models.some(m => m.id === model.id)) {
    modelData.set(model.id, model);
    change('Add a model', () => { project.models.push({ id: model.id, label: model.label, triangles: model.triangles, size: model.size, ...(model.separate || model.triangles > BIG_MODEL ? { separate: true } : {}) }); });
    await syncModels();
  }
  // the whole model, or one of its pieces (each also in the catalog under Your models)
  const items = catalog.items.filter(i => i.userModel === model.id);
  const whole = items.find(i => !Number.isInteger(i.group)), pieces = items.filter(i => Number.isInteger(i.group));
  const item = pieces.length ? await pickFromLibrary(`Place “${model.label}”`, [whole, ...pieces].filter(Boolean), i => i === whole ? `The whole model (${Number(model.triangles || 0).toLocaleString()} triangles)` : i.label, undefined,
    async i => i === whole ? modelThumb(model) : modelThumb(model, await window.sms.worldModelPieceParts(model.id, i.group), `${model.id}:g${i.group}`)) : whole;
  if (item) { startPlacing(item); flash(`Click the stage to place it. The model and its pieces are in the catalog under Your models.`); }
});

$('world-texture-library').addEventListener('click', async () => {
  if (!project) return;
  if ((project.textures || []).length >= 32) { flash('A level can have 32 textures of its own. Remove one to add another.', true); return; }
  const list = await window.sms.worldLibraryList();
  const picked = await pickFromLibrary('Add a texture from the library', list.textures, t => `${t.label}${t.width ? ` (${t.width} × ${t.height})` : ''}`, undefined,
    async t => { const full = await window.sms.worldLibraryGet('textures', t.id); return full?.png ? `data:image/png;base64,${full.png}` : null; });
  if (!picked) return;
  const texture = await window.sms.worldLibraryGet('textures', picked.id);
  if (!texture?.png) { flash('That texture could not be read from the library.', true); return; }
  if (project.textures.some(t => t.id === texture.id)) { flash('That picture is already one of this level\'s textures.'); useOwn(texture.id); return; }
  texturePngs.set(texture.id, texture.png);
  const { png, ...settings } = texture;
  change('Add a texture', () => { project.textures.push(settings); });
  await syncTextures();
  useOwn(texture.id);
  flash(`Added “${texture.label}”.`);
});

// --- The level's own 3D models -------------------------------------------------------

$('world-model-add').addEventListener('click', async () => {
  if (!project) return;
  if ((project.models || []).length >= 16) { flash('A level can have 16 models of its own. Remove one to add another.', true); return; }
  flash('Reading the model…');
  let model;
  try { model = await window.sms.worldModelImport(); } catch (error) { flash(error.message || String(error), true); return; }
  if (!model) { $('world-flash').hidden = true; return; }
  if (!project.models.some(m => m.id === model.id)) {
    modelData.set(model.id, model);
    // big models start in a file of their own, past the stage model's corner limit
    change('Add a model', () => { project.models.push({ id: model.id, label: model.label, triangles: model.triangles, size: model.size, ...(model.triangles > BIG_MODEL ? { separate: true } : {}) }); });
    await syncModels();
  }
  const item = catalog.items.find(i => i.userModel === model.id);
  flash(`Added “${model.label}” (${model.triangles.toLocaleString()} triangles). Click the stage to place it; it's in the catalog under Your models.`);
  if (item) startPlacing(item);
});

const buildPieceSpec = () => ({ kind: buildKind, size: BUILD.KIND[buildKind].size, textures: { ...buildTextures }, label: BUILD.KIND[buildKind].label });

$('world-copy-piece').addEventListener('click', () => setTool('copy'));
$('world-empty-stage').addEventListener('click', () => {
  if (!project) return;
  if (project.blank) { change('Bring back the stage', () => { project.blank = false; }); return; }
  if (!confirm('Start from an empty stage? Its ground, buildings and objects go (its sea and sky stay), so you can build your own. You can undo this.')) return;
  change('Empty the stage', () => {
    project.blank = true;
    project.texturePaint = {};
    project.paint = {};
    texturePaintVersion++;
    for (const object of level.objects) if (object.transform && object.type !== 'Mario' && object.category !== 'markers') project.edits[object.id] = { removed: true };
    selected = null;
  });
  view?.repaintAll(project.paint);
});

// --- Catalog sidebar ----------------------------------------------------------------

// The catalog with the stages' own buildings to copy, as their own category.
function withStagePieces(list) {
  const items = levels.prefabs.map(prefab => {
    const world = levels.scenes[prefab.scene]?.world;
    return {
      key: `prefab:${prefab.id}`, type: 'Stage piece', variant: '', label: prefab.label, category: 'pieces', piece: true,
      worlds: world ? [world] : [], scenes: [prefab.scene], count: 1, model: prefab.ref, source: null, scale: [1, 1, 1],
      note: 'A building from the stage itself, walls, roof and ground included. Exporting copies it into this stage\'s model.',
      search: `${prefab.label} building stage piece ${levels.worldNames[world] || ''}`.toLowerCase(),
    };
  });
  return { ...list, categories: [{ id: 'pieces', label: 'Stage pieces' }, ...list.categories], items: [...items, ...list.items] };
}

// The level's own models in the catalog, to place like the stage pieces.
const modelPieceList = new Map(); // model id -> its pieces ([{ triangles, size }]), from the launcher
// A piece's name in the catalog: the one given to it, else the model's (what's after "Workshop:" and before any
// brackets), one of a kind with its number (Christmas carpets: "Christmas carpet 2"), a list of things with "piece"
function pieceName(model, g, n) {
  const given = model.pieceNames?.[g];
  if (given) return given;
  const short = (model.label.split(': ').pop() || model.label).replace(/\s*\(.*$/, '').trim() || model.label;
  if (/,| and /.test(short)) return `${short}, piece ${n + 1}`;
  const one = /ss$/.test(short) ? short : short.replace(/ies$/, 'y').replace(/s$/, '');
  return `${one} ${n + 1}`;
}
function withUserModels(list) {
  const models = project?.models || [];
  // its pieces, one of each kind (copies of one thing are one item), bits under 40 units and shadows left out
  const pieceItems = models.flatMap(model => {
    const pieces = modelPieceList.get(model.id) || [];
    if (pieces.length < 2 || /shadow/i.test(model.label)) return [];
    const kinds = pieces.map((piece, g) => ({ piece, g, copies: pieces.filter(p => p.same === g).length })).filter(({ piece, g }) => piece.same === g && Math.max(...piece.size) >= 40);
    return kinds.map(({ piece, g, copies }, n) => {
      const label = pieceName(model, g, n);
      return {
        key: `usermodel:${model.id}:g${g}`, type: 'Piece of your 3D model', variant: '', label, category: 'yours', piece: 'model', userModel: model.id, group: g,
        worlds: [], scenes: [], count: copies, model: `usermodel|${model.id}|g${g}`, source: null, scale: [1, 1, 1],
        note: `One piece of ${model.label}${copies > 1 ? ` (it has ${copies} like it)` : ''}: ${piece.triangles.toLocaleString()} triangles, ${piece.size.map(v => (v / 100).toFixed(1)).join(' × ')} m. Name it in the panel once it's placed.`,
        search: `${label} ${model.label} piece your model 3d`.toLowerCase(),
      };
    });
  });
  const items = models.map(model => ({
    key: `usermodel:${model.id}`, type: 'Your 3D model', variant: '', label: model.label, category: 'yours', piece: 'model', userModel: model.id,
    worlds: [], scenes: [], count: 1, model: `usermodel|${model.id}`, source: null, scale: [1, 1, 1],
    note: `${model.triangles.toLocaleString()} triangles, ${model.size.map(v => (v / 100).toFixed(1)).join(' × ')} m. Saved in the level file; exporting builds it into this stage's model.`,
    search: `${model.label} your model 3d`.toLowerCase(),
  }));
  return { ...list, categories: [{ id: 'yours', label: 'Your models' }, ...list.categories], items: [...items, ...pieceItems, ...list.items] };
}

function renderFilters() {
  const chips = $('world-categories');
  chips.replaceChildren();
  for (const category of [{ id: 'all', label: 'All' }, ...catalog.categories]) {
    const count = category.id === 'all' ? catalog.items.length : catalog.items.filter(item => item.category === category.id).length;
    if (!count) continue;
    const chip = document.createElement('button');
    chip.className = 'world-chip';
    chip.dataset.category = category.id;
    chip.textContent = category.label;
    chip.title = `${count} kinds`;
    chip.addEventListener('click', () => { filter.category = category.id; renderCatalog(); });
    chips.append(chip);
  }
  const worlds = $('world-filter-world');
  worlds.replaceChildren(new Option('Every stage', 'all'));
  for (const world of levels.worlds) worlds.append(new Option(world.name, world.id));
}
$('world-search').addEventListener('input', event => { filter.text = event.target.value.trim().toLowerCase(); renderCatalog(); });
$('world-filter-world').addEventListener('change', event => { filter.world = event.target.value; renderCatalog(); });
$('world-filter-here').addEventListener('click', () => {
  if (!project) return;
  filter.world = levels.scenes[project.base].world;
  $('world-filter-world').value = filter.world;
  renderCatalog();
});

function catalogMatches(item) {
  if (filter.category !== 'all' && item.category !== filter.category) return false;
  if (filter.world !== 'all' && !item.worlds.includes(filter.world)) return false;
  if (!filter.text) return true;
  return filter.text.split(/\s+/).every(word => item.search.includes(word));
}

function renderCatalog() {
  for (const chip of $('world-categories').children) chip.classList.toggle('active', chip.dataset.category === filter.category);
  const list = $('world-catalog');
  const items = catalog.items.filter(catalogMatches);
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  const fragment = document.createDocumentFragment();
  for (const category of catalog.categories) {
    const entries = groups.get(category.id);
    if (!entries) continue;
    const heading = document.createElement('h3');
    heading.className = 'world-catalog-heading';
    heading.textContent = `${category.label} · ${entries.length}`;
    fragment.append(heading);
    for (const item of entries) fragment.append(catalogRow(item));
  }
  list.replaceChildren(fragment);
  $('world-catalog-empty').hidden = items.length > 0;
  $('world-catalog-count').textContent = `${items.length} of ${catalog.items.length}`;
  markCatalog();
}

function catalogRow(item) {
  const row = document.createElement('button');
  row.className = 'world-item';
  row.dataset.key = item.key;
  row.innerHTML = '<span class="world-item-dot"></span><span class="world-item-text"><strong></strong><small></small></span><em></em>';
  row.querySelector('.world-item-dot').style.background = categoryColor(item.category);
  row.querySelector('strong').textContent = item.label;
  const worlds = item.worlds.map(id => levels.worldNames[id] || id);
  row.querySelector('small').textContent = worlds.length > 3 ? `${worlds.slice(0, 3).join(', ')} +${worlds.length - 3}` : worlds.join(', ');
  row.querySelector('em').textContent = item.piece ? 'piece' : item.model ? '' : 'marker';
  row.title = `${item.label}\n${item.type}${item.variant ? ` · ${item.variant}` : ''}\nIn: ${worlds.join(', ')}\nPlaced ${item.count} times on the disc${item.note ? `\n${item.note}` : ''}`;
  row.addEventListener('click', () => startPlacing(item));
  return row;
}

function markCatalog() {
  for (const row of $('world-catalog').querySelectorAll('.world-item')) row.classList.toggle('active', placing?.key === row.dataset.key);
}

let placingFrom = 'select';
const afterPlacing = () => setTool(placingFrom === 'build' ? 'build' : 'select');
function startPlacing(item) {
  if (!project) return;
  if (tool === 'walk') stopWalk();
  placing = item;
  if (tool !== 'place') placingFrom = tool; // back to it once placed (the Build tab stays open: its library buttons)
  tool = 'place';
  view?.setGhost(item);
  markCatalog();
  syncButtons();
  previewItem(item);
}

// The picked item, turning in the sidebar's preview.
function previewItem(item) {
  previewed = item;
  $('world-preview-name').textContent = item.label;
  $('world-preview-detail').textContent = item.userModel ? `${item.type} · in this level` : item.piece ? `${item.type} · from ${levels.scenes[item.scenes?.[0]]?.label || 'a stage'}` : `${item.type}${item.variant ? ` · ${item.variant}` : ''} · placed ${item.count}× on the disc`;
  $('world-preview').hidden = false;
  view?.preview(item);
}

const CATEGORY_COLORS = {
  buildings: '#d39a5b', nature: '#4fae5b', decorations: '#c97fd0', npcs: '#f2c94c', enemies: '#e3574b', bosses: '#a3242f',
  items: '#ffd64a', interactive: '#4aa3df', vehicles: '#3cc0b4', water: '#3a7bd5', effects: '#ff8a3d', markers: '#9aa7ad', system: '#6c7a80', pieces: '#b07a4f',
};
const categoryColor = id => CATEGORY_COLORS[id] || '#9aa7ad';

// A piece of the stage being edited, copied by dragging a box over it.
function copiedItem(box) {
  return {
    key: `copy:${box.join(',')}`, type: 'Stage piece', variant: '', label: 'Copied piece', category: 'pieces', piece: true,
    worlds: [], scenes: [project.base], count: 1, model: `prefab|${project.base}|${box.join(',')}`, scale: [1, 1, 1],
    note: 'Part of the stage, copied with its walls, roofs and ground.',
  };
}

// --- Outline and inspector -------------------------------------------------------------

// A named thing by its name, its kind after it: "Lift down 1 (Invisible coin)" for a coin named Lift down 1
function outlineLabel(object) {
  const name = String(object.name || '').trim();
  if (!name) return object.label;
  const kind = /\(([^()]*)\)$/.exec(object.label || '');
  return `${name} (${kind ? kind[1] : object.label})`;
}

function renderOutline() {
  if (!level) return;
  const list = $('world-outline');
  const every = objects().filter(object => object.transform), all = every.filter(shownInEditor);
  $('world-outline-count').textContent = `${all.length} objects`;
  const text = $('world-outline-search').value.trim().toLowerCase();
  const shown = all.filter(object => !text || `${object.label} ${object.type} ${object.name}`.toLowerCase().includes(text)).slice(0, 400);
  const fragment = document.createDocumentFragment();
  renderHidden(every.filter(object => !shownInEditor(object)));
  for (const object of shown) {
    const row = document.createElement('button');
    row.className = 'world-outline-row';
    row.classList.toggle('active', object.id === selected);
    row.innerHTML = '<span class="world-item-dot"></span><span></span><small></small>';
    row.querySelector('.world-item-dot').style.background = categoryColor(object.category);
    row.querySelector('span:nth-child(2)').textContent = outlineLabel(object);
    row.querySelector('small').textContent = object.added ? 'added' : object.edited ? 'moved' : '';
    row.addEventListener('click', () => { select(object.id); view?.focus(object); });
    fragment.append(row);
  }
  list.replaceChildren(fragment);
}
$('world-outline-search').addEventListener('input', renderOutline);

// What the 3D view leaves out: hidden in the editor (Show brings it back), and pieces in other episodes only
function renderHidden(list) {
  const box = $('world-hidden');
  box.hidden = !list.length;
  $('world-hidden-count').textContent = `${list.length}`;
  const hidden = hiddenIds(), rows = $('world-hidden-list'), fragment = document.createDocumentFragment();
  for (const object of list) {
    const row = document.createElement('div');
    row.className = 'world-hidden-row';
    row.innerHTML = '<button class="world-outline-row"><span class="world-item-dot"></span><span></span><small></small></button>';
    const pick = row.querySelector('button');
    pick.classList.toggle('active', object.id === selected);
    pick.querySelector('.world-item-dot').style.background = categoryColor(object.category);
    pick.querySelector('span:nth-child(2)').textContent = object.label;
    const elsewhere = object.piece && !inEpisode(object.piece);
    pick.querySelector('small').textContent = elsewhere ? `episode ${object.piece.episodes.map(i => i + 1).join(', ') || 'none'}` : 'hidden';
    pick.title = elsewhere ? 'Only in other episodes: select it to choose its episodes' : 'Hidden in the editor only: the game still has it';
    pick.addEventListener('click', () => select(object.id));
    if (hidden.has(object.id)) {
      const show = document.createElement('button');
      show.className = 'subtle world-hidden-show';
      show.textContent = 'Show';
      show.addEventListener('click', () => setHidden([object.id], false));
      row.append(show);
    }
    fragment.append(row);
  }
  rows.replaceChildren(fragment);
  $('world-hidden-all').hidden = !list.some(object => hidden.has(object.id));
}
// Hiding is part of the level file (so it stays hidden next time) but not of the game's stage, and not undoable
function setHidden(ids, hide) {
  const set = hiddenIds();
  for (const id of ids) hide ? set.add(id) : set.delete(id);
  project.editorHidden = [...set];
  dirty = true;
  if (hide && ids.includes(selected)) { selected = null; group = []; }
  syncScene(); renderOutline(); renderInspector(); syncButtons();
}
$('world-hidden-all').addEventListener('click', () => setHidden([...hiddenIds()], false));
$('world-hide').addEventListener('click', () => { if (selected) setHidden([selected, ...group], true); });

// The episodes a piece is in (with more than one episode): a box each
function renderPieceEpisodes(object) {
  const row = $('world-piece-episodes'), piece = object?.piece;
  row.hidden = !piece || episodeCount() < 2;
  if (row.hidden) return;
  const names = project.episodes.map(e => e.name), boxes = $('world-piece-episodes-list');
  boxes.replaceChildren(...names.map((name, i) => {
    const label = document.createElement('label');
    label.className = 'world-check';
    label.innerHTML = '<input type="checkbox"><span></span>';
    const box = label.querySelector('input');
    box.checked = inEpisode(piece, i);
    label.querySelector('span').textContent = `${i + 1}. ${name}`;
    box.addEventListener('change', () => change('Choose its episodes', () => {
      for (const id of [object.id, ...group]) {
        const p = project.pieces.find(x => x.uid === id);
        if (!p) continue;
        const now = new Set(Array.isArray(p.episodes) ? p.episodes : names.map((_, k) => k));
        box.checked ? now.add(i) : now.delete(i);
        if (now.size === names.length) delete p.episodes; else p.episodes = [...now].sort((a, b) => a - b);
      }
    }));
    return label;
  }));
}

function select(id, keepGroup = false) {
  if (!keepGroup) group = [];
  selected = id;
  syncHelp();
  syncScene();
  renderOutline();
  renderInspector();
}

// The help along the bottom: how to use the arrows while something is
// selected, how to get round the stage otherwise.
function syncHelp() {
  const moving = Boolean(selected) && tool === 'select';
  $('world-help-camera').hidden = moving;
  $('world-help-selection').hidden = !moving;
}

const AXES = ['x', 'y', 'z'];
const OBJECT_NAME = /^[A-Za-z0-9 .,()'-]{1,40}$/;
$('world-obj-name').addEventListener('change', event => {
  const object = selected ? objectById(selected) : null, added = object?.added && project.added.find(a => a.uid === object.id);
  if (!added) return;
  const name = event.target.value.trim();
  if (name && !OBJECT_NAME.test(name)) { flash('A name takes letters, digits, spaces and . , - ( ) \' only.'); event.target.value = added.name || ''; return; }
  change('Rename', () => { if (name) added.name = name; else delete added.name; });
});

// a Shine of the level's: there from the start, or out once Mario has 100 coins (the game's 100-coin Shine), or the 8 red coins
$('world-shine-appear').addEventListener('change', event => {
  const object = selected ? objectById(selected) : null, added = object?.added && project.added.find(a => a.uid === object.id);
  if (!added || added.type !== 'Shine') return;
  const appear = event.target.value;
  change('Shine appears', () => { if (appear === 'always') delete added.appear; else added.appear = appear; });
});
function renderInspector() {
  syncEpisodeOwn();
  {
    const object = selected ? objectById(selected) : null, added = object?.added && object.type === 'Shine' ? project.added.find(a => a.uid === object.id) : null;
    $('world-shine-appear-row').hidden = !added;
    if (added) $('world-shine-appear').value = added.appear || 'always';
  }
  const object = selected ? objectById(selected) : null;
  $('world-inspector-empty').hidden = Boolean(object);
  $('world-inspector-body').hidden = !object;
  if (!object) {
    $('world-sun').value = project.sun || '';
    $('world-no-fludd').checked = noFluddNow();
    const wireCount = (project.wires || []).length;
    $('world-wires-info').hidden = !wireCount;
    $('world-wires-info').textContent = `${wireCount} hanging wire${wireCount === 1 ? '' : 's'} for Mario to grab (from the level file), drawn as dark lines.`;
    if (level) $('world-level-info').textContent = `${sceneLabel(project.base)}${project.blank ? ' (emptied)' : ''} · ${level.objects.filter(o => o.transform).length} objects from the disc · ${project.added.length} added · ${Object.keys(project.edits).length} edited · ${project.pieces.length} pieces built or copied · ${Object.keys(project.texturePaint).length} faces retextured · ${Object.keys(project.paint).length} ground triangles painted${(project.sublevels || []).length ? ` · its own levels, played with it (Part, above, to edit one): ${project.sublevels.map(sub => `${sub.name} on ${sceneLabel(sub.base)}`).join(', ')}` : ''}`;
    return;
  }
  $('world-inspector-title').textContent = object.label;
  $('world-inspector-type').textContent = `${object.type}${object.variant ? ` · ${object.variant}` : ''}${object.added ? ' · added by you' : ''}${group.length ? ` · and ${group.length} more selected` : ''}`;
  $('world-inspector-dot').style.background = categoryColor(object.category);
  const t = object.transform;
  for (const [field, values] of [['pos', t.position], ['rot', t.rotation], ['scl', t.scale]])
    AXES.forEach((axis, i) => {
      const input = $(`world-${field}-${axis}`);
      if (document.activeElement !== input) input.value = round(values[i], field === 'scl' ? 3 : 1);
    });
  $('world-inspector-note').textContent = object.note || '';
  $('world-inspector-note').hidden = !object.note;
  $('world-delete').disabled = $('world-duplicate').disabled = isStart(object);
  $('world-reset').disabled = Boolean(object.added) || !object.edited;
  // Pieces turn about the vertical only; built ones have a size and textures instead of a scale.
  renderRetextures(object);
  renderPieceEpisodes(object);
  $('world-hide').textContent = hiddenIds().has(object.id) ? 'Hidden' : 'Hide';
  $('world-hide').disabled = hiddenIds().has(object.id);
  const built = object.piece && !MODEL_PIECES.has(object.piece.kind), own = object.piece?.kind === 'model';
  $('world-scale-row').hidden = Boolean(object.piece) && !own;
  // A name of its own (added objects): what a mod finds it by, and what its editor model shows
  $('world-obj-name-row').hidden = !object.added || Boolean(object.piece) || Boolean(object.flyIn);
  if (document.activeElement !== $('world-obj-name')) $('world-obj-name').value = object.name || '';
  $('world-model-fields').hidden = !own;
  if (own) {
    $('world-model-solid').checked = object.piece.solid !== false;
    const ground = $('world-model-ground');
    if (!ground.options.length) for (const s of surfaces) ground.append(new Option(s.label, s.id));
    ground.value = object.piece.ground || 'stone';
    ground.disabled = object.piece.solid === false;
    const model = project.models.find(m => m.id === object.piece.ref);
    // a piece of a model: its name in the catalog (the first of its kind's)
    const pieces = modelPieceList.get(object.piece.ref) || [], g = Number.isInteger(object.piece.group) ? pieces[object.piece.group]?.same ?? object.piece.group : null;
    $('world-piece-name-row').hidden = g === null;
    if (g !== null && model && document.activeElement !== $('world-piece-name')) {
      const kinds = pieces.filter((p, i) => p.same === i && Math.max(...p.size) >= 40);
      $('world-piece-name').value = pieceName(model, g, Math.max(0, kinds.indexOf(pieces[g])));
    }
    $('world-model-separate').checked = Boolean(model?.separate);
    $('world-model-layer').value = String(object.piece.layer || 0);
    $('world-model-separate-note').textContent = model?.separate ? 'Every copy of this model is drawn from its own file. Its ground, when solid, is still in the stage\'s ground.' : '';
    $('world-model-separate-note').hidden = !model?.separate;
  }
  $('world-rot-x').disabled = $('world-rot-z').disabled = Boolean(object.piece);
  $('world-piece-fields').hidden = !built;
  if (built) {
    AXES.forEach((axis, i) => { const input = $(`world-size-${axis}`); if (document.activeElement !== input) input.value = round(object.piece.size[i], 0); });
    fillTexturePicker($('world-piece-top'), $('world-piece-top-swatch'), object.piece.textures.top);
    fillTexturePicker($('world-piece-side'), $('world-piece-side-swatch'), object.piece.textures.side);
  }
}

// --- Retexturing what's placed ----------------------------------------------------

// The textures a placed thing shows that can take another picture: its model
// file's own (and an NPC's parts'), not the shared ones every stage has.
const retexturable = new Map();  // model ref -> Promise<[{ key, name, width, height, png }]>
let retextureShown = null;
function renderRetextures(object) {
  if (object?.piece?.kind === 'model') return renderModelTextures(object);
  const ref = !object?.piece && object?.model && !/^(common|mario)\|/.test(object.model) ? object.model : null;
  const box = $('world-retexture');
  if (!ref) { box.hidden = true; retextureShown = null; return; }
  if (!retexturable.has(ref)) retexturable.set(ref, window.sms.worldRetexturable(ref).catch(() => []));
  retextureShown = ref;
  retexturable.get(ref).then(list => {
    if (retextureShown !== ref) return;
    box.hidden = !list.length;
    const rows = list.map(texture => {
      const row = document.createElement('div'), mine = project.retextures?.[texture.key];
      row.className = `world-retexture-row${mine ? ' changed' : ''}`;
      const img = document.createElement('img');
      img.alt = '';
      img.src = `data:image/png;base64,${mine ? texturePngs.get(mine.id) : texture.png}`;
      const text = document.createElement('div');
      text.innerHTML = '<strong></strong><small></small><div class="world-retexture-buttons"></div>';
      text.querySelector('strong').textContent = texture.name;
      text.querySelector('strong').title = `${texture.name} in ${texture.file}`;
      text.querySelector('small').textContent = `${texture.width} × ${texture.height}${mine ? ' · yours' : ''}`;
      const buttons = text.querySelector('.world-retexture-buttons');
      const button = (label, title, action) => { const b = document.createElement('button'); b.className = 'subtle'; b.textContent = label; b.title = title; b.addEventListener('click', action); buttons.append(b); };
      button('Replace…', 'Give it a picture of yours (PNG, JPEG, WebP or BMP)', () => replaceTexture(texture));
      button('Save', 'Save this texture as a PNG, to paint over', async () => {
        try { const saved = await window.sms.worldSavePicture(mine ? texturePngs.get(mine.id) : texture.png, texture.name); if (saved) flash('Saved the texture.'); }
        catch (error) { flash(error.message || String(error), true); }
      });
      if (mine) button('Undo', 'Put the game\'s own texture back', () => { change('Put a texture back', () => { delete project.retextures[texture.key]; }); syncRetextures(); });
      row.append(img, text);
      return row;
    });
    $('world-retexture-list').replaceChildren(...rows);
  });
}
// A model of the level's own: each part's picture, to give another (the model gets a new id, so undo brings the old back)
function renderModelTextures(object) {
  const box = $('world-retexture'), model = modelData.get(object.piece.ref);
  retextureShown = null;
  if (!model?.parts?.length) { box.hidden = true; return; }
  box.hidden = false;
  const rows = model.parts.map((part, i) => {
    const row = document.createElement('div'); row.className = 'world-retexture-row';
    const img = document.createElement('img'); img.alt = ''; img.src = `data:image/png;base64,${part.png}`;
    const text = document.createElement('div');
    text.innerHTML = '<strong></strong><small></small><div class="world-retexture-buttons"></div>';
    text.querySelector('strong').textContent = `Part ${i + 1}`;
    text.querySelector('small').textContent = `${(atob(part.index).length / 12).toLocaleString()} triangles`;
    const buttons = text.querySelector('.world-retexture-buttons');
    const button = (label, title, action) => { const b = document.createElement('button'); b.className = 'subtle'; b.textContent = label; b.title = title; b.addEventListener('click', action); buttons.append(b); };
    button('Replace…', 'Give this part another picture (PNG, JPEG, WebP or BMP); every copy of the model changes', () => replaceModelTexture(object.piece.ref, i));
    button('Save', 'Save this picture as a PNG, to paint over', async () => {
      try { const saved = await window.sms.worldSavePicture(part.png, `${model.label} part ${i + 1}`); if (saved) flash('Saved the texture.'); }
      catch (error) { flash(error.message || String(error), true); }
    });
    row.append(img, text);
    return row;
  });
  $('world-retexture-list').replaceChildren(...rows);
}
async function replaceModelTexture(ref, i) {
  const model = modelData.get(ref);
  if (!model) return;
  let picked;
  try { picked = await window.sms.worldTextureImport(); } catch (error) { flash(error.message || String(error), true); return; }
  if (!picked) return;
  const id = `model-${[...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(16).padStart(2, '0')).join('')}`;
  modelData.set(id, { ...model, id, parts: model.parts.map((part, k) => k === i ? { ...part, png: picked.png, cutout: Boolean(picked.cutout) || Boolean(part.cutout) } : part) });
  change('Retexture a model', () => {
    project.models = project.models.map(m => m.id === ref ? { ...m, id } : m);
    for (const piece of project.pieces) if (piece.kind === 'model' && piece.ref === ref) piece.ref = id;
  });
  await syncModels();
  syncScene();
  flash(`Gave part ${i + 1} of “${model.label}” your picture. Every copy of the model has it.`);
}
async function replaceTexture(texture) {
  let picked;
  try { picked = await window.sms.worldTextureImport(); } catch (error) { flash(error.message || String(error), true); return; }
  if (!picked) return;
  texturePngs.set(picked.id, picked.png);
  change('Retexture', () => { project.retextures = { ...project.retextures, [texture.key]: { id: picked.id } }; });
  syncRetextures();
  const odd = picked.width / picked.height !== texture.width / texture.height;
  flash(odd ? `Retextured ${texture.name}. Your picture's shape differs from the texture's (${texture.width} × ${texture.height}), so it may look stretched.`
    : `Retextured ${texture.name}. Everything in this level using it changes.`);
}

const selectedPiece = () => { const object = selected && objectById(selected); return object?.piece && !MODEL_PIECES.has(object.piece.kind) ? object.piece : null; };
const selectedModel = () => { const object = selected && objectById(selected); return object?.piece?.kind === 'model' ? object.piece : null; };
$('world-piece-name').addEventListener('change', event => {
  const piece = selectedModel(), model = piece && project.models.find(m => m.id === piece.ref);
  if (!model || !Number.isInteger(piece.group)) return;
  const g = (modelPieceList.get(model.id) || [])[piece.group]?.same ?? piece.group, name = event.target.value.replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
  change('Name a piece', () => {
    const names = { ...model.pieceNames || {} };
    if (name) names[g] = name; else delete names[g];
    if (Object.keys(names).length) model.pieceNames = names; else delete model.pieceNames;
  });
  if (catalogBase) { catalog = withUserModels(catalogBase); renderCatalog(); }
});
$('world-model-solid').addEventListener('change', event => { const piece = selectedModel(); if (piece) change('Make solid', () => { piece.solid = event.target.checked; }); });
$('world-model-ground').addEventListener('change', event => { const piece = selectedModel(); if (piece) change('Change footsteps', () => { piece.ground = event.target.value; }); });
// a layer: the selected models and pieces (all of them, when several are selected) joined into one model as the level is built
$('world-model-layer').addEventListener('change', event => {
  const layer = Number(event.target.value) || 0;
  const ids = selectedIds(), chosen = project.pieces.filter(p => p.kind === 'model' && ids.includes(p.uid));
  if (!chosen.length) return;
  change(layer ? `Put on layer ${layer}` : 'Take off its layer', () => { for (const piece of chosen) { if (layer) piece.layer = layer; else delete piece.layer; } });
  flash(layer ? `${chosen.length} on layer ${layer}: joined into one model of its own as the level is built (its corners are under Budget).` : `${chosen.length} taken off its layer.`);
});
$('world-model-separate').addEventListener('change', event => {
  const piece = selectedModel(), model = piece && project.models.find(m => m.id === piece.ref);
  if (model) change(event.target.checked ? 'Give a model its own file' : 'Put a model in the stage model', () => { model.separate = event.target.checked; });
});
$('world-model-remove').addEventListener('click', () => {
  const piece = selectedModel();
  if (!piece) return;
  const model = project.models.find(m => m.id === piece.ref), placed = project.pieces.filter(p => p.kind === 'model' && p.ref === piece.ref).length;
  if (!confirm(`Remove “${model?.label || 'this model'}” from the level${placed > 1 ? `, with all ${placed} of it you placed` : ''}? You can undo this.`)) return;
  change('Remove a model', () => {
    project.models = project.models.filter(m => m.id !== piece.ref);
    project.pieces = project.pieces.filter(p => !(p.kind === 'model' && p.ref === piece.ref));
    selected = null;
  });
  syncModels();
});
for (const [i, axis] of AXES.entries())
  $(`world-size-${axis}`).addEventListener('change', event => {
    const piece = selectedPiece(), value = Number(event.target.value);
    if (!piece || !Number.isFinite(value)) { renderInspector(); return; }
    change('Resize', () => { const size = [...piece.size]; size[i] = value; piece.size = BUILD.cleanSize(piece.kind, size); });
  });
for (const face of ['top', 'side'])
  $(`world-piece-${face}`).addEventListener('change', event => {
    const piece = selectedPiece();
    if (piece) change('Retexture', () => { piece.textures = { ...piece.textures, [face]: event.target.value }; });
  });
const round = (value, digits) => String(Math.round(value * 10 ** digits) / 10 ** digits);

for (const field of ['pos', 'rot', 'scl']) for (const [i, axis] of AXES.entries())
  $(`world-${field}-${axis}`).addEventListener('change', event => {
    const object = selected && objectById(selected);
    const value = Number(event.target.value);
    if (!object || !Number.isFinite(value)) { renderInspector(); return; }
    change('Edit', () => {
      const t = cloneTransform(object.transform);
      ({ pos: t.position, rot: t.rotation, scl: t.scale })[field][i] = value;
      setTransform(object.id, t);
    });
  });

const cloneTransform = t => ({ position: [...t.position], rotation: [...t.rotation], scale: [...t.scale] });

$('world-delete').addEventListener('click', removeSelected);
$('world-duplicate').addEventListener('click', duplicateSelected);
$('world-focus').addEventListener('click', () => { const object = selected && objectById(selected); if (object) view?.focus(object); });
$('world-reset').addEventListener('click', () => {
  const object = selected && objectById(selected);
  if (!object || object.added) return;
  change('Reset', () => { delete project.edits[object.id]; });
});
$('world-drop').addEventListener('click', () => {
  const object = selected && objectById(selected);
  const ground = object && view?.groundBelow(object.transform.position);
  if (ground == null) return;
  change('Drop', () => { const t = cloneTransform(object.transform); t.position[1] = ground; setTransform(object.id, t); });
});

// A group moved with the one dragged: each by as much as it moved (where each started, from the drag's start).
function groupStarts(id) {
  const starts = new Map();
  for (const other of selectedIds()) if (other !== id) { const o = objectById(other); if (o?.transform) starts.set(other, cloneTransform(o.transform)); }
  return starts;
}
function moveGroup(drag, t) {
  if (!drag.groupStart?.size || !drag.start) return;
  const d = t.position.map((v, i) => v - drag.start.position[i]);
  for (const [id, start] of drag.groupStart) {
    const moved = cloneTransform(start);
    moved.position = start.position.map((v, i) => v + d[i]);
    setTransform(id, moved);
  }
}

// The stage needs its one Mario: his start point moves but doesn't go or double.
const isStart = object => object.type === 'Mario';

// What is selected: the one with the arrows, and the rest of its group.
const selectedIds = () => [selected, ...group].filter((id, i, all) => id && all.indexOf(id) === i && objectById(id));

function removeSelected() {
  const all = selectedIds().map(objectById).filter(Boolean);
  if (!all.length) return;
  const gone = all.filter(object => !isStart(object));
  if (!gone.length) { flash('The stage needs Mario\'s start point. Move it instead.', true); return; }
  change('Delete', () => {
    for (const object of gone) {
      if (object.flyIn) { const { [object.flyIn]: _, ...rest } = project.flyIn || {}; project.flyIn = rest; }
      else if (object.piece) project.pieces = project.pieces.filter(p => p.uid !== object.id);
      else if (object.added) project.added = project.added.filter(a => a.uid !== object.id);
      else project.edits[object.id] = { removed: true };
    }
    selected = null, group = [];
  });
  if (gone.length < all.length) flash('Mario\'s start point stays: the stage needs it.');
}

// Copying (Ctrl+C) and pasting (Ctrl+V): what is selected, as it is, pasted beside where it was.
function copyOf(object) {
  if (object.piece) return { piece: JSON.parse(JSON.stringify(object.piece)) };
  return { added: { key: object.key, source: object.source || { scene: project.base, id: object.id }, type: object.type, variant: object.variant, label: object.label,
    category: object.category, model: object.model, note: object.note, name: object.name, transform: cloneTransform(object.transform) } };
}
function copySelected() {
  const all = selectedIds().map(objectById).filter(object => object && !isStart(object) && !object.flyIn);
  if (!all.length) { flash('Select something to copy first.', true); return false; }
  clipboard = all.map(copyOf);
  flash(`Copied ${all.length === 1 ? all[0].label : `${all.length} things`}.`);
  return true;
}
function paste(offset = 200) {
  if (!clipboard?.length) { flash('Copy something first (Ctrl+C).', true); return; }
  const made = [];
  change('Paste', () => {
    for (const entry of clipboard) {
      if (entry.piece) {
        const copy = { ...JSON.parse(JSON.stringify(entry.piece)), uid: uid() };
        copy.position = [copy.position[0] + offset, copy.position[1], copy.position[2]];
        project.pieces.push(copy), made.push(copy.uid);
      } else {
        const copy = { ...JSON.parse(JSON.stringify(entry.added)), uid: uid() };
        if (!copy.name) delete copy.name;
        copy.transform.position[0] += offset;
        project.added.push(copy), made.push(copy.uid);
      }
    }
    selected = made[0] || null, group = made.slice(1);
  });
  // the clipboard moves along, so a second paste lands beside the first
  clipboard = clipboard.map(entry => entry.piece ? { piece: { ...entry.piece, position: [entry.piece.position[0] + offset, entry.piece.position[1], entry.piece.position[2]] } }
                                               : { added: { ...entry.added, transform: { ...entry.added.transform, position: [entry.added.transform.position[0] + offset, ...entry.added.transform.position.slice(1)] } } });
}
function selectAll() {
  const all = objects().filter(object => object.transform && !isStart(object) && shownInEditor(object)).map(object => object.id);
  if (!all.length) return;
  selected = all[0], group = all.slice(1);
  syncHelp(), syncScene(), renderOutline(), renderInspector();
  flash(`${all.length} selected: move, delete, copy or duplicate them together.`);
}

function duplicateSelected() {
  if (group.length) { // a group: copied and pasted beside it, the clipboard left as it was
    const kept = clipboard;
    if (copySelected()) paste();
    clipboard = kept;
    return;
  }
  const object = selected && objectById(selected);
  if (!object) return;
  if (isStart(object)) { flash('A stage has one Mario start point.', true); return; }
  if (object.flyIn) { flash('An episode has one of each fly-in point.', true); return; }
  if (object.piece) {
    const width = object.piece.size?.[0] || 1000;
    const copy = { ...JSON.parse(JSON.stringify(object.piece)), uid: uid(), position: [object.piece.position[0] + width, object.piece.position[1], object.piece.position[2]] };
    change('Duplicate', () => { project.pieces.push(copy); selected = copy.uid; group = []; });
    return;
  }
  const t = cloneTransform(object.transform);
  t.position[0] += 200;
  const copy = { uid: uid(), key: object.key, source: object.source || { scene: project.base, id: object.id }, type: object.type, variant: object.variant, label: object.label, category: object.category, model: object.model, note: object.note, transform: t };
  change('Duplicate', () => { project.added.push(copy); selected = copy.uid; group = []; });
}

$('world-revert').addEventListener('click', () => {
  if (!project || !confirm('Undo every change to this stage? You can still undo this.')) return;
  change('Revert', () => { project.edits = {}; project.added = []; project.paint = {}; project.pieces = []; project.texturePaint = {}; project.blank = false; project.wires = []; project.sun = ''; texturePaintVersion++; selected = null; });
  view?.repaintAll(project.paint);
});

// --- Keyboard ---------------------------------------------------------------------------

document.addEventListener('keydown', event => {
  if (page.hidden || !project) return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); save(); return; }
  if (typing) return;
  if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? restore(redoStack, undoStack) : restore(undoStack, redoStack); return; }
  if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); restore(redoStack, undoStack); return; }
  if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicateSelected(); return; }
  if (mod && event.key.toLowerCase() === 'a') { event.preventDefault(); selectAll(); return; }
  if (mod && event.key.toLowerCase() === 'c') { event.preventDefault(); copySelected(); return; }
  if (mod && event.key.toLowerCase() === 'x') { event.preventDefault(); if (copySelected()) removeSelected(); return; }
  if (mod && event.key.toLowerCase() === 'v') { event.preventDefault(); paste(); return; }
  // Escape backs out of a tool, then the selection, and only then leaves the page.
  if (event.key === 'Escape') {
    if (tool !== 'select') setTool('select');
    else if (selected) select(null);
    else return;
    event.preventDefault();
    return;
  }
  if (tool === 'walk') return;
  if (event.key === 'Delete' || event.key === 'Backspace') { removeSelected(); return; }
  if (mod || event.altKey) return;
  const key = event.key.toLowerCase();
  if (key === 'f') { const object = selected && objectById(selected); if (object) view?.focus(object); }
  else if (key === 'b') setTool('paint');
  else if (key === 'n') setTool('build');
  else if (key === 'p') setTool('walk');
  else if (key === 'v') setTool('select');
  else if (key === 'r' && selected) {
    const object = objectById(selected);
    if (object) change('Rotate', () => { const t = cloneTransform(object.transform); t.rotation[1] = ((t.rotation[1] + (event.shiftKey ? -15 : 15)) + 540) % 360 - 180; setTransform(object.id, t); });
  }
});

window.smsWorldWalking = () => !page.hidden && tool === 'walk';

// --- 3D view ------------------------------------------------------------------------------

function createView(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  let lost = false, disposed = false;
  canvas.addEventListener('webglcontextlost', () => { if (!disposed) { lost = true; setStatus('The 3D view stopped. Restart the launcher to reset its graphics.', false, true); } });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fc7e8);
  const camera = new THREE.PerspectiveCamera(60, 1, 40, 320000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a66, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.copy(LIGHT);
  scene.add(sun);

  const stage = new THREE.Group(), things = new THREE.Group(), overlayGroup = new THREE.Group();
  scene.add(stage, things, overlayGroup);

  // Models are shared: each model ref is read and turned into meshes once.
  const models = new Map();
  const textures = new Map();
  // Textures players can retexture, by "file|name": the view's textures showing
  // them, each with its own picture to go back to; and the pictures shown now.
  const retextureTargets = new Map(), retextured = new Map();
  function showRetexture(texture) {
    const { key, original } = texture.userData;
    const image = retextured.get(key) || retextured.get(`${key.split('|')[0]}|*`);  // its own, or the whole file's
    texture.image = image ? { data: image.data, width: image.width, height: image.height } : original;
    texture.needsUpdate = true;
  }
  function modelFor(ref) {
    if (!ref) return Promise.resolve(null);
    if (!models.has(ref)) models.set(ref, window.sms.worldModel(ref).then(build).catch(error => {
      console.warn(`World editor: ${ref}: ${error.message || error}`);
      // A level's own texture asked for before the launcher had it (an undo
      // bringing it back): asked again next time.
      // (and a model of the level's own asked for before the launcher had it, as just after giving it a new texture)
      if (ref.startsWith('palette|user-') || ref.startsWith('usermodel|')) models.delete(ref);
      return null;
    }));
    return models.get(ref);
  }
  function build(data) {
    if (!data) return null;
    const maps = data.textures.map(source => {
      if (!source) return null;
      const texture = new THREE.DataTexture(source.rgba, source.width, source.height, THREE.RGBAFormat);
      texture.colorSpace = THREE.NoColorSpace;
      texture.wrapS = WRAP[source.wrapS] || THREE.ClampToEdgeWrapping;
      texture.wrapT = WRAP[source.wrapT] || THREE.ClampToEdgeWrapping;
      texture.magFilter = THREE.LinearFilter;
      // Like the game: smaller levels only for textures that come with them.
      // Made-up levels would blur atlases' see-through seams into their tiles.
      texture.minFilter = source.mipmapped ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      texture.generateMipmaps = Boolean(source.mipmapped);
      texture.anisotropy = 4;
      texture.needsUpdate = true;
      textures.set(texture, true);
      if (source.file) {
        const key = `${source.file}|${source.name}`;
        texture.userData = { key, original: texture.image };
        if (!retextureTargets.has(key)) retextureTargets.set(key, new Set());
        retextureTargets.get(key).add(texture);
        if (retextured.has(key) || retextured.has(`${key.split('|')[0]}|*`)) showRetexture(texture);
      }
      return texture;
    });
    const parts = data.meshes.map(mesh => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(mesh.position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normal, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(mesh.uv, 2));
      geometry.setAttribute('uv1', new THREE.BufferAttribute(mesh.uv1, 2));
      // Vertex colours stay as the game stores them: the TEV shader works in
      // display values, as the GameCube does.
      if (mesh.color) geometry.setAttribute('clr', new THREE.BufferAttribute(mesh.color, 4));
      geometry.setIndex(new THREE.BufferAttribute(mesh.index, 1));
      geometry.computeBoundingSphere();
      const material = mesh.tev ? tevMaterial(mesh, maps) : new THREE.MeshLambertMaterial({ color: 0xbbbbbb });
      return { geometry, material };
    });
    const bounds = new THREE.Box3(new THREE.Vector3(...data.bounds.min), new THREE.Vector3(...data.bounds.max));
    // What a preview frames: all but a glow (a little added light around it,
    // like a Shine's halo; not a body drawn that way, like Kazekun's cloud),
    // and not much below ground (a cannon's bunker).
    const glow = mesh => mesh.translucent && mesh.blendDst === 1;
    const faces = list => list.reduce((n, mesh) => n + mesh.index.length / 3, 0);
    const glowing = faces(data.meshes.filter(glow)) < faces(data.meshes) * 0.25;
    const solid = new THREE.Box3();
    parts.forEach(({ geometry }, i) => { if (!(glowing && glow(data.meshes[i]))) { geometry.computeBoundingBox(); solid.union(geometry.boundingBox); } });
    if (solid.isEmpty()) solid.copy(bounds);
    if (solid.max.y > 0 && solid.min.y < -solid.max.y * 0.5) solid.min.y = -solid.max.y * 0.5;
    // Mirror surfaces, turned so their facing is the reflector's +Z.
    const mirrors = (data.mirrors || []).map(mirror => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(mirror.position), 3));
      geometry.setIndex(new THREE.BufferAttribute(mirror.index, 1));
      // Which way it faces, from its triangles (the game's mirrors face the sky).
      const facing = new THREE.Vector3(), p = mirror.position, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      for (let i = 0; i < mirror.index.length; i += 3) {
        a.fromArray(p, mirror.index[i] * 3); b.fromArray(p, mirror.index[i + 1] * 3).sub(a); c.fromArray(p, mirror.index[i + 2] * 3).sub(a);
        facing.add(b.cross(c));
      }
      if (facing.lengthSq() < 1e-9 || facing.y < 0) facing.negate();
      if (facing.lengthSq() < 1e-9) facing.set(0, 1, 0);
      const turn = new THREE.Quaternion().setFromUnitVectors(facing.normalize(), new THREE.Vector3(0, 0, 1));
      geometry.applyQuaternion(turn);
      return { geometry, back: turn.clone().invert() };
    });
    return { parts, bounds, solid, meshes: data.meshes, ground: data.ground || null, mirrors };
  }
  function instance(built) {
    const group = new THREE.Group();
    for (const { geometry, material } of built.parts) group.add(new THREE.Mesh(geometry, material));
    // Each mirror reflects for itself, with its own picture of the scene.
    for (const { geometry, back } of built.mirrors || []) {
      const mirror = new Reflector(geometry, { textureWidth: 512, textureHeight: 512, color: 0xc4ced6, multisample: 0, type: THREE.UnsignedByteType });
      mirror.quaternion.copy(back);
      // It shows the scene, not the mirror it's part of.
      const reflect = mirror.onBeforeRender;
      mirror.onBeforeRender = function (...args) {
        const own = group.children.filter(child => child !== mirror && child.visible);
        own.forEach(child => { child.visible = false; });
        reflect.apply(this, args);
        own.forEach(child => { child.visible = true; });
      };
      // A little see-through, so the tiles' seams under it show as on the real mirrors.
      mirror.material.transparent = true;
      mirror.material.fragmentShader = mirror.material.fragmentShader.replace('gl_FragColor = vec4( blendOverlay( base.rgb, color ), 1.0 );', 'gl_FragColor = vec4( blendOverlay( base.rgb, color ), 0.85 );');
      group.add(mirror);
    }
    return group;
  }
  // Lets go of what an instance holds on the GPU itself (mirrors' pictures).
  const release = root => root?.traverse(child => { if (child.isReflector) child.dispose(); });

  // A stand-in for things with no model of their own (cameras, areas, sounds…).
  const markerGeometry = new THREE.OctahedronGeometry(70);
  const markerMaterials = new Map();
  function marker(category) {
    if (!markerMaterials.has(category)) markerMaterials.set(category, new THREE.MeshLambertMaterial({ color: categoryColor(category), emissive: new THREE.Color(categoryColor(category)).multiplyScalar(0.35) }));
    const mesh = new THREE.Mesh(markerGeometry, markerMaterials.get(category));
    mesh.position.y = 90;
    const group = new THREE.Group();
    group.add(mesh);
    return group;
  }

  // --- Stage and collision ---
  let collision = null, overlay = null, overlayOn = false, levelToken = 0;
  let baseGround = null, mapStage = null, seaStage = null, stageKey = '', paintedVersion = -1, blank = false, plainView = false;
  const painted = new THREE.Group();
  async function setLevel(data) {
    const token = ++levelToken;
    collision = null;
    overlay = null;
    mapStage = null;
    seaStage = null;
    stageKey = '';
    paintedVersion = -1;
    stage.clear();
    painted.clear();
    overlayGroup.clear();
    for (const [, entry] of nodes) dropEntry(entry);
    nodes.clear();
    const built = await Promise.all(data.stageModels.map(modelFor));
    if (token !== levelToken || disposed) return;  // another stage started loading meanwhile
    built.forEach((model, i) => {
      if (!model) return;
      const group = instance(model);
      stage.add(group);
      // The stage's own ground and buildings: what texture painting changes.
      if (data.stageModels[i].endsWith('|map/map/map.bmd')) mapStage = { group, built: model, original: model.parts.map(part => part.geometry.index), centers: null };
      if (data.stageModels[i].endsWith('|map/map/sea.bmd')) seaStage = { group, built: model };
    });
    stage.add(painted);
    baseGround = data.collision;
    collision = prepareCollision(data.collision);
    collision.baseCount = collision.count;
    overlay = buildOverlay(collision);
    overlayGroup.add(overlay.mesh);
    overlay.mesh.visible = overlayOn;
    repaintAll(project?.paint || {});
    if (project) setStage(project, texturePaintVersion);
    const sky = data.sky;
    scene.background = new THREE.Color(sky || 0x8fc7e8);
  }

  function prepareCollision(data) {
    const p = data.position, count = p.length / 9;
    const normals = new Float32Array(count * 3), centers = new Float32Array(count * 3);
    for (let t = 0; t < count; t++) {
      const o = t * 9;
      const ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2];
      const bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const length = Math.hypot(nx, ny, nz) || 1;
      normals[t * 3] = nx / length; normals[t * 3 + 1] = ny / length; normals[t * 3 + 2] = nz / length;
      centers[t * 3] = (p[o] + p[o + 3] + p[o + 6]) / 3; centers[t * 3 + 1] = (p[o + 1] + p[o + 4] + p[o + 7]) / 3; centers[t * 3 + 2] = (p[o + 2] + p[o + 5] + p[o + 8]) / 3;
    }
    // A grid over X/Z so rays only test the triangles they pass over.
    const cell = 1024, cells = new Map();
    for (let t = 0; t < count; t++) {
      const o = t * 9;
      const x0 = Math.floor(Math.min(p[o], p[o + 3], p[o + 6]) / cell), x1 = Math.floor(Math.max(p[o], p[o + 3], p[o + 6]) / cell);
      const z0 = Math.floor(Math.min(p[o + 2], p[o + 5], p[o + 8]) / cell), z1 = Math.floor(Math.max(p[o + 2], p[o + 5], p[o + 8]) / cell);
      if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) { (cells.get('big') || cells.set('big', []).get('big')).push(t); continue; }
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const key = `${x},${z}`;
        (cells.get(key) || cells.set(key, []).get(key)).push(t);
      }
    }
    return { position: p, codes: data.codes, normals, centers, count, cell, cells, ground: data.ground };
  }

  // Möller–Trumbore against the collision triangles the ray passes over.
  function raycastCollision(origin, direction, maxDistance = 300000, floorsOnly = false) {
    if (!collision) return null;
    const { position: p, cell, cells, normals } = collision;
    let best = null;
    const seen = new Set();
    const test = list => {
      for (const t of list) {
        if (seen.has(t)) continue;
        seen.add(t);
        if (floorsOnly && normals[t * 3 + 1] < 0.2) continue;
        const o = t * 9;
        const e1x = p[o + 3] - p[o], e1y = p[o + 4] - p[o + 1], e1z = p[o + 5] - p[o + 2];
        const e2x = p[o + 6] - p[o], e2y = p[o + 7] - p[o + 1], e2z = p[o + 8] - p[o + 2];
        const px = direction.y * e2z - direction.z * e2y, py = direction.z * e2x - direction.x * e2z, pz = direction.x * e2y - direction.y * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-9) continue;
        const inv = 1 / det, tx = origin.x - p[o], ty = origin.y - p[o + 1], tz = origin.z - p[o + 2];
        const u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
        const v = (direction.x * qx + direction.y * qy + direction.z * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > 0.01 && d < maxDistance && (!best || d < best.distance)) best = { distance: d, triangle: t };
      }
    };
    if (cells.has('big')) test(cells.get('big'));
    // Walk the grid cells under the ray, near to far.
    const step = cell / 2, flat = Math.hypot(direction.x, direction.z);
    const span = flat < 1e-6 ? 0 : Math.min(maxDistance, 300000);
    const visited = new Set();
    for (let d = 0; d <= span || d === 0; d += step / Math.max(flat, 1e-6)) {
      const x = origin.x + direction.x * d, z = origin.z + direction.z * d;
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oz = -1; oz <= 1; oz++) {
        const key = `${cx + ox},${cz + oz}`;
        if (visited.has(key)) continue;
        visited.add(key);
        const list = cells.get(key);
        if (list) test(list);
      }
      if (best && d > best.distance + cell * 2) break;
      if (span === 0) break;
    }
    if (!best) return null;
    best.point = new THREE.Vector3().copy(direction).multiplyScalar(best.distance).add(origin);
    best.normal = new THREE.Vector3(normals[best.triangle * 3], normals[best.triangle * 3 + 1], normals[best.triangle * 3 + 2]);
    return best;
  }

  function groundBelow(position, from = 2000) {
    const hit = raycastCollision(new THREE.Vector3(position[0], position[1] + from, position[2]), new THREE.Vector3(0, -1, 0), from + 20000, true);
    return hit ? hit.point.y : null;
  }

  // Ground drawn over the collision in colours: a brush surface when the
  // type and footsteps match one, else the ground type's colour. Codes are
  // type * 256 + sound; the camera and shadow bits don't change the colour.
  const surfaceColors = new Map(surfaces.map(s => [s.type * 256 + s.sound, new THREE.Color(s.color)]));
  const typeColors = new Map(levels.groundTypes.map(g => [g.type, new THREE.Color(g.color)]));
  const cameraTypes = new Set(levels.cameraTypes);
  const baseType = code => Math.floor(code / 256) & 0x1fff;
  const otherColor = new THREE.Color('#8a8f93'), wallColor = new THREE.Color('#5d6468');
  function buildOverlay(col) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(col.position, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col.count * 9), 3));
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = 2;
    mesh.frustumCulled = false;
    return { mesh, colors: geometry.attributes.color };
  }
  function paintColor(t, paint) {
    const code = paint[t] ?? collision.codes[t];
    if (collision.normals[t * 3 + 1] < 0.2) return wallColor;
    return surfaceColors.get(baseType(code) * 256 + (code & 0xff)) || typeColors.get(baseType(code)) || otherColor;
  }
  function repaint(list, paint) {
    if (!overlay) return;
    const array = overlay.colors.array;
    for (const t of list) {
      const color = paintColor(t, paint);
      for (let k = 0; k < 3; k++) { array[t * 9 + k * 3] = color.r; array[t * 9 + k * 3 + 1] = color.g; array[t * 9 + k * 3 + 2] = color.b; }
    }
    overlay.colors.needsUpdate = true;
  }
  function repaintAll(paint) {
    if (!collision) return;
    repaint(Array.from({ length: collision.baseCount ?? collision.count }, (_, t) => t), paint);
  }

  // --- The stage as the project changes it: emptied, built on, retextured ---
  function setStage(project, version) {
    if (!baseGround) return;
    blank = Boolean(project.blank);
    plainView = Boolean(project.plain);
    if (mapStage) mapStage.group.visible = !blank;
    painted.visible = !blank;
    // An emptied stage keeps the open sea, not its canals, falls and shore foam.
    if (seaStage) {
      seaStage.open ??= openSea(seaStage.built.meshes);
      // a plain level has none at all
      seaStage.group.children.forEach((mesh, i) => { mesh.visible = !project.plain && (!blank || i === seaStage.open); });
    }
    if (overlay) overlay.mesh.visible = overlayOn && !blank;
    const key = JSON.stringify([blank, plainView, project.pieces]);
    if (key !== stageKey) { stageKey = key; rebuildGround(project.pieces); }
    showWires(project.wires || []);
    if (version !== paintedVersion) { paintedVersion = version; showTexturePaint(project.texturePaint); }
  }

  // Hanging wires: sagging lines between their ends, as the game draws them.
  const wireGroup = new THREE.Group();
  scene.add(wireGroup);
  let wiresKey = '';
  function showWires(wires) {
    const key = JSON.stringify(wires);
    if (key === wiresKey) return;
    wiresKey = key;
    wireGroup.children.forEach(line => line.geometry.dispose());
    wireGroup.clear();
    const material = new THREE.LineBasicMaterial({ color: 0x2a2a2a });
    for (const { a, b } of wires) {
      const points = [];
      for (let i = 0; i <= 16; i++) {
        const t = i / 16, sag = 60 * Math.sin(Math.PI * t);
        points.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag, a[2] + (b[2] - a[2]) * t));
      }
      wireGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material));
    }
  }

  // Ground to walk and place on: the stage's (unless emptied) and the pieces'.
  let groundToken = 0;
  async function rebuildGround(pieces) {
    const token = ++groundToken;
    const extra = [], codes = [];
    const codeOf = id => { const surface = surfaces.find(s => s.id === id) || surfaces[0]; return surface.type * 256 + surface.sound; };
    for (const piece of pieces) {
      if (piece.kind === 'prefab' || piece.kind === 'model') {
        if (piece.kind === 'model' && piece.solid === false) continue;
        const model = await modelFor((piece.kind === 'model' ? `usermodel|${piece.ref}${Number.isInteger(piece.group) ? `|g${piece.group}` : ''}` : piece.ref));
        if (token !== groundToken) return;
        const ground = model?.ground;
        if (!ground) continue;
        const yaw = (piece.yaw || 0) * DEG, c = Math.cos(yaw), s = Math.sin(yaw), [px, py, pz] = piece.position, k = piece.kind === 'model' ? piece.scale || 1 : 1;
        for (let i = 0; i < ground.position.length; i += 3) {
          const x = ground.position[i] * k, y = ground.position[i + 1] * k, z = ground.position[i + 2] * k;
          extra.push(px + x * c + z * s, py + y, pz - x * s + z * c);
        }
        if (piece.kind === 'model') {
          const code = codeOf(piece.ground || 'stone'), stone = codeOf('stone'), g = ground.position;
          for (let t = 0; t < g.length; t += 9) {
            const e1 = [g[t + 3] - g[t], g[t + 4] - g[t + 1], g[t + 5] - g[t + 2]], e2 = [g[t + 6] - g[t], g[t + 7] - g[t + 1], g[t + 8] - g[t + 2]];
            const ny = e1[2] * e2[0] - e1[0] * e2[2], l = Math.hypot(e1[1] * e2[2] - e1[2] * e2[1], ny, e1[0] * e2[1] - e1[1] * e2[0]) || 1;
            codes.push(BUILD.isFloor([0, ny / l, 0]) ? code : stone);
          }
        } else codes.push(...ground.codes);
        continue;
      }
      if (!BUILD.solid(piece)) continue;
      const floorCode = codeOf(piece.ground || paletteById(piece.textures.top)?.ground || 'stone'), stone = codeOf('stone');
      for (const face of BUILD.faces(piece)) {
        for (const p of face.p) extra.push(...p);
        codes.push(BUILD.isFloor(face.n) ? floorCode : stone);
      }
    }
    // An emptied stage keeps its sea (surface, floor and the plane that ends a fall), not to paint.
    if (blank) {
      for (let t = 0; t < baseGround.codes.length; t++) {
        if (!(plainView ? [0x0800] : [0x0102, 0x0700, 0x0800]).includes(Math.floor(baseGround.codes[t] / 256) & 0x1fff)) continue;
        for (let k = 0; k < 9; k++) extra.push(baseGround.position[t * 9 + k]);
        codes.push(baseGround.codes[t]);
      }
    }
    const base = blank ? { position: new Float32Array(0), codes: new Uint32Array(0) } : baseGround;
    const position = new Float32Array(base.position.length + extra.length);
    position.set(base.position);
    position.set(extra, base.position.length);
    const allCodes = new Uint32Array(base.codes.length + codes.length);
    allCodes.set(base.codes);
    allCodes.set(codes, base.codes.length);
    collision = prepareCollision({ position, codes: allCodes, ground: baseGround.ground });
    collision.baseCount = base.codes.length;
  }

  // Retextured faces: taken out of the stage's own meshes and drawn again
  // with their new texture, laid over the world as the export lays it.
  function showTexturePaint(paint) {
    painted.clear();
    if (!mapStage) return;
    const byMaterial = new Map();
    for (const [key, id] of Object.entries(paint || {})) {
      const [material, face] = key.split(':').map(Number);
      if (!byMaterial.has(material)) byMaterial.set(material, new Map());
      byMaterial.get(material).set(face, id);
    }
    const byTexture = new Map();  // palette id -> [{ mesh, face }]
    mapStage.built.parts.forEach((part, i) => {
      const mesh = mapStage.built.meshes[i], faces = byMaterial.get(mesh.material);
      if (!faces) { part.geometry.setIndex(mapStage.original[i]); return; }
      const source = mapStage.original[i].array, kept = [];
      for (let f = 0; f < source.length / 3; f++) {
        const id = faces.get(f);
        if (id) { if (!byTexture.has(id)) byTexture.set(id, []); byTexture.get(id).push({ mesh, face: f }); }
        else kept.push(source[f * 3], source[f * 3 + 1], source[f * 3 + 2]);
      }
      part.geometry.setIndex(new THREE.BufferAttribute(Uint32Array.from(kept), 1));
    });
    for (const [id, list] of byTexture) {
      const tile = paletteById(id)?.tile || 800;
      const n = list.length * 3, position = new Float32Array(n * 3), normal = new Float32Array(n * 3), uv = new Float32Array(n * 2), clr = new Float32Array(n * 4);
      list.forEach(({ mesh, face }, k) => {
        const corners = [0, 1, 2].map(c => mesh.index[face * 3 + c]);
        const P = corners.map(v => [mesh.position[v * 3], mesh.position[v * 3 + 1], mesh.position[v * 3 + 2]]);
        const e1 = P[1].map((v, c) => v - P[0][c]), e2 = P[2].map((v, c) => v - P[0][c]);
        const fn = new THREE.Vector3(e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]).normalize().toArray();
        corners.forEach((v, c) => {
          const o = k * 3 + c;
          position.set(P[c], o * 3);
          normal.set([mesh.normal[v * 3], mesh.normal[v * 3 + 1], mesh.normal[v * 3 + 2]], o * 3);
          uv.set(BUILD.planarUv(P[c], fn, tile), o * 2);
          clr.set(mesh.color ? [mesh.color[v * 4], mesh.color[v * 4 + 1], mesh.color[v * 4 + 2], 1] : [1, 1, 1, 1], o * 4);
        });
      });
      painted.add(texturedMesh(id, { position, normal, uv, clr }));
    }
  }

  // The sea model's mesh that spreads furthest: the open water.
  function openSea(meshes) {
    let best = -1, area = -1;
    meshes.forEach((mesh, i) => {
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
      for (let k = 0; k < mesh.position.length; k += 3) { x0 = Math.min(x0, mesh.position[k]); x1 = Math.max(x1, mesh.position[k]); z0 = Math.min(z0, mesh.position[k + 2]); z1 = Math.max(z1, mesh.position[k + 2]); }
      if ((x1 - x0) * (z1 - z0) > area) { area = (x1 - x0) * (z1 - z0); best = i; }
    });
    return best;
  }

  // A mesh drawn with a palette texture's own material, once it has loaded.
  const pending = new THREE.MeshLambertMaterial({ color: 0xcccccc });
  function texturedMesh(id, { position, normal, uv, clr }) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('uv1', new THREE.BufferAttribute(uv, 2));
    geometry.setAttribute('clr', new THREE.BufferAttribute(clr, 4));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, pending);
    if (id) modelFor(`palette|${id}`).then(model => { const material = model?.parts[0]?.material; if (material) mesh.material = material; });
    return mesh;
  }

  // A built piece's meshes, one per texture, in world space.
  function pieceMeshes(piece) {
    const group = new THREE.Group(), byTexture = new Map();
    for (const face of BUILD.faces(piece, fitOf)) {
      if (!byTexture.has(face.texture)) byTexture.set(face.texture, []);
      byTexture.get(face.texture).push(face);
    }
    for (const [id, faces] of byTexture) {
      const entry = paletteById(id), tile = entry?.tile || 800, base = entry?.base || [235, 238, 242];
      const n = faces.length * 3, position = new Float32Array(n * 3), normal = new Float32Array(n * 3), uv = new Float32Array(n * 2), clr = new Float32Array(n * 4);
      faces.forEach((face, k) => {
        const light = BUILD.shade(face.n, base).map(v => v / 255);
        light[3] = 1;
        face.p.forEach((p, c) => {
          const o = k * 3 + c;
          position.set(p, o * 3);
          normal.set(face.n, o * 3);
          uv.set(face.uv ? face.uv[c] : BUILD.planarUv(p, face.n, tile), o * 2);
          clr.set(light, o * 4);
        });
      });
      group.add(texturedMesh(id, { position, normal, uv, clr }));
    }
    return group;
  }

  // --- Objects ---
  const nodes = new Map();  // object id -> { root, ref, transformKey }
  const selectionBox = new THREE.Box3Helper(new THREE.Box3(), 0xffd64a);
  let groupIds = [];
  const groupBoxes = [];
  selectionBox.visible = false;
  scene.add(selectionBox);
  let selectedId = null;
  // Arrows and a ring on the selected object, to move and turn it.
  const gizmo = createGizmo(camera, canvas);
  scene.add(gizmo.group);
  const readout = $('world-gizmo-readout');
  function showReadout(text, event) {
    readout.hidden = !text;
    if (!text) return;
    readout.textContent = text;
    const rect = canvas.getBoundingClientRect();
    readout.style.left = `${event.clientX - rect.left + 16}px`;
    readout.style.top = `${event.clientY - rect.top + 18}px`;
  }

  // Built pieces are drawn where they are (their textures laid over the
  // world), so they're made again when they move or change.
  const builtPiece = object => object.piece && !MODEL_PIECES.has(object.piece.kind);
  const pieceRef = piece => `piece:${JSON.stringify([piece.kind, piece.size, piece.textures, piece.position, piece.yaw, paletteVersion])}`;
  function dropEntry(entry) {
    things.remove(entry.root);
    release(entry.root);
    if (entry.built) entry.root.traverse(child => child.geometry?.dispose());
  }
  function syncObjects(list, selection, more = []) {
    const keep = new Set();
    for (const object of list) {
      if (!object.transform) continue;
      keep.add(object.id);
      let entry = nodes.get(object.id);
      const ref = builtPiece(object) ? pieceRef(object.piece) : object.model || null;
      if (!entry || entry.ref !== ref) {
        if (entry) dropEntry(entry);
        entry = { root: new THREE.Group(), ref, ready: false, type: object.type, built: builtPiece(object) };
        entry.root.userData.id = object.id;
        things.add(entry.root);
        nodes.set(object.id, entry);
        if (entry.built) { entry.root.add(pieceMeshes(object.piece)); entry.ready = true; }
        else {
          const placeholder = marker(object.category);
          entry.root.add(placeholder);
          modelFor(entry.ref).then(model => {
            if (!model || nodes.get(object.id) !== entry) return;
            entry.root.remove(placeholder);
            entry.root.add(instance(model));
            entry.ready = true;
            if (selectedId === object.id) updateSelectionBox();
          });
        }
      }
      if (!entry.built) applyTransform(entry.root, object.transform);
    }
    for (const [id, entry] of nodes) if (!keep.has(id)) { dropEntry(entry); nodes.delete(id); }
    selectedId = selection;
    groupIds = more.filter(id => nodes.has(id));
    updateSelectionBox();
  }
  function applyTransform(root, t) {
    root.position.set(t.position[0], t.position[1], t.position[2]);
    root.rotation.set(t.rotation[0] * DEG, t.rotation[1] * DEG, t.rotation[2] * DEG, 'ZYX');
    root.scale.set(t.scale[0] || 1, t.scale[1] || 1, t.scale[2] || 1);
  }
  function updateSelectionBox() {
    const entry = selectedId && nodes.get(selectedId);
    selectionBox.visible = Boolean(entry);
    if (entry) { entry.root.updateMatrixWorld(true); selectionBox.box.setFromObject(entry.root); selectionBox.box.expandByScalar(15); }
    // the rest of a group: a box each, paler
    while (groupBoxes.length < groupIds.length) { const b = new THREE.Box3Helper(new THREE.Box3(), 0xffe9a0); scene.add(b); groupBoxes.push(b); }
    groupBoxes.forEach((b, i) => {
      const e = i < groupIds.length && nodes.get(groupIds[i]);
      b.visible = Boolean(e);
      if (e) { e.root.updateMatrixWorld(true); b.box.setFromObject(e.root); b.box.expandByScalar(10); }
    });
    syncGizmo();
  }
  // The arrows show on the selection while selecting, not with other tools.
  function syncGizmo() {
    const object = selectedId && nodes.has(selectedId) && tool === 'select' && !walker ? objectById(selectedId) : null;
    if (object?.transform) gizmo.attach(object.transform.position);
    else if (gizmo.visible) gizmo.detach();
  }

  // --- Ghost (the thing being placed) and preview ---
  let ghost = null, ghostItem = null;
  const brushRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false, side: THREE.DoubleSide }));
  brushRing.rotation.x = -Math.PI / 2;
  brushRing.renderOrder = 5;
  brushRing.visible = false;
  scene.add(brushRing);
  let brushRadius = brush.radius;

  function setGhost(item) {
    if (ghost) { scene.remove(ghost); release(ghost); }
    ghost = null;
    ghostItem = item;
    if (!item) return;
    ghost = new THREE.Group();
    ghost.visible = false;
    const placeholder = marker(item.category);
    ghost.add(placeholder);
    scene.add(ghost);
    modelFor(item.model).then(model => {
      if (!model || ghostItem !== item) return;
      ghost.remove(placeholder);
      const copy = instance(model);
      copy.traverse(child => {
        if (!child.isMesh || child.isReflector) return;
        child.material = child.material.clone();
        child.material.transparent = true;
        if (child.material.uniforms?.opacity) child.material.uniforms.opacity.value = 0.6;
        else child.material.opacity = 0.6;
      });
      ghost.add(copy);
    });
  }

  // The piece the Build tool puts down, following the pointer.
  let buildGhost = null, buildGhostKey = '';
  function setBuildGhost(spec) {
    const key = spec ? JSON.stringify(spec) : '';
    if (key === buildGhostKey) return;
    buildGhostKey = key;
    if (buildGhost) { scene.remove(buildGhost); buildGhost.traverse(child => child.geometry?.dispose()); }
    buildGhost = null;
    if (!spec) return;
    buildGhost = pieceMeshes({ ...spec, position: [0, 0, 0], yaw: 0 });
    buildGhost.visible = false;
    scene.add(buildGhost);
  }
  const snap = v => Math.round(v / 50) * 50;

  // The box dragged over the stage to copy part of it.
  let copyBox = null;
  const copyHelper = new THREE.Box3Helper(new THREE.Box3(), 0x5ad1ff);
  copyHelper.visible = false;
  scene.add(copyHelper);
  function endCopy() { copyBox = null; copyHelper.visible = false; }
  function showCopyBox() {
    const { from, to } = copyBox;
    copyHelper.box.min.set(Math.min(from.x, to.x), Math.min(from.y, to.y) - 50, Math.min(from.z, to.z));
    copyHelper.box.max.set(Math.max(from.x, to.x), Math.max(from.y, to.y) + 3000, Math.max(from.z, to.z));
    copyHelper.visible = true;
  }

  const previewCanvas = $('world-preview-canvas');
  let previewRenderer = null, previewScene = null, previewCamera = null, previewRoot = null, previewToken = 0;
  function preview(item) {
    const token = ++previewToken;
    if (!previewRenderer) {
      previewRenderer = new THREE.WebGLRenderer({ canvas: previewCanvas, antialias: true, alpha: true });
      previewRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      previewRenderer.outputColorSpace = THREE.SRGBColorSpace;
      previewScene = new THREE.Scene();
      // A sky for mirrors to show, the colour of the panel behind the preview.
      previewScene.background = new THREE.Color(0xdbe9ee);
      previewScene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a66, 2.4));
      const light = new THREE.DirectionalLight(0xffffff, 1.4);
      light.position.set(1, 2, 1.5);
      previewScene.add(light);
      previewCamera = new THREE.PerspectiveCamera(35, 1, 1, 200000);
    }
    if (previewRoot) previewScene.remove(previewRoot);
    previewRoot = marker(item.category);
    previewScene.add(previewRoot);
    fitPreview(new THREE.Box3().setFromObject(previewRoot));
    const show = (root, box) => {
      previewScene.remove(previewRoot);
      previewRoot?.traverse(child => { if (child.userData.ownMaterial) child.material.dispose(); });
      release(previewRoot);
      previewRoot = root;
      previewScene.add(previewRoot);
      fitPreview(box);
    };
    if (item.kind && BUILD.KIND[item.kind]) { const root = pieceMeshes({ ...item, position: [0, 0, 0], yaw: 0 }); show(root, new THREE.Box3().setFromObject(root)); return; }
    modelFor(item.model).then(model => {
      if (!model || token !== previewToken) return;
      // Seen from all round: flat things (signs, paintings) from behind too.
      const root = instance(model);
      root.traverse(child => { if (child.isMesh && !child.isReflector) { child.material = child.material.clone(); child.material.side = THREE.DoubleSide; child.userData.ownMaterial = true; } });
      show(root, model.solid || model.bounds);
    });
  }
  let previewRadius = 300, previewCenter = new THREE.Vector3(), previewHeight = 0.9;
  function fitPreview(box) {
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    previewRadius = Math.max(sphere.radius, 30);
    previewCenter.copy(sphere.center);
    // Flat things (a silhouette, a mat) are seen from higher up.
    const size = box.getSize(new THREE.Vector3());
    previewHeight = size.y < 0.15 * Math.max(size.x, size.z) ? 2.4 : 0.9;
  }

  // --- Camera ---
  const look = { yaw: -Math.PI * 0.75, pitch: -0.35 };
  const keys = new Set();
  let speedBoost = 1;
  // Opens on Mario's start, from behind him and high enough to see around.
  function frame(start) {
    const p = start?.position || [0, 0, 0], yaw = (start?.rotation?.[1] || 0) * DEG;
    const back = new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw));
    camera.position.set(p[0], p[1], p[2]).addScaledVector(back, 2600).add(new THREE.Vector3(0, 1700, 0));
    lookAt(new THREE.Vector3(p[0], p[1] + 200, p[2]).addScaledVector(back, -1200));
  }
  // A picture of the stage as the camera sees it (or from Mario's start, as the editor opens on it),
  // 480 by 270, as a PNG data URL: the canvas drawn again at once and its middle cut out, 16 by 9.
  function snapshot(start = null) {
    const keep = { position: camera.position.clone(), yaw: look.yaw, pitch: look.pitch }, gizmoShown = gizmo.group.visible;
    if (start) frame(start);
    camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    gizmo.group.visible = false;
    renderer.render(scene, camera);
    const w = canvas.width, h = canvas.height, cw = Math.min(w, h * 16 / 9), ch = cw * 9 / 16;
    const out = document.createElement('canvas');
    out.width = 480, out.height = 270;
    out.getContext('2d').drawImage(canvas, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, 480, 270);
    gizmo.group.visible = gizmoShown;
    camera.position.copy(keep.position), look.yaw = keep.yaw, look.pitch = keep.pitch;
    camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ');
    return out.toDataURL('image/png');
  }
  function lookAt(target) {
    const d = new THREE.Vector3().subVectors(target, camera.position);
    look.yaw = Math.atan2(-d.x, -d.z);
    look.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
  }
  function focus(object) {
    const entry = nodes.get(object.id);
    const box = entry ? new THREE.Box3().setFromObject(entry.root) : new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...object.transform.position), new THREE.Vector3(200, 200, 200));
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const distance = Math.max(sphere.radius * 2.6, 600);
    // From the nearest diagonal, so the move arrows all point out to the side.
    const yaw = Math.round((look.yaw - Math.PI / 4) / (Math.PI / 2)) * (Math.PI / 2) + Math.PI / 4;
    const direction = new THREE.Vector3(Math.sin(yaw), 0.55, Math.cos(yaw)).normalize();
    camera.position.copy(sphere.center).addScaledVector(direction, distance);
    lookAt(sphere.center);
  }

  // --- Walking ---
  let walker = null, marioModel = null;
  const WALK = { speed: 1000, run: 1600, gravity: 3600, jump: 1500, radius: 50, height: 160, step: 70 };
  async function walk(from) {
    const start = from ? [...from] : [...(marioStart()?.position || [0, 0, 0])];
    const ground = groundBelow(start, 600);
    if (ground != null) start[1] = ground;
    walker = { position: new THREE.Vector3(...start), velocity: new THREE.Vector3(), grounded: false, yaw: look.yaw, camYaw: look.yaw, camPitch: -0.25, distance: 650, body: new THREE.Group(), anim: 0 };
    scene.add(walker.body);
    // One Mario at a time: the start point's stand-in steps aside.
    for (const entry of nodes.values()) if (entry.type === 'Mario') entry.root.visible = false;
    const mine = walker;
    marioModel ||= modelFor(level.mario);
    const model = await marioModel;
    if (walker !== mine) return;
    walker.body.add(model ? instance(model) : marker('npcs'));
    canvas.focus();
  }
  function stopWalk() {
    if (!walker) return;
    scene.remove(walker.body);
    for (const entry of nodes.values()) entry.root.visible = true;
    // The editor camera picks up where the walk's camera was, still facing Mario.
    lookAt(walker.position.clone().add(new THREE.Vector3(0, 140, 0)));
    walker = null;
  }
  function stepWalk(dt) {
    const w = walker;
    const forward = new THREE.Vector3(-Math.sin(w.camYaw), 0, -Math.cos(w.camYaw)), right = new THREE.Vector3(-forward.z, 0, forward.x);
    const move = new THREE.Vector3();
    if (keys.has('w') || keys.has('arrowup')) move.add(forward);
    if (keys.has('s') || keys.has('arrowdown')) move.sub(forward);
    if (keys.has('d') || keys.has('arrowright')) move.add(right);
    if (keys.has('a') || keys.has('arrowleft')) move.sub(right);
    const pad = navigator.getGamepads?.().find(Boolean);
    if (pad) {
      const dead = v => Math.abs(v) < 0.18 ? 0 : v;
      move.addScaledVector(right, dead(pad.axes[0])).addScaledVector(forward, -dead(pad.axes[1]));
      w.camYaw -= dead(pad.axes[2] ?? 0) * dt * 2.6;
      w.camPitch = Math.max(-1.2, Math.min(0.5, w.camPitch - dead(pad.axes[3] ?? 0) * dt * 1.6));
      if (pad.buttons[0]?.pressed && w.grounded) { w.velocity.y = WALK.jump; w.grounded = false; }
    }
    const length = Math.min(move.length(), 1);
    const speed = keys.has('shift') ? WALK.run : WALK.speed;
    if (length > 0.01) {
      move.normalize();
      w.yaw = Math.atan2(move.x, move.z);
      const delta = move.clone().multiplyScalar(speed * length * dt);
      slide(w.position, delta);
      w.anim += dt * speed * length / 90;
    }
    if (keys.has(' ') && w.grounded) { w.velocity.y = WALK.jump; w.grounded = false; }
    w.velocity.y -= WALK.gravity * dt;
    w.velocity.y = Math.max(w.velocity.y, -6000);
    const nextY = w.position.y + w.velocity.y * dt;
    const floor = raycastCollision(new THREE.Vector3(w.position.x, w.position.y + WALK.step, w.position.z), new THREE.Vector3(0, -1, 0), WALK.step + Math.max(0, -w.velocity.y * dt) + 4, true);
    if (floor && w.velocity.y <= 0 && nextY <= floor.point.y + 1) {
      w.position.y = floor.point.y;
      w.velocity.y = 0;
      w.grounded = true;
    } else {
      // Heads bump ceilings.
      if (w.velocity.y > 0) {
        const ceiling = raycastCollision(new THREE.Vector3(w.position.x, w.position.y + WALK.height * 0.5, w.position.z), new THREE.Vector3(0, 1, 0), WALK.height * 0.5 + w.velocity.y * dt);
        if (ceiling) w.velocity.y = 0;
      }
      w.position.y += w.velocity.y * dt;
      w.grounded = false;
    }
    // Fell out of the world: back to the start.
    if (w.position.y < (collision?.ground ?? -20000) - 5000) {
      w.position.set(...(marioStart()?.position || [0, 0, 0]));
      w.velocity.set(0, 0, 0);
    }
    w.body.position.copy(w.position);
    w.body.rotation.set(0, w.yaw, 0);
    w.body.position.y += w.grounded && length > 0.01 ? Math.abs(Math.sin(w.anim)) * 12 : 0;
    // A camera that follows from behind and keeps out of walls.
    const target = w.position.clone().add(new THREE.Vector3(0, 140, 0));
    const offset = new THREE.Vector3(Math.sin(w.camYaw) * Math.cos(w.camPitch), -Math.sin(w.camPitch), Math.cos(w.camYaw) * Math.cos(w.camPitch));
    const block = raycastCollision(target, offset, w.distance);
    const distance = block ? Math.max(120, block.distance - 40) : w.distance;
    camera.position.copy(target).addScaledVector(offset, distance);
    camera.lookAt(target);
  }
  // Moves along the ground, sliding along walls rather than through them.
  function slide(position, delta) {
    for (let pass = 0; pass < 3 && delta.lengthSq() > 0.0001; pass++) {
      const length = delta.length(), direction = delta.clone().divideScalar(length);
      let hit = null;
      for (const height of [WALK.step + 10, WALK.height * 0.5, WALK.height - 10]) {
        const h = raycastCollision(new THREE.Vector3(position.x, position.y + height, position.z), direction, length + WALK.radius);
        if (h && Math.abs(h.normal.y) < 0.6 && (!hit || h.distance < hit.distance)) hit = h;
      }
      if (!hit) { position.add(delta); return; }
      const allowed = Math.max(0, hit.distance - WALK.radius);
      position.addScaledVector(direction, allowed);
      const rest = delta.clone().multiplyScalar(1 - allowed / length);
      const normal = new THREE.Vector3(hit.normal.x, 0, hit.normal.z).normalize();
      delta = rest.sub(normal.multiplyScalar(rest.dot(normal)));
    }
  }

  // --- Input ---
  const pointer = new THREE.Vector2(), raycaster = new THREE.Raycaster();
  let drag = null, painting = null, hover = null;
  function rayFrom(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }
  function pickObject(ray) {
    raycaster.ray.copy(ray);
    const hits = raycaster.intersectObjects(things.children, true);
    for (const hit of hits) {
      let node = hit.object;
      while (node && node.userData.id === undefined) node = node.parent;
      if (node) return { id: node.userData.id, distance: hit.distance };
    }
    return null;
  }
  function surfacePoint(ray) {
    const hit = raycastCollision(ray.origin, ray.direction);
    if (hit) return hit;
    // Off the stage: the ground plane at the stage's start height.
    const y = level.start?.position?.[1] ?? 0;
    if (Math.abs(ray.direction.y) < 1e-4) return null;
    const d = (y - ray.origin.y) / ray.direction.y;
    return d > 0 ? { point: ray.origin.clone().addScaledVector(ray.direction, d), normal: new THREE.Vector3(0, 1, 0) } : null;
  }

  canvas.addEventListener('contextmenu', event => event.preventDefault());
  canvas.addEventListener('pointerdown', event => {
    canvas.focus();
    if (busy || !collision) return;  // a stage is still loading
    canvas.setPointerCapture(event.pointerId);
    if (event.button === 2 || event.button === 1 || tool === 'walk') { drag = { kind: 'look', x: event.clientX, y: event.clientY, pan: event.button === 1 }; return; }
    if (event.button !== 0) return;
    const ray = rayFrom(event);
    if (tool === 'build') {
      const hit = surfacePoint(ray);
      if (!hit) return;
      const spec = buildPieceSpec();
      const piece = { uid: uid(), ...spec, size: [...spec.size], position: [snap(hit.point.x), Math.round(hit.point.y), snap(hit.point.z)], yaw: ghostYaw };
      change('Build', () => { project.pieces.push(piece); selected = piece.uid; group = []; });
      return;
    }
    if (tool === 'copy') {
      const hit = surfacePoint(ray);
      if (hit) { copyBox = { from: hit.point.clone(), to: hit.point.clone() }; showCopyBox(); }
      return;
    }
    if (tool === 'place' && placing?.flyIn) {
      const hit = surfacePoint(ray);
      if (!hit) return;
      const k = placing.flyIn, at = [hit.point.x, hit.point.y + 300, hit.point.z].map(v => Math.round(v));
      change('Place', () => { project.flyIn = { ...project.flyIn, [k]: at }; selected = `flyin-${k}`; group = []; });
      if (!event.shiftKey) afterPlacing();
      return;
    }
    if (tool === 'place' && placing?.piece === 'model') {
      const hit = surfacePoint(ray);
      if (!hit) return;
      const piece = { uid: uid(), kind: 'model', ref: placing.userModel, ...Number.isInteger(placing.group) ? { group: placing.group } : {}, label: '', position: [Math.round(hit.point.x), Math.round(hit.point.y), Math.round(hit.point.z)], yaw: ghostYaw, scale: 1, solid: true, ground: 'stone' };
      change('Place', () => { project.pieces.push(piece); selected = piece.uid; group = []; });
      if (!event.shiftKey) afterPlacing();
      return;
    }
    if (tool === 'place' && placing?.piece) {
      const hit = surfacePoint(ray);
      if (!hit) return;
      const piece = { uid: uid(), kind: 'prefab', ref: placing.model, label: placing.label, position: [Math.round(hit.point.x), Math.round(hit.point.y), Math.round(hit.point.z)], yaw: ghostYaw };
      change('Place', () => { project.pieces.push(piece); selected = piece.uid; group = []; });
      if (!event.shiftKey) afterPlacing();
      return;
    }
    if (tool === 'place' && placing) {
      const hit = surfacePoint(ray);
      if (!hit) return;
      const item = placing;
      const object = { uid: uid(), key: item.key, source: item.source, type: item.type, variant: item.variant, label: item.label, category: item.category, model: item.model, note: item.note,
        transform: { position: [hit.point.x, hit.point.y, hit.point.z].map(v => Math.round(v)), rotation: [0, ghostYaw, 0], scale: [...(item.scale || [1, 1, 1])] } };
      change('Place', () => { project.added.push(object); selected = object.uid; group = []; });
      if (!event.shiftKey) afterPlacing();
      return;
    }
    if (tool === 'paint') {
      painting = { before: JSON.stringify(project), changed: false };
      paintMode === 'texture' ? paintTextureAt(ray) : paintAt(ray);
      return;
    }
    const handle = tool === 'select' && selected ? gizmo.hit(ray) : null;
    const target = handle && objectById(selected);
    if (target) {
      drag = { kind: 'gizmo', id: target.id, start: cloneTransform(target.transform), groupStart: groupStarts(target.id), state: gizmo.begin(handle, ray, target.transform), moved: false, before: JSON.stringify(project) };
      canvas.style.cursor = 'grabbing';
      return;
    }
    const picked = pickObject(ray);
    if ((event.ctrlKey || event.metaKey) && picked && selected) { // Ctrl+click: added to the selection, or taken out
      const ids = selectedIds();
      const next = ids.includes(picked.id) ? ids.filter(id => id !== picked.id) : [...ids, picked.id];
      selected = next[0] || null, group = next.slice(1);
      syncHelp(), syncScene(), renderOutline(), renderInspector();
      return;
    }
    const prior = selectedIds();
    select(picked ? picked.id : null, picked && selectedIds().includes(picked.id));
    if (!picked) { // empty space: held half a second, a box drawn by dragging selects what is in it (Shift: added to it)
      drag = { kind: 'boxwait', x: event.clientX, y: event.clientY, at: performance.now(), add: event.shiftKey, prior };
      return;
    }
    if (picked) {
      const object = objectById(picked.id);
      const hit = surfacePoint(ray);
      drag = { kind: 'move', id: picked.id, start: cloneTransform(object.transform), groupStart: groupStarts(picked.id), grab: hit ? hit.point.clone().sub(new THREE.Vector3(...object.transform.position)) : new THREE.Vector3(), moved: false, startY: event.clientY, vertical: event.shiftKey, before: JSON.stringify(project) };
    }
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.kind === 'boxwait' && performance.now() - drag.at >= 500) drag.kind = 'box';
    if (drag?.kind === 'box') { drawSelectBox(drag, event); return; }
    if (drag?.kind === 'boxwait') return;
    if (drag?.kind === 'look') {
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      drag.x = event.clientX; drag.y = event.clientY;
      if (walker) { walker.camYaw -= dx * 0.006; walker.camPitch = Math.max(-1.2, Math.min(0.5, walker.camPitch - dy * 0.005)); return; }
      if (drag.pan) {
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
        camera.position.addScaledVector(right, -dx * 6).addScaledVector(up, dy * 6);
        return;
      }
      look.yaw -= dx * 0.004;
      look.pitch = Math.max(-1.55, Math.min(1.55, look.pitch - dy * 0.004));
      return;
    }
    if (drag?.kind === 'gizmo') {
      const result = gizmo.drag(drag.state, rayFrom(event), { snap: event.ctrlKey || event.metaKey });
      if (!result) return;
      drag.moved = true;
      setTransform(drag.id, result.transform);
      moveGroup(drag, result.transform);
      syncScene();
      renderInspector();
      showReadout(`${result.text}${event.ctrlKey || event.metaKey ? '' : '  ·  Ctrl snaps'}`, event);
      return;
    }
    if (!drag && tool === 'select') {
      const handle = gizmo.hit(rayFrom(event));
      gizmo.hover(handle);
      canvas.style.cursor = handle ? 'grab' : '';
      showReadout(gizmo.tip(handle), event);
      if (handle) return;
    }
    if (drag?.kind === 'move') {
      const object = objectById(drag.id);
      if (!object) return;
      const t = cloneTransform(drag.start);
      if (drag.vertical) t.position[1] = drag.start.position[1] + (drag.startY - event.clientY) * 4;
      else {
        const hit = surfacePoint(rayFrom(event));
        if (!hit) return;
        t.position = [hit.point.x - drag.grab.x, hit.point.y, hit.point.z - drag.grab.z].map(v => Math.round(v));
      }
      drag.moved = true;
      setTransform(drag.id, t);
      moveGroup(drag, t);
      syncScene();
      renderInspector();
      return;
    }
    if (tool === 'build' && buildGhost) {
      const hit = surfacePoint(rayFrom(event));
      buildGhost.visible = Boolean(hit);
      if (hit) { buildGhost.position.set(snap(hit.point.x), hit.point.y, snap(hit.point.z)); buildGhost.rotation.set(0, ghostYaw * DEG, 0); }
      return;
    }
    if (tool === 'copy' && copyBox) {
      const hit = surfacePoint(rayFrom(event));
      if (hit) { copyBox.to.copy(hit.point); showCopyBox(); }
      return;
    }
    if (tool === 'place' && ghost) {
      const hit = surfacePoint(rayFrom(event));
      ghost.visible = Boolean(hit);
      if (hit) { ghost.position.copy(hit.point); ghost.rotation.set(0, ghostYaw * DEG, 0); ghost.scale.set(...(ghostItem.scale || [1, 1, 1])); }
      return;
    }
    if (tool === 'paint') {
      const hit = raycastCollision(rayFrom(event).origin, raycaster.ray.direction);
      brushRing.visible = Boolean(hit);
      if (hit) { brushRing.position.copy(hit.point).add(new THREE.Vector3(0, 6, 0)); brushRing.scale.setScalar(brushRadius); }
      if (painting) paintMode === 'texture' ? paintTextureAt(raycaster.ray) : paintAt(raycaster.ray);
    }
  });
  const endPointer = event => {
    if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (tool === 'copy' && copyBox) {
      const { from, to } = copyBox;
      const box = [Math.min(from.x, to.x), Math.min(from.z, to.z), Math.max(from.x, to.x), Math.max(from.z, to.z)].map(Math.round);
      endCopy();
      if (box[2] - box[0] >= 150 && box[3] - box[1] >= 150) startPlacing(copiedItem(box));
      else flash('Drag a bigger box over what you want to copy.', true);
    }
    if (drag?.kind === 'box') finishSelectBox(drag, event);
    if (drag?.kind === 'gizmo') { gizmo.end(); canvas.style.cursor = ''; showReadout(''); }
    if ((drag?.kind === 'move' || drag?.kind === 'gizmo') && drag.moved) {
      undoStack.push(drag.before);
      redoStack = [];
      dirty = true;
      renderOutline();
      syncButtons();
    }
    if (painting?.changed) {
      undoStack.push(painting.before);
      redoStack = [];
      dirty = true;
      renderInspector();
      syncButtons();
    }
    drag = null;
    painting = null;
  };
  // Drag select: the box shown over the view while drawn, then everything whose middle is inside it selected
  let selectBox = null;
  function drawSelectBox(d, event) {
    d.ex = event.clientX, d.ey = event.clientY;
    if (!selectBox) {
      selectBox = document.createElement('div');
      selectBox.className = 'world-select-box';
      document.body.appendChild(selectBox);
    }
    Object.assign(selectBox.style, { left: `${Math.min(d.x, d.ex)}px`, top: `${Math.min(d.y, d.ey)}px`, width: `${Math.abs(d.ex - d.x)}px`, height: `${Math.abs(d.ey - d.y)}px`, display: '' });
  }
  function finishSelectBox(d, event) {
    if (selectBox) selectBox.style.display = 'none';
    const r = canvas.getBoundingClientRect();
    const x0 = Math.min(d.x, event.clientX), x1 = Math.max(d.x, event.clientX), y0 = Math.min(d.y, event.clientY), y1 = Math.max(d.y, event.clientY);
    if (x1 - x0 < 4 && y1 - y0 < 4) return;
    const inside = objects().filter(object => object.transform && !isStart(object) && shownInEditor(object)).filter(object => {
      const v = new THREE.Vector3(...object.transform.position).project(camera);
      if (v.z > 1 || v.z < -1) return false; // behind the camera
      const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
      return sx >= x0 && sx <= x1 && sy >= y0 && sy <= y1;
    }).map(object => object.id);
    const ids = d.add ? [...new Set([...d.prior, ...inside])] : inside;
    selected = ids[0] || null, group = ids.slice(1);
    syncHelp(), syncScene(), renderOutline(), renderInspector();
    if (inside.length) flash(`${ids.length} selected: move, delete, copy or duplicate them together.`);
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', () => { if (!drag) { gizmo.hover(null); showReadout(''); } brushRing.visible = false; if (ghost) ghost.visible = false; if (buildGhost) buildGhost.visible = false; });
  let ghostYaw = 0;
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    if (walker) { walker.distance = Math.max(200, Math.min(2500, walker.distance * (event.deltaY > 0 ? 1.12 : 0.89))); return; }
    if ((tool === 'place' || tool === 'build') && event.altKey) { ghostYaw = (ghostYaw + (event.deltaY > 0 ? 15 : -15) + 540) % 360 - 180; return; }
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    camera.position.addScaledVector(forward, -Math.sign(event.deltaY) * 400 * speedBoost);
  }, { passive: false });
  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) return; // a shortcut (Ctrl+A, Ctrl+D, Ctrl+S): no flying
    if (['w', 'a', 's', 'd', 'q', 'e', ' ', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      keys.add(key);
      if (key === ' ' || key.startsWith('arrow')) event.preventDefault();
    }
  });
  canvas.addEventListener('keyup', event => keys.delete(event.key.toLowerCase()));
  canvas.addEventListener('blur', () => keys.clear());

  // Paints the floor triangles under the brush. Water surfaces, warps and
  // other special ground stay as they are; ground the camera bumps into keeps
  // that, where the new type has a camera variant.
  const PAINTABLE = new Set([0x0000, 0x0001, 0x0002, 0x0003, 0x0004, 0x0005, 0x0006, 0x0007, 0x000a, 0x000b, 0x000c, 0x0600, 0x0700, 0x0701]);
  function paintAt(ray) {
    const hit = raycastCollision(ray.origin, ray.direction);
    const surface = surfaces.find(s => s.id === brush.id);
    if (hit && surface) paintGroundAround(hit.point, surface);
  }
  function paintGroundAround(point, surface) {
    const hit = { point };
    const { centers, normals } = collision, count = collision.baseCount ?? collision.count, r2 = brushRadius * brushRadius, changed = [];
    for (let t = 0; t < count; t++) {
      if (normals[t * 3 + 1] < 0.2) continue;
      const dx = centers[t * 3] - hit.point.x, dy = centers[t * 3 + 1] - hit.point.y, dz = centers[t * 3 + 2] - hit.point.z;
      if (dx * dx + dz * dz > r2 || Math.abs(dy) > brushRadius) continue;
      const original = collision.codes[t], originalType = Math.floor(original / 256);
      if (!PAINTABLE.has(originalType & 0x3fff)) continue;
      // The camera bit stays where the new type has a camera variant; the
      // shadow bit (0x4000, whose value is a light) and 0x2000 stay on ground.
      const camera = originalType & 0x8000 && cameraTypes.has(surface.type) ? 0x8000 : 0;
      const keep = surface.type === 0 ? originalType & 0x6000 : 0;
      const code = (surface.type | camera | keep) * 256 + surface.sound;
      if ((project.paint[t] ?? original) === code) continue;
      if (code === original) delete project.paint[t];
      else project.paint[t] = code;
      changed.push(t);
    }
    if (changed.length) { painting.changed = true; repaint(changed, project.paint); }
  }

  // How far (x, z) is from a triangle's corners as seen from above (0 inside it).
  function distanceToTriangle(x, z, t, o) {
    const ax = t[o], az = t[o + 1], bx = t[o + 2], bz = t[o + 3], cx = t[o + 4], cz = t[o + 5];
    const side = (px, pz, qx, qz) => (qx - px) * (z - pz) - (qz - pz) * (x - px);
    const d1 = side(ax, az, bx, bz), d2 = side(bx, bz, cx, cz), d3 = side(cx, cz, ax, az);
    if ((d1 >= 0 && d2 >= 0 && d3 >= 0) || (d1 <= 0 && d2 <= 0 && d3 <= 0)) return 0;
    const edge = (px, pz, qx, qz) => {
      const dx = qx - px, dz = qz - pz, length = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - px) * dx + (z - pz) * dz) / length));
      return Math.hypot(x - (px + dx * t), z - (pz + dz * t));
    };
    return Math.min(edge(ax, az, bx, bz), edge(bx, bz, cx, cz), edge(cx, cz, ax, az));
  }

  // Retextures the stage's own faces under the brush (floors only, unless
  // that's off), and its ground to match if asked.
  function paintTextureAt(ray) {
    if (!mapStage || blank) return;
    const hit = raycastCollision(ray.origin, ray.direction);
    if (!hit) return;
    // Per face: its corners on the ground plane, height range and how much it faces up.
    if (!mapStage.faces) mapStage.faces = mapStage.built.meshes.map(mesh => {
      const count = mesh.index.length / 3, out = new Float32Array(count * 9), P = mesh.position;
      for (let f = 0; f < count; f++) {
        const [a, b, c] = [mesh.index[f * 3], mesh.index[f * 3 + 1], mesh.index[f * 3 + 2]];
        const o = f * 9;
        out[o] = P[a * 3]; out[o + 1] = P[a * 3 + 2]; out[o + 2] = P[b * 3]; out[o + 3] = P[b * 3 + 2]; out[o + 4] = P[c * 3]; out[o + 5] = P[c * 3 + 2];
        out[o + 6] = Math.min(P[a * 3 + 1], P[b * 3 + 1], P[c * 3 + 1]); out[o + 7] = Math.max(P[a * 3 + 1], P[b * 3 + 1], P[c * 3 + 1]);
        const e1 = [0, 1, 2].map(k => P[b * 3 + k] - P[a * 3 + k]), e2 = [0, 1, 2].map(k => P[c * 3 + k] - P[a * 3 + k]);
        const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
        out[o + 8] = ny / (Math.hypot(nx, ny, nz) || 1);
      }
      return out;
    });
    const floorsOnly = $('world-paint-floors').checked, r = brushRadius, x = hit.point.x, y = hit.point.y, z = hit.point.z;
    let changed = false;
    mapStage.built.meshes.forEach((mesh, i) => {
      if (mesh.translucent) return;  // shadows and decals stay over whatever is under them
      const faces = mapStage.faces[i];
      for (let f = 0; f < faces.length / 9; f++) {
        const o = f * 9;
        if (faces[o + 7] < y - r || faces[o + 6] > y + r) continue;
        if (floorsOnly && faces[o + 8] < 0.5) continue;
        if (Math.max(faces[o], faces[o + 2], faces[o + 4]) < x - r || Math.min(faces[o], faces[o + 2], faces[o + 4]) > x + r) continue;
        if (Math.max(faces[o + 1], faces[o + 3], faces[o + 5]) < z - r || Math.min(faces[o + 1], faces[o + 3], faces[o + 5]) > z + r) continue;
        if (distanceToTriangle(x, z, faces, o) > r) continue;
        const key = `${mesh.material}:${f}`;
        if ((project.texturePaint[key] || null) === textureBrush) continue;
        if (textureBrush) project.texturePaint[key] = textureBrush;
        else delete project.texturePaint[key];
        changed = true;
      }
    });
    if (changed) {
      painting.changed = true;
      texturePaintVersion++;
      paintedVersion = texturePaintVersion;
      showTexturePaint(project.texturePaint);
    }
    const ground = textureBrush && $('world-paint-footsteps').checked && surfaces.find(s => s.id === paletteById(textureBrush)?.ground);
    if (ground) paintGroundAround(hit.point, ground);
  }

  // --- Loop ---
  let last = performance.now(), running = true;
  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    renderer.setSize(rect.width, rect.height, false);
    camera.aspect = rect.width / rect.height;
    camera.updateProjectionMatrix();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  function tick(now) {
    if (!running) return;
    requestAnimationFrame(tick);
    if (lost) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (walker) stepWalk(dt);
    else {
      camera.rotation.set(look.pitch, look.yaw, 0, 'YXZ');
      const move = new THREE.Vector3();
      if (keys.has('w')) move.z -= 1;
      if (keys.has('s')) move.z += 1;
      if (keys.has('a')) move.x -= 1;
      if (keys.has('d')) move.x += 1;
      if (keys.has('e')) move.y += 1;
      if (keys.has('q')) move.y -= 1;
      if (move.lengthSq()) {
        const speed = (keys.has('shift') ? 9000 : 3000) * dt;
        const vertical = move.y;
        move.y = 0;
        move.applyQuaternion(camera.quaternion).setY(0);
        if (move.lengthSq()) move.normalize();
        camera.position.addScaledVector(move, speed);
        camera.position.y += vertical * speed;
      }
    }
    if (Boolean(selectedId && nodes.has(selectedId) && tool === 'select' && !walker) !== gizmo.visible) syncGizmo();
    gizmo.update();
    renderer.render(scene, camera);
    if (previewRenderer && !$('world-preview').hidden) {
      const rect = previewCanvas.getBoundingClientRect();
      if (rect.width && rect.height) {
        previewRenderer.setSize(rect.width, rect.height, false);
        previewCamera.aspect = rect.width / rect.height;
        previewCamera.updateProjectionMatrix();
        const angle = now / 2400;
        previewCamera.position.set(previewCenter.x + Math.sin(angle) * previewRadius * 3.3, previewCenter.y + previewRadius * previewHeight, previewCenter.z + Math.cos(angle) * previewRadius * 3.3);
        previewCamera.lookAt(previewCenter);
        previewRenderer.render(previewScene, previewCamera);
      }
    }
  }
  requestAnimationFrame(tick);

  return {
    setLevel, syncObjects, frame, focus, snapshot, groundBelow, walk, stopWalk, setGhost, preview, repaintAll, setStage, setBuildGhost, endCopy,
    // The level's retextures ("file|name" -> { width, height, data }), shown at once.
    setRetextures(map) {
      const changed = new Set([...retextured.keys(), ...map.keys()]);
      retextured.clear();
      for (const [key, image] of map) retextured.set(key, image);
      for (const [key, textures] of retextureTargets) if (changed.has(key) || changed.has(`${key.split('|')[0]}|*`)) textures.forEach(showRetexture);
    },
    // A model to read again (a texture of the level's own drawn differently now).
    forgetModel(ref) {
      const promise = models.get(ref);
      models.delete(ref);
      promise?.then(model => model?.parts.forEach(({ geometry }) => geometry.dispose()));
    },
    setOverlay(on) { overlayOn = on; if (overlay) overlay.mesh.visible = on; brushRing.visible = brushRing.visible && tool === 'paint'; },
    setBrushRadius(radius) { brushRadius = radius; },
    gesturing: () => Boolean(drag?.kind === 'move' || drag?.kind === 'gizmo' || painting),
    getCamera: () => ({ position: camera.position.toArray(), yaw: look.yaw, pitch: look.pitch }),
    setCamera(saved) { camera.position.fromArray(saved.position); look.yaw = saved.yaw; look.pitch = saved.pitch; },
    dispose() {
      disposed = true;
      running = false;
      observer.disconnect();
      for (const promise of models.values()) promise.then(model => model?.parts.forEach(({ geometry, material }) => { geometry.dispose(); material.dispose(); }));
      for (const texture of textures.keys()) texture.dispose();
      markerGeometry.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      previewRenderer?.dispose();
      previewRenderer?.forceContextLoss();
    },
  };
}
