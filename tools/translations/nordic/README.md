# Danish and Norwegian text

The translations, line by line as the Swedish ones (`sun/<code>/bNN.txt` for Sunshine, by text.pot's
order; `ecl/<code>/bNN.txt` for Eclipse's own lines, by eclipse/new.json's), newlines as ⏎.
`check.py sun|ecl` compares them with the Swedish (ids, tags, answers). `build_sun.py da` makes
the Sunshine text.po (level names, fixed lines, FLUDD's balloon, speech pages), then `build_ecl.py da`
Eclipse's (its Sunshine lines from that text.po). The paths are the workspace's they were made in.
