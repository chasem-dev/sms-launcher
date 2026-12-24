# Svenska (Swedish)

The Swedish translation the launcher carries (scripts/translations/sv for Super Mario Sunshine,
sv-eclipse for Super Mario Eclipse): text.po and pictures/, built from the player's own disc by
scripts/install-language.py. These are the tools it was made with.

- `make.py` and `make_eclipse.py` draw the pictures in the style of the game's own (render.py,
  tex.py), matching the English ones: the translation kit's images/ (KIT in render.py) and, for
  Eclipse, the Eclipse disc's (ECLIPSE_PICTURES, from eclipse/dump.py). Fonts: Luckiest Guy,
  Nunito and Fredoka (SIL Open Font License, npm @fontsource/*; paths in render.py and make.py).
  `python3 -c "import make, make_eclipse; make.export('../../scripts/translations/sv/pictures');
  make_eclipse.export('../../scripts/translations/sv-eclipse/pictures', '../../scripts/translations/sv/pictures')"`
- `common/`: the level names (names.py) and the line layout (fludd.py: FLUDD's fixed bubble,
  people's bubbles in pages of 3 lines), used by finalize.py (Sunshine) and eclipse/build.py.
- `eclipse/`: dump.py pulls Eclipse's text and pictures off its disc; extract.py makes the list
  of its lines; build.py makes sv-eclipse/text.po from the translations in eclipse/sv.

After changing a translation, set its md5 in src/language-packs.json (the catalog test names it).
