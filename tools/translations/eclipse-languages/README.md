# Super Mario Eclipse in French, German, Spanish, Italian, Polish and Portuguese (Brasil)

Eclipse's own lines (1196) translated here, `ecl/<code>/bNN.txt` (`id|text`, ⏎ a new line), checked with
`check.py <codes> [N...]` against the Swedish batches' ids, tags and choices.

The lines Eclipse shares with Sunshine are not stored: each comes from that language's Sunshine pack
(Nintendo's own for fr de es it, the community's for pl pt-br) when the launcher builds the pack.
`official.py` finds each line's place in the pack (`where-<code>.json`); `build.py <code>` writes
`text.po` (Eclipse's lines; the shared ones empty) and `sunshine.json` (their places in the pack).
`extra.json`: lines the packs lack. `short_<code>.txt` / `fit.py <code>`: FLUDD's lines made to fit his
balloon (`ecl_fludd_<code>.json`). Pictures: `../pal_eclipse.py`.
