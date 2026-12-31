'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LETTERS, writeLanguageLetters } = require('../src/language-letters');
const packs = require('../src/language-packs.json').languages;

test('the letters are those of the packs the launcher installs', () => {
  for (const [key, { md5, letters }] of Object.entries(LETTERS)) {
    const code = key.replace(/-eclipse$/, '');
    assert.equal(md5, key === code ? packs[code].md5 : packs[code].eclipse.md5, `${key}: run scripts/language-letters.py`);
    for (const [letter, number] of Object.entries(letters)) assert.ok(letter && !/\s$|^\s|\n/.test(letter.replace('\u3000', 'x')) && number >= 0x80 && number <= 0xFFFF, key);
  }
  for (const code of ['uk', 'ru', 'ko', 'ja', 'zh', 'hi', 'ar', 'fa', 'tr', 'el', 'cs', 'vi', 'th']) assert.ok(LETTERS[code] && LETTERS[`${code}-eclipse`], code);
});

test('letters.txt goes into the pack release they were made from, and no other', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letters-'));
  assert.equal(writeLanguageLetters(dir, 'ru'), false);
  fs.writeFileSync(path.join(dir, '.release'), JSON.stringify({ md5: '0'.repeat(32) }));
  assert.equal(writeLanguageLetters(dir, 'ru'), false);
  assert.ok(!fs.existsSync(path.join(dir, 'letters.txt')));
  fs.writeFileSync(path.join(dir, '.release'), JSON.stringify({ md5: LETTERS.ru.md5 }));
  assert.equal(writeLanguageLetters(dir, 'ru'), true);
  assert.match(fs.readFileSync(path.join(dir, 'letters.txt'), 'utf8'), /^А \d+$/m);
  assert.equal(writeLanguageLetters(dir, 'sv'), false);
  fs.rmSync(dir, { recursive: true });
});

test('a translation the player installed, built from the disc, gives its own letters', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'letters-')), source = fs.mkdtempSync(path.join(os.tmpdir(), 'source-'));
  assert.equal(writeLanguageLetters(dir, 'ja-own-eclipse', source), false);
  fs.writeFileSync(path.join(source, 'letters.json'), JSON.stringify({ two_byte: true, codes: { 村: 34000 } }));
  assert.equal(writeLanguageLetters(dir, 'ja-own-eclipse', source), true);
  assert.equal(fs.readFileSync(path.join(dir, 'letters.txt'), 'utf8'), '村 34000\n');
  // without a source, the letters.txt a finished pack came with stays
  assert.equal(writeLanguageLetters(dir, 'ja-own-eclipse'), false);
  assert.ok(fs.existsSync(path.join(dir, 'letters.txt')));
  for (const d of [dir, source]) fs.rmSync(d, { recursive: true });
});
