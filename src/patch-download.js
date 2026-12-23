'use strict';
// A level hack's xdelta patch fetched from where its makers share it (a mod's levels/<id>.ini: download = <link>, as
// GameBanana's https://gamebanana.com/dl/<n> or ModDB's https://www.moddb.com/downloads/start/<n>): the download saved to
// a file a piece at a time, and the patch taken out of it when it is a zip (the one whose name has `pick` in it, when it
// holds several), also a piece at a time, as both can be hundreds of MB. Nothing of it is kept once the level is built.
const fs = require('fs');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Readable } = require('stream');
const { directLink, driveConfirm } = require('./shared-levels');

const PATCH = /\.(xdelta3?|vcdiff)$/i;
const MAX_DOWNLOAD = 4 * 1024 * 1024 * 1024;

// ModDB's download page (/downloads/start/<n>) holds the link to the file itself (/downloads/mirror/<n>/...): that link,
// else null.
function moddbMirror(html, base = 'https://www.moddb.com') {
  const found = String(html).match(/href\s*=\s*["']((?:https?:\/\/(?:www\.)?moddb\.com)?\/downloads\/mirror\/\d+\/[^"']+)["']/i);
  if (!found) return null;
  const href = found[1].replace(/&amp;/g, '&');
  return href.startsWith('http') ? href : base + href;
}

// The download saved to `file`; ModDB's page followed to its file. fetch: (url, options) => Response.
// Asked as a web browser asks (some sites, ModDB among them, turn other askers away), with the page it came from.
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const asked = (referer = '') => ({ cache: 'no-store', redirect: 'follow', headers: { 'User-Agent': BROWSER, Accept: '*/*', ...(referer ? { Referer: referer } : {}) } });

async function download(url, file, fetch, onProgress = null) {
  let response = await fetch(directLink(url), asked()); // (a Google Drive or Dropbox share link: its download link)
  if (!response.ok) throw new Error(`Could not download ${url} (${response.status}).`);
  if (/html/i.test(String(response.headers.get('content-type') || ''))) {
    // Google Drive's download-anyway page for a large file; ModDB's download page: its file's link on it, else on its
    // page of every mirror
    const html = await response.text();
    let next = driveConfirm(html) || moddbMirror(html);
    if (!next && /moddb\.com\/downloads\/start\/\d+/i.test(url)) {
      const all = url.replace(/(\/downloads\/start\/\d+)[^#]*/i, '$1/all');
      const page = await fetch(all, asked(url));
      if (page.ok) next = moddbMirror(await page.text());
    }
    if (!next) throw new Error(`${url} gave a web page with no link to its file.`);
    response = await fetch(next, asked(url));
    if (!response.ok) throw new Error(`Could not download ${next} (${response.status}).`);
    if (/html/i.test(String(response.headers.get('content-type') || ''))) throw new Error(`${next} gave a web page, not a file.`);
  }
  const total = Number(response.headers.get('content-length') || 0);
  if (total > MAX_DOWNLOAD) throw new Error(`${url} is too large to be a level.`);
  let got = 0, last = -1;
  const counted = Readable.fromWeb(response.body).on('data', chunk => {
    got += chunk.length;
    if (got > MAX_DOWNLOAD) counted.destroy(new Error(`${url} is too large to be a level.`));
    const percent = total ? Math.floor(got / total * 100) : -1;
    if (onProgress && percent !== last) { last = percent; onProgress(percent, got, total); }
  });
  await pipeline(counted, fs.createWriteStream(file));
  return file;
}

// --- a zip read from its file: its end record, the central directory, one entry's data (stored or deflated)
function readAt(fd, at, length) {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = fs.readSync(fd, out, done, length - done, at + done);
    if (!n) break;
    done += n;
  }
  return out.subarray(0, done);
}

function zipEntries(fd, size) {
  const tail = readAt(fd, Math.max(0, size - 65558), Math.min(size, 65558));
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) return null;
  const count = tail.readUInt16LE(end + 10), dirSize = tail.readUInt32LE(end + 12), dirAt = tail.readUInt32LE(end + 16);
  const dir = readAt(fd, dirAt, dirSize), entries = [];
  for (let at = 0, i = 0; i < count && at + 46 <= dir.length; i++) {
    if (dir.readUInt32LE(at) !== 0x02014b50) break;
    const method = dir.readUInt16LE(at + 10), packed = dir.readUInt32LE(at + 20), unpacked = dir.readUInt32LE(at + 24);
    const nameLength = dir.readUInt16LE(at + 28), extra = dir.readUInt16LE(at + 30), comment = dir.readUInt16LE(at + 32);
    const local = dir.readUInt32LE(at + 42), name = dir.toString('utf8', at + 46, at + 46 + nameLength);
    entries.push({ name, method, packed, unpacked, local });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

// The patch to take from a zip's entries: the only one, else the one whose name holds `pick` (any case).
function pickPatch(entries, pick = '') {
  const patches = entries.filter(entry => PATCH.test(entry.name) && !/(^|\/)__MACOSX\//i.test(entry.name));
  if (!patches.length) return { error: 'has no xdelta patch in it' };
  if (patches.length === 1) return { entry: patches[0] };
  const wanted = String(pick || '').toLowerCase();
  const matching = wanted ? patches.filter(entry => entry.name.toLowerCase().includes(wanted)) : [];
  if (matching.length === 1) return { entry: matching[0] };
  return { error: `holds ${patches.length} xdelta patches (${patches.map(entry => entry.name.split('/').pop()).join(', ')})${wanted ? ` and ${matching.length ? 'more than one' : 'none'} with "${pick}" in its name` : ''}` };
}

// The patch in the downloaded file written to `out`: the file itself if it is one, else taken out of the zip it is.
async function extractPatch(file, out, pick = '') {
  const fd = fs.openSync(file, 'r');
  let entry;
  try {
    const head = readAt(fd, 0, 4);
    if (head.length === 4 && head[0] === 0xd6 && head[1] === 0xc3 && head[2] === 0xc4) { // VCDIFF: the patch itself
      fs.closeSync(fd);
      fs.renameSync(file, out);
      return out;
    }
    if (head.length < 4 || head.readUInt32LE(0) !== 0x04034b50) throw new Error('The download is neither a zip nor an xdelta patch (7z and rar are not read).');
    const entries = zipEntries(fd, fs.fstatSync(fd).size);
    if (!entries) throw new Error('The downloaded zip could not be read.');
    const found = pickPatch(entries, pick);
    if (!found.entry) throw new Error(`The downloaded zip ${found.error}.`);
    entry = found.entry;
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`${entry.name} is packed in a way that can't be read (method ${entry.method}).`);
    const local = readAt(fd, entry.local, 30);
    if (local.readUInt32LE(0) !== 0x04034b50) throw new Error('The downloaded zip could not be read.');
    entry.start = entry.local + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  } finally {
    try { fs.closeSync(fd); } catch (_) { /* closed */ }
  }
  const raw = fs.createReadStream(file, { start: entry.start, end: entry.packed ? entry.start + entry.packed - 1 : undefined });
  if (entry.method === 8) await pipeline(raw, zlib.createInflateRaw(), fs.createWriteStream(out));
  else await pipeline(raw, fs.createWriteStream(out));
  if (entry.unpacked && fs.statSync(out).size !== entry.unpacked) throw new Error(`${entry.name} came out of the zip cut short.`);
  return out;
}

module.exports = { moddbMirror, download, extractPatch, pickPatch, zipEntries, PATCH };
