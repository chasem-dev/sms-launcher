'use strict';
// A translation in letters the game's own fonts lack (Cyrillic, Arabic, Hindi, Korean, Japanese, Chinese) has its fonts
// with codes of its own. The game shows custom levels' names, and mods' lines in the speech balloons, in them when the
// installed pack has letters.txt, a line a letter: "<letter> <code>". It is written here from language-letters.json (scripts/language-letters.py), for the pack
// release it was made from only: another's codes may differ, and the game then shows the names in English.
const fs = require('fs');
const path = require('path');

const LETTERS = require('./language-letters.json');

// `source`: the folder of a translation the player installed that is built from the disc (custom-languages.js); its own
// letters.json has the codes then.
function lettersOf(directory, code, source) {
  if (source) {
    try { return JSON.parse(fs.readFileSync(path.join(source, 'letters.json'), 'utf8')).codes || null; } catch (_) { return null; }
  }
  const list = LETTERS[code];
  let installed;
  try { installed = JSON.parse(fs.readFileSync(path.join(directory, '.release'), 'utf8')); } catch (_) { return null; }
  return list && installed.md5 === list.md5 ? list.letters : null;
}

function writeLanguageLetters(directory, code, source = null) {
  const letters = lettersOf(directory, code, source), file = path.join(directory, 'letters.txt');
  if (!letters || !fs.existsSync(directory)) return false;
  const text = Object.entries(letters).map(([letter, number]) => `${letter} ${number}\n`).join('');
  try { if (fs.readFileSync(file, 'utf8') === text) return true; } catch (_) { /* not there yet */ }
  fs.writeFileSync(file, text);
  return true;
}

module.exports = { LETTERS, writeLanguageLetters };
