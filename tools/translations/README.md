# The packs' pictures (Swedish, Danish, Norwegian)

`make.py` draws a pack's pictures (scripts/translations/<code>/pictures; sv, da or nb: `PACK_LANG=da`, each language's words in its WORDS) in the style of the
game's own, read from the translation kit's English PNGs (its `images/`, path in render.py's KIT),
with the fonts Luckiest Guy and Nunito (SIL Open Font License, npm @fontsource/luckiest-guy and
@fontsource/nunito; paths in render.py). `python3 make.py`, then `python3 -c "import make; make.export('../../scripts/translations/sv/pictures')"`,
and set the catalog's md5 (src/language-packs.json; the catalog test says the right one).
