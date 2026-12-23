'use strict';

// Applies an xdelta3 patch (VCDIFF, RFC 3284, with xdelta3's window checksums and its LZMA packing) to a file, in plain
// JavaScript. Both files are discs of 1.4 GB, so nothing is read or written whole: the patch is read front to back a
// window (8 MB of the new file) at a time, and what a window copies from the old file is read as it asks for it.

const fs = require('node:fs');
const { Lzma2Stream } = require('./lzma2');

const MAX_WINDOW = 256 << 20; // xdelta3 itself stops at 64 MB
const BLOCK = 1 << 20, BLOCKS = 96;
const SECONDARY = 1, CODE_TABLE = 2, APP_HEADER = 4;
const FROM_SOURCE = 1, FROM_TARGET = 2, CHECKSUM = 4;

const damaged = () => new Error('The patch file is damaged or incomplete.');
const unsupported = what => new Error(`The patch is made in a way the launcher can't read (${what}).`);

// The RFC's default instructions: for each code, two of { type, size, mode }. A size of 0 is read after the code.
const NOTHING = 0, ADD = 1, RUN = 2, COPY = 3;
const TABLE = (() => {
  const out = new Uint8Array(256 * 6);
  let at = 0;
  const put = (type1, size1, mode1, type2 = NOTHING, size2 = 0, mode2 = 0) => { out.set([type1, size1, mode1, type2, size2, mode2], at); at += 6; };
  put(RUN, 0, 0);
  for (let size = 0; size <= 17; size++) put(ADD, size, 0);
  for (let mode = 0; mode < 9; mode++) { put(COPY, 0, mode); for (let size = 4; size <= 18; size++) put(COPY, size, mode); }
  for (let mode = 0; mode < 6; mode++) for (let add = 1; add <= 4; add++) for (let copy = 4; copy <= 6; copy++) put(ADD, add, 0, COPY, copy, mode);
  for (let mode = 6; mode < 9; mode++) for (let add = 1; add <= 4; add++) put(ADD, add, 0, COPY, 4, mode);
  for (let mode = 0; mode < 9; mode++) put(COPY, 4, mode, ADD, 1, 0);
  return out;
})();

function adler32(data) {
  let a = 1, b = 0;
  for (let i = 0; i < data.length;) {
    const stop = Math.min(i + 3800, data.length);
    while (i < stop) { a += data[i++]; b += a; }
    a %= 65521; b %= 65521;
  }
  return (b * 65536 + a) >>> 0;
}

// A part of a patch in memory, with its numbers (7 bits a byte, the highest first).
class Bytes {
  constructor(data) { this.data = data; this.at = 0; }
  byte() { if (this.at >= this.data.length) throw damaged(); return this.data[this.at++]; }
  number() {
    let value = 0;
    for (let i = 0; i < 9; i++) {
      const byte = this.byte();
      value = value * 128 + (byte & 127);
      if (byte < 128) { if (value > Number.MAX_SAFE_INTEGER) throw damaged(); return value; }
    }
    throw damaged();
  }
  take(length) {
    if (length > this.data.length - this.at) throw damaged();
    return this.data.subarray(this.at, this.at += length);
  }
}

// The patch file, front to back.
class PatchFile {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    this.size = fs.fstatSync(this.fd).size;
    this.at = 0;       // the file offset of the next byte
    this.chunk = Buffer.alloc(0); this.chunkAt = 0;
  }
  byte() {
    if (this.at >= this.size) throw damaged();
    if (this.at - this.chunkAt >= this.chunk.length || this.at < this.chunkAt) {
      this.chunk = this.readAt(this.at, Math.min(4096, this.size - this.at)); this.chunkAt = this.at;
    }
    return this.chunk[this.at++ - this.chunkAt];
  }
  take(length) {
    if (length > this.size - this.at) throw damaged();
    const out = this.readAt(this.at, length);
    this.at += length;
    return out;
  }
  readAt(offset, length) {
    const out = Buffer.allocUnsafe(length);
    for (let done = 0; done < length;) {
      const got = fs.readSync(this.fd, out, done, length - done, offset + done);
      if (!got) throw damaged();
      done += got;
    }
    return out;
  }
  close() { fs.closeSync(this.fd); }
}
PatchFile.prototype.number = Bytes.prototype.number;

// The patch's own header: { secondary: its packing's id or 0, app: the text xdelta3 keeps of the two files' names }.
function readHeader(patch) {
  if (patch.size < 5 || patch.byte() !== 0xd6 || patch.byte() !== 0xc3 || patch.byte() !== 0xc4) throw new Error('That file is not an xdelta patch.');
  if (patch.byte() !== 0) throw unsupported('a newer version');
  const flags = patch.byte();
  if (flags & ~(SECONDARY | CODE_TABLE | APP_HEADER)) throw damaged();
  const secondary = flags & SECONDARY ? patch.byte() : 0;
  if (flags & CODE_TABLE) throw unsupported('its own code table');
  const app = flags & APP_HEADER ? Buffer.from(patch.take(patch.number())).toString('utf8') : '';
  return { secondary, app };
}

// What a patch file says of itself, without applying it.
function describe(file) {
  const patch = new PatchFile(file);
  try {
    const { secondary, app } = readHeader(patch);
    const [target = '', , source = ''] = app.split('/');
    return { size: patch.size, secondary, target, source };
  } finally { patch.close(); }
}

// Reads the old file through a cache of its blocks: a window's copies are mostly small and near one another.
function cachedReader(read, size) {
  const blocks = new Map();
  const block = index => {
    let data = blocks.get(index);
    if (data) blocks.delete(index);
    else {
      data = read(index * BLOCK, Math.min(BLOCK, size - index * BLOCK));
      if (blocks.size >= BLOCKS) blocks.delete(blocks.keys().next().value);
    }
    blocks.set(index, data);
    return data;
  };
  return (offset, length, out, at) => {
    while (length > 0) {
      const index = Math.floor(offset / BLOCK), within = offset - index * BLOCK, take = Math.min(length, BLOCK - within);
      const data = block(index);
      if (take < 32) for (let i = 0; i < take; i++) out[at + i] = data[within + i];
      else out.set(data.subarray(within, within + take), at);
      offset += take; at += take; length -= take;
    }
  };
}

// The patch's windows in order, each applied: visit(bytes, offset) with the new file's bytes (only good until it
// returns). `source`: { size, read(offset, length) }. `onProgress(done, total)` counts the patch's own bytes.
// An error whose `wrongSource` is true: the old file is not the one the patch was made from.
function applyWindows(patchFile, source, visit, onProgress = null) {
  const patch = new PatchFile(patchFile);
  try {
    const { secondary } = readHeader(patch);
    if (secondary && secondary !== 2) throw unsupported(`secondary compression ${secondary}`);
    const copySource = cachedReader(source.read, source.size);
    const streams = [null, null, null];
    const near = new Float64Array(4), same = new Float64Array(768);
    let window = Buffer.alloc(0), offset = 0;
    const wrong = () => Object.assign(new Error('The patch does not fit this file: it was made from a different one.'), { wrongSource: true });

    while (patch.at < patch.size) {
      const flags = patch.byte();
      if (flags & ~(FROM_SOURCE | FROM_TARGET | CHECKSUM)) throw damaged();
      if (flags & FROM_TARGET) throw unsupported('copies from the new file');
      const segment = flags & FROM_SOURCE ? patch.number() : 0, segmentAt = flags & FROM_SOURCE ? patch.number() : 0;
      const encoded = patch.number(), body = patch.at;
      if (encoded > patch.size - body) throw damaged();
      const size = patch.number();
      if (size > MAX_WINDOW) throw unsupported('its windows are too large');
      const packed = patch.byte(), lengths = [patch.number(), patch.number(), patch.number()];
      if (packed > 7 || (packed && !secondary)) throw damaged();
      const checksum = flags & CHECKSUM ? patch.take(4).readUInt32BE(0) : null;
      if (patch.at + lengths[0] + lengths[1] + lengths[2] !== body + encoded) throw damaged();
      const [data, codes, addresses] = lengths.map((length, i) => {
        const section = new Bytes(patch.take(length));
        if (!(packed & 1 << i)) return section;
        const full = section.number();
        if (full > MAX_WINDOW) throw damaged();
        streams[i] ||= new Lzma2Stream();
        return new Bytes(streams[i].decode(section.take(length - section.at), full));
      });

      if (window.length < size) window = Buffer.allocUnsafe(size);
      const out = window;
      near.fill(0); same.fill(0);
      let nextNear = 0, pos = 0;
      while (codes.at < codes.data.length) {
        const code = codes.data[codes.at++] * 6;
        for (let half = code; half < code + 6; half += 3) {
          const type = TABLE[half];
          if (type === NOTHING) continue;
          let length = TABLE[half + 1] || codes.number();
          if (length > size - pos) throw damaged();
          if (type === ADD) {
            if (length < 32) { if (data.at + length > data.data.length) throw damaged(); while (length--) out[pos++] = data.data[data.at++]; }
            else { out.set(data.take(length), pos); pos += length; }
          } else if (type === RUN) { out.fill(data.byte(), pos, pos + length); pos += length; }
          else {
            const mode = TABLE[half + 2], here = segment + pos;
            let address;
            if (mode === 0) address = addresses.number();
            else if (mode === 1) address = here - addresses.number();
            else if (mode < 6) address = near[mode - 2] + addresses.number();
            else address = same[(mode - 6) * 256 + addresses.byte()];
            if (address < 0 || address >= here) throw damaged();
            near[nextNear] = address; nextNear = (nextNear + 1) & 3;
            same[address % 768] = address;
            if (address < segment) {
              if (address + length > segment) throw damaged();
              // (each copy, not the window's whole range: xdelta3 can give a range past the file's end)
              if (segmentAt + address + length > source.size) throw wrong();
              copySource(segmentAt + address, length, out, pos);
              pos += length;
            } else {
              let from = address - segment;
              if (length >= 32 && from + length <= pos) { out.copyWithin(pos, from, from + length); pos += length; }
              else while (length--) out[pos++] = out[from++];
            }
          }
        }
      }
      if (pos !== size || data.at !== data.data.length || addresses.at !== addresses.data.length) throw damaged();
      const bytes = out.subarray(0, size);
      if (checksum !== null && adler32(bytes) !== checksum) throw segment ? wrong() : damaged();
      visit(bytes, offset);
      offset += size;
      onProgress?.(patch.at, patch.size);
    }
    return offset;
  } finally { patch.close(); }
}

// Applies a patch to `source` (as applyWindows takes it) into a new file; a failed one leaves no file behind.
// Returns the new file's size.
function applyPatch(patchFile, source, target, onProgress = null) {
  const fd = fs.openSync(target, 'wx');
  let done = false;
  try {
    const size = applyWindows(patchFile, source, (bytes, offset) => {
      for (let at = 0; at < bytes.length;) at += fs.writeSync(fd, bytes, at, bytes.length - at, offset + at);
    }, onProgress);
    done = true;
    return size;
  } finally {
    fs.closeSync(fd);
    if (!done) fs.rmSync(target, { force: true });
  }
}

module.exports = { describe, applyWindows, applyPatch, adler32 };
