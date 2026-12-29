'use strict';
// A translation in letters the game's own fonts lack (Cyrillic, Arabic, Hindi, Korean, Japanese, Chinese) has its fonts
// with codes of its own. The game shows custom levels' names, and mods' lines in the speech balloons, in them when the
// installed pack has letters.txt, a line a letter: "<letter> <code>". It is written here from language-letters.json (scripts/language-letters.py), for the pack
// release it was made from only: another's codes may differ, and the game then shows the names in English.
const fs = require('fs');
const path = require('path');

const LETTERS = require('./language-letters.json');

function writeLanguageLetters(directory, code) {
  const list = LETTERS[code], file = path.join(directory, 'letters.txt');
  let installed;
  try { installed = JSON.parse(fs.readFileSync(path.join(directory, '.release'), 'utf8')); } catch (_) { return false; }
  if (!list || installed.md5 !== list.md5) return false;
  const text = Object.entries(list.letters).map(([letter, number]) => `${letter} ${number}\n`).join('');
  try { if (fs.readFileSync(file, 'utf8') === text) return true; } catch (_) { /* not there yet */ }
  fs.writeFileSync(file, text);
  return true;
}

module.exports = { LETTERS, writeLanguageLetters };
