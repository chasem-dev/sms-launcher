'use strict';

// Translations the player installs from a zip, rar or 7z file (Settings → Launcher → Install a translation):
// a language pack made elsewhere, laid out as the game's packs are (files/..., a disc file or a folder named
// after a disc archive holding the files it replaces, and optionally textures/). The launcher keeps each in
// its own folder (<store>/<code> for Super Mario Sunshine, <store>/<code>-eclipse for Super Mario Eclipse,
// with translation.json: its code, name and game) and copies it into the game's mods/languages when it plays
// in that language. The Language setting lists them beside the launcher's own.
// A translation's source (text.po and its pictures, as Allebale/sms-languages has them, no files/) is installed the
// same way, but built from the player's own disc when the game first plays in it (port.js, languagePack).

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const ARCHIVES = ['zip', 'rar', '7z'];
const INFO = 'translation.json';
const STAMP = '.translation';

// Folder names people give packs, for the code to suggest: a country's or an old code to the language's.
const CODE_GUESS = { jp: 'ja', jpn: 'ja', japanese: 'ja', kr: 'ko', kor: 'ko', korean: 'ko', cn: 'zh', chs: 'zh', cht: 'zh',
  chinese: 'zh', ua: 'uk', ukr: 'uk', ukrainian: 'uk', rus: 'ru', russian: 'ru', gr: 'el', greek: 'el', fin: 'fi',
  finnish: 'fi', suomi: 'fi', ar: 'ar', arabic: 'ar', hin: 'hi', hindi: 'hi', nl: 'nl', dutch: 'nl', se: 'sv', dk: 'da',
  no: 'nb', br: 'pt-br', pt: 'pt', tr: 'tr', turkish: 'tr', cz: 'cs', czech: 'cs', hu: 'hu', ro: 'ro', he: 'he', il: 'he' };

function validCode(code) { return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code || ''); }
// a translation's source: text.po, no finished files
function isSource(dir) { return fs.existsSync(path.join(dir, 'text.po')) && !fs.existsSync(path.join(dir, 'files')); }
function folderName(code, game) { return game === 'eclipse' ? `${code}-eclipse` : code; }

function readInfo(dir) {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(dir, INFO), 'utf8'));
    return validCode(info.code) && ['sunshine', 'eclipse'].includes(info.game) && info.name ? info : null;
  } catch (_) { return null; }
}

// The installed translations: [{ code, name, game, stamp, dir }], off: true for one the player turned off
function list(store) {
  let names = [];
  try { names = fs.readdirSync(store); } catch (_) { return []; }
  return names.map(name => {
    const dir = path.join(store, name), info = readInfo(dir);
    return info && folderName(info.code, info.game) === name ? { ...info, dir } : null;
  }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}

// The code and name an installed translation gets when the launcher has a pack for that language too: "ja-own".
const OWN = '-own';
function ownCode(code) { return `${code.split('-')[0]}${OWN}`; }
function ownName(name) { return / \(own\)$/.test(name) ? name : `${name} (own)`; }

// Translations installed before the launcher had a pack for their language, kept beside it under a code of
// their own. Returns { old code: new code } for the ones moved.
function keepOwn(store, taken) {
  const moved = {};
  for (const { dir, ...info } of list(store)) {
    if (!taken.includes(info.code)) continue;
    const code = ownCode(info.code), dest = path.join(store, folderName(code, info.game));
    if (fs.existsSync(dest)) continue;
    try {
      fs.renameSync(dir, dest);
      fs.writeFileSync(path.join(dest, INFO), JSON.stringify({ ...info, code, name: ownName(info.name) }, null, 2));
      moved[info.code] = code;
    } catch (_) { /* left as it was: tried again the next time */ }
  }
  return moved;
}

// code -> { name, sunshine, eclipse }: what port.js offers in the Language setting (and, for one to be built from the
// disc, sources: { eclipse: { dir, md5 } }, md5 naming that install of it)
function byCode(store) {
  const out = {};
  for (const t of list(store)) {
    if (t.off) continue;
    const entry = out[t.code] || (out[t.code] = { name: t.name, sunshine: false, eclipse: false });
    entry[t.game] = true;
    if (t.source) (entry.sources || (entry.sources = {}))[t.game] = { dir: t.dir, md5: t.stamp };
    if (t.game === 'sunshine') entry.name = t.name;
  }
  return out;
}

// The folder in `root` holding the pack: the one with files/ (or textures/, or a translation's text.po) in it, the archive's top or
// one or two folders down. null when there is none.
function packRoot(top) {
  const holds = dir => isSource(dir) || ['files', 'textures'].some(n => { try { return fs.statSync(path.join(dir, n)).isDirectory(); } catch (_) { return false; } });
  const queue = [{ dir: top, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (holds(dir)) return dir;
    if (depth >= 3) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('__MACOSX')) queue.push({ dir: path.join(dir, e.name), depth: depth + 1 });
  }
  return null;
}

// Unpack a zip, rar or 7z file into `out` (7-Zip, built for WebAssembly: no program needed on the computer).
async function unpack(file, out) {
  const SevenZip = require('7z-wasm');
  const sz = await SevenZip({ print: () => {}, printErr: () => {} });
  fs.mkdirSync(out, { recursive: true });
  sz.FS.mkdir('/in');
  sz.FS.mount(sz.NODEFS, { root: path.dirname(path.resolve(file)) }, '/in');
  sz.FS.mkdir('/out');
  sz.FS.mount(sz.NODEFS, { root: out }, '/out');
  let code = 0;
  try { code = sz.callMain(['x', '-y', '-bd', '-o/out', `/in/${path.basename(file)}`]); }
  catch (error) { if (typeof error?.status === 'number') code = error.status; else throw error; }
  if (code) throw new Error('the file could not be unpacked (is it a zip, rar or 7z file, and whole?)');
}

// What to suggest for a pack found in `dir`, unpacked from `file`: its code, name and game.
function guess(file, dir) {
  const words = [path.basename(dir), path.basename(file, path.extname(file))].map(s => s.toLowerCase());
  const eclipse = words.some(w => w.includes('eclipse'));
  let code = '';
  for (const w of words) {
    for (const part of w.replace(/eclipse/g, ' ').split(/[^a-z-]+/).map(p => p.replace(/^-+|-+$/g, '')).filter(Boolean)) {
      const c = CODE_GUESS[part] || (validCode(part) && part.length <= 5 ? part : '');
      if (c && !['sms', 'mod', 'pack', 'lang', 'files', 'data', 'the'].includes(c)) { code = c; break; }
    }
    if (code) break;
  }
  let name = '';
  try { if (code) name = new Intl.DisplayNames([code], { type: 'language' }).of(code) || ''; } catch (_) {}
  if (name) name = name[0].toLocaleUpperCase(code) + name.slice(1);
  return { code, name, game: eclipse ? 'eclipse' : 'sunshine' };
}

// Unpack `file` and find the pack in it: { id, ...guess }, id naming the unpacked folder for install().
async function pick(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!ARCHIVES.includes(ext)) throw new Error('Choose a zip, rar or 7z file.');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sms-translation-'));
  try {
    await unpack(file, temp);
    const dir = packRoot(temp);
    if (!dir) throw new Error('No translation found in it: a translation has a files folder, laid out as the game\'s disc (files/data/...).');
    return { id: temp, folder: path.relative(temp, dir), ...guess(file, dir) };
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw error;
  }
}

// Install what pick() unpacked as `code` (lower case: "fi", "ja", "pt-br"), named `name`, for `game`.
// `taken`: the codes the launcher has a pack of its own for: one of those is installed beside it, as "ja-own".
// Returns the installed entry.
function install(store, { id, folder }, { code, name, game }, taken = []) {
  code = String(code || '').trim().toLowerCase();
  name = String(name || '').trim().slice(0, 40);
  if (!validCode(code)) throw new Error('The language code is two or three letters, such as fi or ja (a region after a dash, as in pt-br).');
  if (code === 'en') throw new Error('English is the game\'s own language; choose another code.');
  if (!name) throw new Error('Give the language a name, as it is written in that language (Suomi, 日本語).');
  if (!['sunshine', 'eclipse'].includes(game)) throw new Error('Choose the game it translates.');
  if (taken.includes(code)) { code = ownCode(code); name = ownName(name); }
  const temp = path.resolve(String(id || ''));
  if (!temp.startsWith(path.join(os.tmpdir(), 'sms-translation-'))) throw new Error('Choose the file again.');
  const from = path.resolve(temp, folder || '.');
  if (!from.startsWith(temp) || !packRoot(from)) throw new Error('Choose the file again.');
  fs.mkdirSync(store, { recursive: true });
  const dest = path.join(store, folderName(code, game));
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(from, dest, { recursive: true });
  fs.rmSync(path.join(dest, '.release'), { force: true });   // another pack's release note, if it came with one
  const info = { code, name, game, stamp: crypto.randomBytes(16).toString('hex'), installed: new Date().toISOString(),
    ...(isSource(packRoot(dest) || dest) ? { source: true } : {}) };
  fs.writeFileSync(path.join(dest, INFO), JSON.stringify(info, null, 2));
  fs.rmSync(temp, { recursive: true, force: true });
  return { ...info, dir: dest };
}

function discard({ id } = {}) {
  const temp = path.resolve(String(id || ''));
  if (temp.startsWith(path.join(os.tmpdir(), 'sms-translation-'))) fs.rmSync(temp, { recursive: true, force: true });
}

function remove(store, code, game) {
  if (!validCode(code)) return;
  fs.rmSync(path.join(store, folderName(code, game)), { recursive: true, force: true });
}

// Turn an installed translation on or off: off, it stays installed but is not offered or played.
function setOn(store, code, game, on) {
  if (!validCode(code) || !['sunshine', 'eclipse'].includes(game)) return;
  const dir = path.join(store, folderName(code, game)), info = readInfo(dir);
  if (!info) throw new Error('This translation is not installed any more.');
  delete info.off;
  if (!on) info.off = true;
  fs.writeFileSync(path.join(dir, INFO), JSON.stringify(info, null, 2));
}

// The game's copy of the installed translation for `folder` ("fi", "fi-eclipse") is current.
function copied(store, root, folder) {
  const info = readInfo(path.join(store, folder));
  if (!info) return false;
  try { return fs.readFileSync(path.join(root, 'mods', 'languages', folder, STAMP), 'utf8') === info.stamp; } catch (_) { return false; }
}

// Copy the installed translation `folder` into the game in `root` (mods/languages/<folder>).
function copyToGame(store, root, folder) {
  const src = path.join(store, folder), info = readInfo(src);
  if (!info) throw new Error(`the ${folder} translation is not installed`);
  const dest = path.join(root, 'mods', 'languages', folder);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, filter: from => path.basename(from) !== INFO });
  fs.writeFileSync(path.join(dest, STAMP), info.stamp);
}

module.exports = { ARCHIVES, list, byCode, keepOwn, pick, install, discard, setOn, remove, copied, copyToGame, guess, packRoot, validCode, folderName };
