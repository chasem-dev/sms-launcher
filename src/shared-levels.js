'use strict';

// Custom levels to download (Settings, Levels): the levels in levels.json at the top of this
// repository, each a GitHub repository whose newest release has the level's World editor file
// (<id>.smsworld; one repository may hold many levels, each release with all of them). The file holds only what the level's maker made (their edits, models and
// pictures), never the game's own files: the launcher builds the level from the player's own disc
// and installs it in its levels folder, as the World editor's Export, Custom level (install) does.
// Packaged launchers read levels.json from main on GitHub; src/levels.json is the copy built in.
//
// An entry may instead give `download`: a link to a zip of finished levels (each a folder, or the zip's top, with its
// level.ini and stage0.szs, stage1.szs..., as other tools make them), a Google Drive share
// link or any direct link, with `version` (raised when the file behind the link changes, so launchers offer the update).
// The link is read from levels.json on main each time, so it can be changed there without a new launcher. A zip of one
// level is installed under the entry's id; a zip of several, each under its own (its level.ini's id, else its folder's
// name), marked as the entry's pack. The Levels page's Install a level installs a zip from the player's computer, and
// a World editor file (.smsworld) or a level patch (.xdelta) from it, each the way its kind is.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const BUILT_IN = require('./levels.json');
const { retrying, httpError } = require('./retry');
const { newer, unzip } = require('./native-mods');

const MAX_SIZE = 256 << 20; // a level file with its models and pictures: far beyond is not one
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const MAX_LEVELS = 200;
const MAX_ZIP = 1536 << 20; // a zip of many finished levels, game files and all
const DOWNLOAD = /^https:\/\/[^\s]{1,2000}$/;

function catalogUrl(env = process.env) {
  return env.SMS_LEVELS_CATALOG_URL || 'https://raw.githubusercontent.com/chasem-dev/sms-launcher/main/levels.json';
}

const text = (value, max) => typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : '';

// Untrusted JSON -> the levels a launcher of version `launcher` can offer (minLauncher as mods.json's).
function normalizeCatalog(data, launcher) {
  const check = launcher !== undefined;
  launcher = String(launcher || '').split(/[-+]/)[0];
  const seen = new Set(), entries = [];
  for (const entry of Array.isArray(data) ? data : []) {
    if (!entry || typeof entry !== 'object' || !ID.test(entry.id) || seen.has(entry.id)) continue;
    const download = typeof entry.download === 'string' && DOWNLOAD.test(entry.download.trim()) ? entry.download.trim() : '';
    if (!download && !REPOSITORY.test(entry.repository)) continue;
    if (entry.minLauncher !== undefined && (!VERSION.test(entry.minLauncher) || (check && (!VERSION.test(launcher) || newer(entry.minLauncher, launcher))))) continue;
    seen.add(entry.id);
    // its picture: a PNG in its repository (pictures/<id>.png unless the entry names another)
    const picture = typeof entry.picture === 'string' && /^[A-Za-z0-9._/-]{1,200}\.png$/i.test(entry.picture) && !entry.picture.split('/').includes('..') ? entry.picture : `pictures/${entry.id}.png`;
    const pictureUrl = typeof entry.picture === 'string' && DOWNLOAD.test(entry.picture) ? entry.picture : '';
    if (download)
      entries.push({ id: entry.id, name: text(entry.name, 60) || entry.id, author: text(entry.author, 40), description: text(entry.description, 400), repository: '', download,
        version: text(String(entry.version ?? '1'), 40) || '1', picture: '', pictureUrl });
    else
      entries.push({ id: entry.id, name: text(entry.name, 60) || entry.id, author: text(entry.author, 40), description: text(entry.description, 400), repository: entry.repository, picture });
    if (entries.length >= MAX_LEVELS) break;
  }
  return entries;
}

let current = normalizeCatalog(BUILT_IN);
function catalog() { return current.map(entry => ({ ...entry })); }

// The published list (levels.json on main), offered from then on; the last one read stays when
// GitHub can't be reached, and the built-in one's levels it doesn't have are kept.
async function refreshCatalog(fetch, { launcher, url = catalogUrl() } = {}) {
  const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`GitHub did not send the level list (${response.status}).`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('GitHub sent a level list the launcher cannot read.');
  const published = normalizeCatalog(data, launcher), ids = new Set(published.map(entry => entry.id));
  current = published.concat(normalizeCatalog(BUILT_IN).filter(entry => !ids.has(entry.id)));
  return catalog();
}

// A level's newest release: its tag and the .smsworld file to download.
async function latestRelease(entry, fetch, { wait } = {}) {
  if (entry.download) return { tag: entry.version, version: entry.version, url: directLink(entry.download), asset: 'download', size: 0, download: true };
  const release = await retrying(async () => {
    const response = await fetch(`https://api.github.com/repos/${entry.repository}/releases/latest`,
      { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (response.status === 404) throw httpError(`${entry.name} has no release yet.`, 404);
    if (!response.ok) throw httpError(`GitHub did not answer about ${entry.name} (${response.status}).`, response.status);
    return response.json();
  }, { wait });
  // <id>.smsworld (or <id>-<anything>.smsworld); a repository of one level may name it as it likes, but
  // one of many levels (one repository for a maker's levels, each release with all of them) must not
  // (or a level patch, <id>.smslevel: a level made as whole stage archives, built from the player's disc: level-patch.js)
  const files = (release.assets || []).filter(asset => /\.smsworld$/i.test(asset.name));
  if (!files.length) files.push(...(release.assets || []).filter(asset => /\.smslevel$/i.test(asset.name)));
  const lower = name => name.toLowerCase();
  const asset = files.find(item => lower(item.name) === `${entry.id}.smsworld` || lower(item.name) === `${entry.id}.smslevel`) || files.find(item => lower(item.name).startsWith(`${entry.id}-`))
    || (files.length === 1 ? files[0] : null);
  if (!asset) throw new Error(`${entry.name}'s newest release has no level file named ${entry.id}.smsworld.`);
  return { tag: release.tag_name, version: String(release.tag_name || '').replace(/^v/i, ''), url: asset.browser_download_url, asset: asset.name, size: asset.size };
}

// The level file itself, as JSON.
async function downloadFile(entry, release, fetch, { wait } = {}) {
  if (release.size > MAX_SIZE) throw new Error(`${entry.name}'s download is too large to be a level.`);
  const data = await retrying(async () => {
    const response = await fetch(release.url, { cache: 'no-store', signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw httpError(`Could not download ${entry.name} (${response.status}).`, response.status);
    return Buffer.from(await response.arrayBuffer());
  }, { wait });
  if (data.length > MAX_SIZE && !isZip(data)) throw new Error(`${entry.name}'s download is too large to be a level.`);
  if (isZip(data)) return { zip: data };
  try { return JSON.parse(data.toString('utf8')); } catch (_) { throw new Error(`${entry.name}'s download is not a level file.`); }
}

// ---- levels in a zip (stage archives and a level.ini, as other tools make them) ----
const isZip = data => data.length > 4 && data.readUInt32LE(0) === 0x04034b50;

// A share link made a download link: Google Drive's (…/file/d/<id>/view, …open?id=<id>, …uc?id=<id>), Dropbox's (dl=1);
// any other as it is.
function directLink(url) {
  const drive = String(url).match(/^https:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/([A-Za-z0-9_-]{10,})|(?:open|uc)\?(?:[^#]*&)?id=([A-Za-z0-9_-]{10,}))/);
  if (drive) return `https://drive.usercontent.google.com/download?id=${drive[1] || drive[2]}&export=download&confirm=t`;
  if (/^https:\/\/(www\.)?dropbox\.com\//.test(url)) return url.replace(/([?&])dl=0\b/, '$1dl=1') + (/[?&]dl=/.test(url) ? '' : (url.includes('?') ? '&' : '?') + 'dl=1');
  return url;
}

// Google Drive answers a large file's link with a page asking to download it anyway (it can't scan it for viruses): the
// link that page's form sends to, else null.
function driveConfirm(html) {
  const form = html.match(/<form[^>]*id="download-form"[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/i) || html.match(/<form[^>]*action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"[^>]*>([\s\S]*?)<\/form>/i);
  if (!form) return null;
  const params = new URLSearchParams();
  for (const input of form[2].matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
    const name = input[0].match(/name="([^"]*)"/), value = input[0].match(/value="([^"]*)"/);
    if (name) params.set(name[1], value ? value[1].replace(/&amp;/g, '&') : '');
  }
  return `${form[1].replace(/&amp;/g, '&')}${form[1].includes('?') ? '&' : '?'}${params}`;
}

// A level zip downloaded: the file behind the entry's link (through Google Drive's download-anyway page if it shows one).
async function downloadZip(entry, release, fetch, { wait } = {}) {
  const get = async url => retrying(async () => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(30 * 60000) });
    if (!response.ok) throw httpError(`Could not download ${entry.name} (${response.status}).`, response.status);
    const size = Number(response.headers.get('content-length') || 0);
    if (size > MAX_ZIP) throw new Error(`${entry.name}'s download is too large.`);
    return { type: String(response.headers.get('content-type') || ''), data: Buffer.from(await response.arrayBuffer()) };
  }, { wait });
  let got = await get(release.url);
  if (!isZip(got.data) && /html/i.test(got.type)) {
    const next = driveConfirm(got.data.toString('utf8'));
    if (next) got = await get(next);
  }
  if (got.data.length > MAX_ZIP) throw new Error(`${entry.name}'s download is too large.`);
  return got.data;
}

// The levels in a zip: each folder (or the zip's top) holding a level.ini and a stage0.szs, with its files under it.
// [{ folder, id, ini, files: [{ name (inside the level's folder), data }] }]
function zipLevels(data) {
  const files = unzip(data).map(file => ({ parts: file.name.split(/[\\/]+/).filter(Boolean), data: file.data }))
    .filter(file => file.parts.length && !file.parts.some(part => part === '..' || part === '.') && !/^__MACOSX$/i.test(file.parts[0]));
  const key = parts => parts.join('/').toLowerCase();
  const levels = [];
  for (const ini of files.filter(file => /^level\.ini$/i.test(file.parts[file.parts.length - 1]))) {
    const folder = ini.parts.slice(0, -1);
    if (!files.some(file => key(file.parts) === key([...folder, 'stage0.szs']))) continue;
    const inside = files.filter(file => file.parts.length > folder.length && key(file.parts.slice(0, folder.length)) === key(folder))
      .map(file => ({ name: file.parts.slice(folder.length).join('/'), data: file.data }));
    const text = ini.data.toString('utf8'), id = (text.match(/^\s*id\s*=\s*(.+?)\s*$/mi) || [])[1] || '';
    levels.push({ folder: folder.join('/'), id: slug(id) || slug(folder[folder.length - 1] || ''), ini: text, files: inside });
  }
  // (a level inside another's folder belongs to neither: each level's own files only)
  return levels.map(level => ({ ...level, files: level.files.filter(file => !levels.some(other => other !== level && other.folder.startsWith(level.folder ? `${level.folder}/` : '') && other.folder.length > level.folder.length
    && `${level.folder ? `${level.folder}/` : ''}${file.name}`.toLowerCase().startsWith(`${other.folder.toLowerCase()}/`))) }));
}
const slug = value => String(value).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);

// Installs a zip's levels: one level under `id` (the entry's), several each under its own, marked as `id`'s pack. The
// pack's levels no longer in it are removed. Returns the ids installed.
function installZip(levelsDir, id, release, data, { pack = true } = {}) {
  const levels = zipLevels(data);
  if (!levels.length) throw new Error('The zip has no level in it (a folder with a level.ini and a stage0.szs).');
  const one = levels.length === 1;
  const ids = [];
  for (const level of levels) {
    const target = one ? id : level.id;
    if (!ID.test(target)) throw new Error(`A level in the zip has no name the launcher can use (${level.folder || 'its top'}).`);
    if (ids.includes(target)) throw new Error(`Two levels in the zip are both named ${target}.`);
    install(levelsDir, target, { ...release, pack: one || !pack ? '' : id }, dir => {
      for (const file of level.files) {
        const out = path.join(dir, ...file.name.split('/'));
        if (!out.startsWith(dir + path.sep)) throw new Error('The zip has a path outside its folder.');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, file.data);
      }
    });
    ids.push(target);
  }
  if (!one && pack) for (const level of installed(levelsDir)) if (level.pack === id && !ids.includes(level.id)) fs.rmSync(path.join(levelsDir, level.id), { recursive: true, force: true });
  return ids;
}

// Installs a level: `write(dir)` builds it into a new folder, which then takes the place of the
// installed one all at once (a failed build leaves the old one), with which release it is.
function install(levelsDir, id, release, write) {
  if (!ID.test(id)) throw new Error('That is not a level.');
  fs.mkdirSync(levelsDir, { recursive: true });
  const target = path.join(levelsDir, id), staging = path.join(levelsDir, `.staging-${id}-${crypto.randomUUID()}`), old = `${target}.old-${crypto.randomUUID()}`;
  try {
    write(staging);
    fs.writeFileSync(path.join(staging, '.release.json'), JSON.stringify({ tag: release.tag || '', asset: release.asset || '', ...(release.pack ? { pack: release.pack } : {}), ...(release.packName ? { packName: release.packName } : {}),
      ...(release.mod ? { mod: release.mod, source: release.source || '', ...(release.modLevel ? { modLevel: release.modLevel } : {}) } : {}), installedAt: new Date().toISOString() }, null, 2));
    if (fs.existsSync(target)) fs.renameSync(target, old);
    fs.renameSync(staging, target);
    fs.rmSync(old, { recursive: true, force: true });
    return target;
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    if (!fs.existsSync(target) && fs.existsSync(old)) fs.renameSync(old, target);
    throw error;
  }
}

// Installs a pack made on this computer (level-hack.js: { id, name, levels: [{ id }] }), each level built in the folder
// `from`/id, in place of the one of that name.
function installPack(levelsDir, { id, name, levels }, release, from) {
  for (const level of levels) install(levelsDir, level.id, { ...release, pack: id, packName: name }, out => fs.renameSync(path.join(from, level.id), out));
  const ids = levels.map(level => level.id);
  for (const level of installed(levelsDir)) if (level.pack === id && !ids.includes(level.id)) fs.rmSync(path.join(levelsDir, level.id), { recursive: true, force: true });
}

function readIni(file) {
  const out = {};
  try {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const at = line.indexOf('=');
      if (at > 0 && !/^[#;]/.test(line)) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
  } catch (_) { /* none */ }
  return out;
}

// The levels installed: every folder in the levels folder with a stage0.szs (downloaded ones and
// the player's own exports), with its level.ini and which release it came from.
function installed(levelsDir) {
  let names = [];
  try { names = fs.readdirSync(levelsDir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.includes('.old-')).map(e => e.name); } catch (_) { return []; }
  return names.filter(name => fs.existsSync(path.join(levelsDir, name, 'stage0.szs'))).map(name => {
    const ini = readIni(path.join(levelsDir, name, 'level.ini'));
    let release = null;
    try { release = JSON.parse(fs.readFileSync(path.join(levelsDir, name, '.release.json'), 'utf8')); } catch (_) { release = null; }
    return { id: name, name: ini.name || name, author: ini.author || '', description: ini.description || '', version: release ? String(release.tag || '').replace(/^v/i, '') : '', downloaded: Boolean(release), pack: release?.pack || '', packName: release?.packName || '', mod: release?.mod || '' };
  });
}

// --- Levels a mod brings: World editor level files (.smsworld), level patches (.smslevel) or level hacks' xdelta patches of
// the disc (.xdelta) in a levels/ folder in the mod's own folder, never finished stage archives. Each is built from the
// player's own disc into the levels folder under its file's name (snow-mountain.smsworld: snow-mountain; an xdelta
// patch under the ids its levels have, one or a pack, its release's modLevel naming the file), at Play, and again when
// the mod's file changes. An ini beside one (snow-mountain.ini: name, author, description) gives its levels those. A
// level of the player's own of that name is left alone; one downloaded from the Levels page gives way to the mod's. They
// are removed with the mod, and put aside (.mod-off-<id>, which neither the game nor the Levels page reads) while it is
// switched off.
const MOD_LEVEL = /\.(smsworld|smslevel|xdelta)$/i;
const ASIDE = '.mod-off-';

// A mod's level files, and its level hacks to download: an ini with download = <link> (the hack's patch, or a zip with it,
// where its makers share it; patch = a part of its name when the zip holds several). Such a hack is downloaded into the
// mod's own levels folder as <id>.xdelta, and built from there.
function modLevelFiles(modDir) {
  let names = [];
  try { names = fs.readdirSync(path.join(modDir, 'levels'), { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort(); } catch (_) { return []; }
  const levels = names.filter(name => MOD_LEVEL.test(name)).map(name => ({ id: slug(name.replace(MOD_LEVEL, '')), file: path.join(modDir, 'levels', name) }));
  for (const name of names.filter(name => /\.ini$/i.test(name))) {
    const ini = readIni(path.join(modDir, 'levels', name));
    if (!/^https:\/\//i.test(ini.download || '')) continue;
    const id = slug(name.replace(/\.ini$/i, '')), file = path.join(modDir, 'levels', `${name.replace(/\.ini$/i, '')}.xdelta`);
    const had = levels.find(level => level.id === id);
    if (had && !/\.xdelta$/i.test(had.file)) continue; // a level file of its name: that one
    if (had) Object.assign(had, { download: ini.download, pick: ini.patch || '', rebuild: ini.build || '' });
    else levels.push({ id, file, download: ini.download, pick: ini.patch || '', rebuild: ini.build || '' });
  }
  return levels.filter(level => ID.test(level.id));
}

// A file's SHA-1, read a piece at a time (an xdelta patch can be hundreds of MB).
function sha1Of(file) {
  const hash = crypto.createHash('sha1'), piece = Buffer.alloc(1 << 20), fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, piece, 0, piece.length, null)) > 0;) hash.update(piece.subarray(0, n)); } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

// The levels built from one of a mod's files: their folders' ids (a pack's several).
function builtFrom(levelsDir, modId, levelId) {
  let names = [];
  try { names = fs.readdirSync(levelsDir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.') && !e.name.includes('.old-')).map(e => e.name); } catch (_) { return []; }
  return names.filter(name => { const release = releaseOf(path.join(levelsDir, name)); return release?.mod === modId && (release.modLevel || name) === levelId; });
}

// Sets name, author and description in each built level's level.ini from the ini beside the mod's file, if it has one,
// and gives each the picture beside it (<id>.png: its picture.png, for the Levels page and Map Teleport).
function creditLevels(levelsDir, ids, file) {
  const picture = file.replace(MOD_LEVEL, '.ini').replace(/\.ini$/i, '.png');
  if (fs.existsSync(picture))
    for (const id of ids) try { fs.copyFileSync(picture, path.join(levelsDir, id, 'picture.png')); } catch (_) { /* gone meanwhile */ }
  const credit = readIni(file.replace(MOD_LEVEL, '.ini'));
  const keys = ['name', 'author', 'description'].filter(key => credit[key]);
  if (!keys.length) return;
  for (const id of ids) {
    const ini = path.join(levelsDir, id, 'level.ini');
    let lines = [];
    try { lines = fs.readFileSync(ini, 'utf8').split(/\r?\n/); } catch (_) { continue; }
    for (const key of keys) {
      // a pack's levels keep their own names
      if (key === 'name' && ids.length > 1) continue;
      const at = lines.findIndex(line => line.slice(0, line.indexOf('=')).trim() === key);
      const line = `${key} = ${credit[key].replace(/[\r\n]+/g, ' ')}`;
      if (at >= 0) lines[at] = line; else lines.splice(Math.min(1, lines.length), 0, line);
    }
    fs.writeFileSync(ini, lines.join('\n'));
  }
}

function releaseOf(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.release.json'), 'utf8')); } catch (_) { return null; }
}

// mods: [{ id, name, version, dir, enabled }]. build(input, id, release) builds a level into the levels folder (as
// install() does); without it, levels are only put aside, back or removed. Returns what was built, failed or skipped.
// fetchPatch(url, pick, file, name): a level hack downloaded into the mod's levels folder (its ini's download), when it is not
// there yet or its link changed (<id>.xdelta.link holds the link it came from).
async function syncModLevels(levelsDir, mods, build = null, { fetchPatch = null } = {}) {
  const result = { built: [], failed: [], skipped: [] };
  const wanted = new Map();
  for (const mod of mods) for (const level of modLevelFiles(mod.dir)) {
    const other = wanted.get(level.id);
    if (other) result.skipped.push({ id: level.id, mod: mod.id, reason: `${other.mod.name || other.mod.id} brings a level of that name too` });
    else wanted.set(level.id, { mod, file: level.file, download: level.download, pick: level.pick, rebuild: level.rebuild });
  }
  let names = [];
  try { names = fs.readdirSync(levelsDir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch (_) {}
  for (const name of names) {
    const aside = name.startsWith(ASIDE), id = aside ? name.slice(ASIDE.length) : name;
    if (!aside && (name.startsWith('.') || name.includes('.old-'))) continue;
    if (!ID.test(id)) continue;
    const dir = path.join(levelsDir, name), release = releaseOf(dir);
    if (!release?.mod) continue;
    const want = wanted.get(release.modLevel || id), target = path.join(levelsDir, id), away = path.join(levelsDir, ASIDE + id);
    if (!want || want.mod.id !== release.mod) fs.rmSync(dir, { recursive: true, force: true }); // its mod is gone, or no longer brings it
    else if (!want.mod.enabled && !aside) { fs.rmSync(away, { recursive: true, force: true }); fs.renameSync(dir, away); }
    else if (want.mod.enabled && aside) {
      if (fs.existsSync(target)) fs.rmSync(dir, { recursive: true, force: true }); // another took its place meanwhile: built again below
      else fs.renameSync(dir, target);
    }
  }
  if (!build) return result;
  for (const [id, { mod, file, download, pick, rebuild }] of wanted) {
    if (!mod.enabled) continue;
    if (/\.xdelta$/i.test(file)) {
      // a level hack's patch, in the mod or downloaded into it first from where its makers share it (again when its link
      // changes): built in its own way (build gets { patchFile }), its levels named by the hack
      let source;
      try {
        if (download) {
          const linked = crypto.createHash('sha1').update(`${download}\n${pick}`).digest('hex');
          // (build = n in its ini: built again from the same download when raised, as for a change in how it is built)
          source = rebuild ? `${linked}:${rebuild}` : linked;
          const link = `${file}.link`;
          let had = '';
          try { had = fs.readFileSync(link, 'utf8').trim(); } catch (_) { /* not yet */ }
          if (!fs.existsSync(file) || had !== linked) {
            if (!fetchPatch) throw new Error('it is not downloaded yet');
            fs.rmSync(link, { force: true });
            await fetchPatch(download, pick, file, readIni(file.replace(MOD_LEVEL, '.ini')).name || mod.name || id);
            fs.writeFileSync(link, `${linked}\n`);
          }
        } else source = sha1Of(file);
      } catch (error) { result.failed.push({ id, mod: mod.id, error: error.message }); continue; }
      const built = builtFrom(levelsDir, mod.id, id);
      if (built.length && built.every(name => releaseOf(path.join(levelsDir, name))?.source === source && fs.existsSync(path.join(levelsDir, name, 'stage0.szs')))) {
        creditLevels(levelsDir, built, file); // (its credit may have changed)
        continue;
      }
      try {
        await build({ patchFile: file, name: readIni(file.replace(MOD_LEVEL, '.ini')).name || mod.name || id }, id, { tag: mod.version ? `v${String(mod.version).replace(/^v/i, '')}` : '', asset: path.basename(file), mod: mod.id, source, modLevel: id });
        const now = builtFrom(levelsDir, mod.id, id);
        for (const name of built) if (!now.includes(name)) fs.rmSync(path.join(levelsDir, name), { recursive: true, force: true });
        creditLevels(levelsDir, now, file);
        result.built.push(id);
      } catch (error) { result.failed.push({ id, mod: mod.id, error: error.message }); }
      continue;
    }
    const dir = path.join(levelsDir, id), release = releaseOf(dir);
    if (fs.existsSync(dir) && !release) { result.skipped.push({ id, mod: mod.id, reason: 'a level of your own has that name' }); continue; }
    let data;
    try { data = fs.readFileSync(file); } catch (error) { result.failed.push({ id, mod: mod.id, error: error.message }); continue; }
    const source = crypto.createHash('sha1').update(data).digest('hex');
    if (release?.mod === mod.id && release.source === source && fs.existsSync(path.join(dir, 'stage0.szs'))) continue;
    let input;
    try { input = JSON.parse(data.toString('utf8')); } catch (_) { result.failed.push({ id, mod: mod.id, error: `${path.basename(file)} is not a level file` }); continue; }
    try {
      await build(input, id, { tag: mod.version ? `v${String(mod.version).replace(/^v/i, '')}` : '', asset: path.basename(file), mod: mod.id, source });
      creditLevels(levelsDir, [id], file);
      result.built.push(id);
    } catch (error) { result.failed.push({ id, mod: mod.id, error: error.message }); }
  }
  return result;
}

// Each installed level's rating, for the game's mods to show (Map Teleport's Custom levels page): rating.txt in its
// folder, "average 4.3" and "count 12", from the ratings summary ({"level:id": {average, count}}; a pack's levels its
// pack's); a level with no votes has none.
function writeRatings(levelsDir, summary) {
  for (const level of installed(levelsDir)) {
    const file = path.join(levelsDir, level.id, 'rating.txt');
    const rated = summary?.[`level:${level.pack || level.id}`];
    try {
      if (rated && rated.count > 0 && Number.isFinite(Number(rated.average))) fs.writeFileSync(file, `average ${Number(rated.average).toFixed(2)}\ncount ${Math.floor(rated.count)}\n`);
      else fs.rmSync(file, { force: true });
    } catch (_) {}
  }
}

function remove(levelsDir, id) {
  if (!ID.test(id)) throw new Error('That is not a level.');
  // a pack of levels (a zip of several): all of them
  for (const level of installed(levelsDir)) if (level.pack === id) fs.rmSync(path.join(levelsDir, level.id), { recursive: true, force: true });
  fs.rmSync(path.join(levelsDir, id), { recursive: true, force: true });
}

// What the Levels page shows: the levels offered, and any other installed (the player's own). modNames: a mod's id to
// its name, for the levels mods bring.
function list(levelsDir, modNames = {}) {
  const present = installed(levelsDir).map(level => level.mod ? { ...level, modName: modNames[level.mod] || level.mod } : level);
  const rows = catalog().map(entry => {
    const pack = present.filter(level => level.pack === entry.id);
    const own = present.find(level => level.id === entry.id) || null;
    // a pack's levels shown as one row: its version, and the levels' names
    const installedRow = own || (pack.length ? { id: entry.id, name: entry.name, version: pack[0].version, downloaded: true, levels: pack.map(level => level.name) } : null);
    return { ...entry, installed: installedRow };
  });
  for (const level of present)
    if (!level.pack && !rows.some(row => row.id === level.id)) rows.push({ id: level.id, name: level.name, author: level.author, description: level.description, repository: '', installed: level });
    else if (level.packName && !rows.some(row => row.id === level.pack)) { // one row for them all, as the catalog's
      const levels = present.filter(other => other.pack === level.pack).map(other => other.name).sort();
      rows.push({ id: level.pack, name: level.packName, author: level.author, description: level.description, repository: '', installed: { ...level, id: level.pack, name: level.packName, levels } });
    } else if (level.pack && !rows.some(row => row.id === level.pack)) rows.push({ id: level.id, name: level.name, author: level.author, description: level.description, repository: '', installed: { ...level, pack: '' } });
  return { folder: levelsDir, levels: rows };
}

// A level's picture for the Levels page, as a data URL (the page shows no pictures from the web): the
// installed level's own (picture.png in its folder), else its repository's, downloaded once and kept.
async function picture(levelsDir, cacheDir, id, fetch) {
  if (!ID.test(id)) return null;
  const own = path.join(levelsDir, id, 'picture.png');
  const asData = file => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  if (fs.existsSync(own)) return asData(own);
  const packLevel = installed(levelsDir).find(level => level.pack === id && fs.existsSync(path.join(levelsDir, level.id, 'picture.png')));
  if (packLevel) return asData(path.join(levelsDir, packLevel.id, 'picture.png'));
  const entry = current.find(item => item.id === id);
  if (!entry || (!entry.repository && !entry.pictureUrl)) return null;
  const cached = path.join(cacheDir, `${id}.png`);
  if (fs.existsSync(cached) && Date.now() - fs.statSync(cached).mtimeMs < 24 * 3600 * 1000) return asData(cached);
  try {
    const from = entry.repository ? `https://raw.githubusercontent.com/${entry.repository}/HEAD/${entry.picture}` : directLink(entry.pictureUrl);
    const response = await fetch(from, { cache: 'no-cache', signal: AbortSignal.timeout(15000) });
    if (!response.ok) return fs.existsSync(cached) ? asData(cached) : null;
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > (4 << 20) || data.readUInt32BE(0) !== 0x89504e47) return null; // a PNG, not too large
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cached, data);
    return asData(cached);
  } catch (_) { return fs.existsSync(cached) ? asData(cached) : null; }
}

function pageUrl(id) {
  const entry = current.find(item => item.id === id);
  return entry ? (entry.repository ? `https://github.com/${entry.repository}` : entry.download) : null;
}

module.exports = { modLevelFiles, syncModLevels, writeRatings, catalogUrl, normalizeCatalog, catalog, refreshCatalog, latestRelease, downloadFile, downloadZip, directLink, driveConfirm, zipLevels, installZip, isZip, install, installPack, installed, remove, list, picture, pageUrl, newer };
