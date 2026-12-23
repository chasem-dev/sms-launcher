'use strict';

// LZMA2 in an .xz stream, unpacked a piece at a time, as xdelta3 packs a patch's sections: each kind of section is one
// .xz stream that carries on from window to window, flushed (never ended) after each. So a decoder is kept for as
// long as the patch is read, and each call unpacks the next section, whose unpacked size the patch gives.

const MAX_DICTIONARY = 128 << 20; // xz's largest preset (-9) has 64 MB
const damaged = () => new Error('The patch file is damaged.');
const unsupported = what => new Error(`The patch is packed in a way the launcher can't read (${what}).`);

const TOP = 1 << 24;
const HALF = 1024; // a probability of one half, of 2048

class Lzma2Stream {
  constructor() {
    this.started = false;
    this.size = 0;        // of the dictionary
    this.buf = null;      // what was unpacked last (up to a dictionary of it), then the section being unpacked
    this.pos = 0;         // where the next byte goes
    this.base = 0;        // where the dictionary starts: matches never reach before it
    this.total = 0;       // bytes unpacked since the dictionary was last reset
    this.needDictionary = true; this.needProps = true; this.needState = true;
    this.lc = 0; this.lp = 0; this.pb = 0;
    this.state = 0; this.reps = [0, 0, 0, 0];
    this.literal = null;
    this.isMatch = new Uint16Array(12 << 4); this.isRep = new Uint16Array(12);
    this.isRep0 = new Uint16Array(12); this.isRep1 = new Uint16Array(12); this.isRep2 = new Uint16Array(12);
    this.isRep0Long = new Uint16Array(12 << 4);
    this.slot = new Uint16Array(4 << 6); this.special = new Uint16Array(128); this.align = new Uint16Array(16);
    // choice, choice 2, then low (16 x 8), mid (16 x 8) and high (256)
    this.length = new Uint16Array(2 + 128 + 128 + 256); this.repLength = new Uint16Array(2 + 128 + 128 + 256);
  }

  // The .xz stream's and its only block's headers; returns where the packed data starts.
  start(data) {
    if (data.length < 24 || data[0] !== 0xfd || data[1] !== 0x37 || data[2] !== 0x7a || data[3] !== 0x58 || data[4] !== 0x5a || data[5] !== 0) throw damaged();
    const header = 12, size = (data[header] + 1) * 4;
    if (data[header] === 0 || header + size > data.length) throw damaged();
    // one filter, no sizes given: LZMA2 (0x21) with one byte of settings, its dictionary's size
    if (data[header + 1] !== 0 || data[header + 2] !== 0x21 || data[header + 3] !== 1) throw unsupported('xz filters');
    const bits = data[header + 4];
    if (bits > 40) throw damaged();
    this.size = bits === 40 ? 0xffffffff : (2 | (bits & 1)) * 2 ** ((bits >> 1) + 11);
    if (this.size > MAX_DICTIONARY) throw unsupported('its dictionary is too large');
    this.started = true;
    return header + size;
  }

  // Room for `size` more bytes, keeping the dictionary's worth before them.
  room(size) {
    const keep = Math.min(this.pos - this.base, this.size), from = this.pos - keep;
    if (!this.buf || this.buf.length < keep + size) {
      const next = new Uint8Array(this.size + size);
      if (this.buf) next.set(this.buf.subarray(from, this.pos));
      this.buf = next;
    } else if (this.pos + size > this.buf.length) this.buf.copyWithin(0, from, this.pos);
    else return;
    this.base = 0; this.pos = keep;
  }

  // The next section: `size` bytes unpacked from `data` (all of it). The bytes are only good until the next call.
  decode(data, size) {
    let at = this.started ? 0 : this.start(data);
    this.room(size);
    const start = this.pos, end = start + size;
    while (at < data.length) {
      const control = data[at++];
      if (control === 0 || (control > 2 && control < 0x80)) throw damaged();
      if (control === 1 || control >= 0xe0) { this.base = this.pos; this.total = 0; this.needDictionary = false; }
      else if (this.needDictionary) throw damaged();
      if (control < 0x80) { // stored as it is
        if (at + 2 > data.length) throw damaged();
        const count = (data[at] << 8 | data[at + 1]) + 1; at += 2;
        if (at + count > data.length || this.pos + count > end) throw damaged();
        this.buf.set(data.subarray(at, at + count), this.pos);
        at += count; this.pos += count; this.total += count;
        continue;
      }
      if (at + 4 > data.length) throw damaged();
      const count = ((control & 0x1f) << 16 | data[at] << 8 | data[at + 1]) + 1, packed = (data[at + 2] << 8 | data[at + 3]) + 1;
      at += 4;
      if (control >= 0xc0) {
        const props = data[at++];
        if (!(props < 225)) throw damaged();
        this.pb = Math.floor(props / 45); this.lp = Math.floor(props % 45 / 9); this.lc = props % 9;
        if (this.lc + this.lp > 4) throw damaged();
        this.literal = new Uint16Array(0x300 << (this.lc + this.lp));
        this.needProps = false;
      } else if (this.needProps) throw damaged();
      if (control >= 0xa0) this.reset();
      else if (this.needState) throw damaged();
      if (at + packed > data.length || this.pos + count > end || packed < 5) throw damaged();
      this.chunk(data, at, at + packed, this.pos + count);
      at += packed;
    }
    if (this.pos !== end) throw damaged();
    return this.buf.subarray(start, end);
  }

  reset() {
    for (const probs of [this.literal, this.isMatch, this.isRep, this.isRep0, this.isRep1, this.isRep2, this.isRep0Long,
      this.slot, this.special, this.align, this.length, this.repLength]) probs.fill(HALF);
    this.state = 0; this.reps = [0, 0, 0, 0]; this.needState = false;
  }

  // One LZMA chunk: data[at..stop) unpacked up to `end` of the buffer.
  chunk(data, at, stop, end) {
    const { buf, literal, isMatch, isRep, isRep0, isRep1, isRep2, isRep0Long, slot, special, align, lc, base } = this;
    const posMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1, start = this.pos, total = this.total, dictionary = this.size;
    let pos = start, state = this.state, [rep0, rep1, rep2, rep3] = this.reps;
    if (data[at] !== 0) throw damaged();
    let code = (data[at + 1] << 24 | data[at + 2] << 16 | data[at + 3] << 8 | data[at + 4]) >>> 0, range = 0xffffffff;
    at += 5;

    // (reading past the chunk's end gives zeros; `at` says so afterwards)
    const bit = (probs, i) => {
      const p = probs[i], bound = (range >>> 11) * p;
      let out;
      if (code < bound) { range = bound; probs[i] = p + (2048 - p >> 5); out = 0; }
      else { range -= bound; code -= bound; probs[i] = p - (p >> 5); out = 1; }
      if (range < TOP) { range = range << 8 >>> 0; code = (code << 8 | data[at++]) >>> 0; }
      return out;
    };
    const tree = (probs, offset, bits) => {
      let m = 1;
      for (let i = 0; i < bits; i++) m = m << 1 | bit(probs, offset + m);
      return m - (1 << bits);
    };
    const reverse = (probs, offset, bits) => {
      let m = 1, out = 0;
      for (let i = 0; i < bits; i++) { const b = bit(probs, offset + m); m = m << 1 | b; out |= b << i; }
      return out;
    };
    const lengthOf = (probs, posState) => {
      if (!bit(probs, 0)) return 2 + tree(probs, 2 + (posState << 3), 3);
      if (!bit(probs, 1)) return 10 + tree(probs, 130 + (posState << 3), 3);
      return 18 + tree(probs, 258, 8);
    };

    while (pos < end) {
      const here = total + (pos - start), posState = here & posMask;
      if (!bit(isMatch, (state << 4) + posState)) {
        const previous = pos > base ? buf[pos - 1] : 0;
        const probs = 0x300 * (((here & lpMask) << lc) + (previous >> (8 - lc)));
        let symbol = 1;
        if (state >= 7) {
          if (rep0 >= pos - base) throw damaged();
          let match = buf[pos - rep0 - 1], offset = 0x100;
          while (symbol < 0x100) {
            match <<= 1;
            const matchBit = match & offset, b = bit(literal, probs + offset + matchBit + symbol);
            symbol = symbol << 1 | b;
            offset &= b ? matchBit : ~matchBit;
          }
        } else while (symbol < 0x100) {
          const i = probs + symbol, p = literal[i], bound = (range >>> 11) * p;
          if (code < bound) { range = bound; literal[i] = p + (2048 - p >> 5); symbol <<= 1; }
          else { range -= bound; code -= bound; literal[i] = p - (p >> 5); symbol = symbol << 1 | 1; }
          if (range < TOP) { range = range << 8 >>> 0; code = (code << 8 | data[at++]) >>> 0; }
        }
        buf[pos++] = symbol;
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        continue;
      }
      let length;
      if (!bit(isRep, state)) {
        rep3 = rep2; rep2 = rep1; rep1 = rep0;
        length = lengthOf(this.length, posState);
        state = state < 7 ? 7 : 10;
        const s = tree(slot, Math.min(length - 2, 3) << 6, 6);
        if (s < 4) rep0 = s;
        else {
          const bits = (s >> 1) - 1;
          rep0 = (2 | s & 1) << bits >>> 0;
          if (s < 14) rep0 += reverse(special, rep0 - s, bits);
          else {
            let direct = 0;
            for (let i = 4; i < bits; i++) {
              range >>>= 1;
              if (code >= range) { code -= range; direct = direct * 2 + 1; } else direct *= 2;
              if (range < TOP) { range = range << 8 >>> 0; code = (code << 8 | data[at++]) >>> 0; }
            }
            rep0 += direct * 16 + reverse(align, 0, 4);
          }
        }
      } else {
        if (!bit(isRep0, state)) {
          if (!bit(isRep0Long, (state << 4) + posState)) {
            if (rep0 >= pos - base) throw damaged();
            buf[pos] = buf[pos - rep0 - 1]; pos++;
            state = state < 7 ? 9 : 11;
            continue;
          }
        } else {
          let distance;
          if (!bit(isRep1, state)) distance = rep1;
          else {
            if (!bit(isRep2, state)) distance = rep2;
            else { distance = rep3; rep3 = rep2; }
            rep2 = rep1;
          }
          rep1 = rep0; rep0 = distance;
        }
        length = lengthOf(this.repLength, posState);
        state = state < 7 ? 8 : 11;
      }
      if (rep0 >= pos - base || rep0 >= dictionary || pos + length > end) throw damaged();
      let from = pos - rep0 - 1;
      while (length--) buf[pos++] = buf[from++];
    }
    if (at !== stop || code !== 0) throw damaged();
    this.pos = pos; this.total = total + (end - start); this.state = state; this.reps = [rep0, rep1, rep2, rep3];
  }
}

module.exports = { Lzma2Stream };
