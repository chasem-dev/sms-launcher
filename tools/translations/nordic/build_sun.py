"""build_sun.py da|nb: the Sunshine text.po (out/<lang>/text.po), as sv-translation's build_po + finalize do Swedish."""
import sys, re, glob, json, subprocess, polib
sys.path.insert(0, '/home/claude/sv-common'); sys.path.insert(0, '/home/claude/nordic')
import fludd, names_nordic
lang = sys.argv[1]
OVR = json.load(open(f'fludd_{lang}.json')) if glob.glob(f'fludd_{lang}.json') else {}
po = polib.pofile('/home/claude/sv-translation/text.pot')
ents = [e for e in po if e.msgid]
tr = {}
for f in sorted(glob.glob(f'sun/{lang}/b*.txt')):
    for line in open(f, encoding='utf8').read().split('\n'):
        if not line.strip(): continue
        i, t = line.split('|', 1); tr[int(i)] = t.replace('⏎', '\n')
missing = [i for i in range(len(ents)) if i not in tr]
assert not missing, missing[:10]
for i, e in enumerate(ents):
    e.msgstr = names_nordic.localize(tr[i], lang) or e.msgid  # (a line of one space stays one)
po.metadata['Language'] = lang; po.metadata['Last-Translator'] = 'Allebale'
import os; os.makedirs(f'out/{lang}', exist_ok=True)
path = f'out/{lang}/text.po'
po.save(path)
# rewrap too-wide lines (sv-translation/rewrap.py, run on this file)
src = open('/home/claude/sv-translation/rewrap.py').read().replace("polib.pofile('text.po')", f"polib.pofile('{path}')").replace("po.save('text.po')", f"po.save('{path}')")
exec(compile(src, 'rewrap', 'exec'), {'__name__': 'rw', 'sys': type('S', (), {'argv': ['x', '--save']})})
po = polib.pofile(path)
# lines rewritten to fit (as finalize.py's fixes for Swedish)
FIX = {'da': {171: 'Vejen til den store mølle', 187: 'Shadow Mario! Efter ham!', 216: 'Gooper Blooper bryder løs',
              262: 'Til titelskærmen',
              755: 'Skal jeg tage dig ud{choice1:Ja}{choice2:Nej}\ntil flyvepladsen?\nDet koster 10 mønter...',
              1325: 'Velkommen til\ngenåbningen af\nrutsjebanen!\nVi har et spil, hvor\nman sprænger balloner\nmed vandraketter!\nVil du prøve?{choice1:Ja}{choice2:Nej}'},
       'nb': {171: 'Veien til store vindmølla', 187: 'Shadow Mario! Etter ham!', 216: 'Gooper Blooper bryter løs',
              262: 'Til tittelskjermen',
              755: 'Skal jeg ta deg ut{choice1:Ja}{choice2:Nei}\ntil flyplassen?\nDet koster 10 mynter...',
              1325: 'Velkommen til\ngjenåpningen av\nberg-og-dal-banen!\nVi har et spill der\nman sprenger ballonger\nmed vannraketter!\nVil du prøve?{choice1:Ja}{choice2:Nei}'}}[lang]
ents = [x for x in po if x.msgid]
for i, t in FIX.items(): ents[i].msgstr = t
bad = []
for e in po:
    idx = [int(o[1]) for o in e.occurrences if o[0] == 'common/balloon']
    if not idx or not e.msgstr: continue
    lead = len(e.msgid) - len(e.msgid.lstrip('\n')); trail = len(e.msgid) - len(e.msgid.rstrip('\n'))
    t = OVR.get(str(idx[0]))
    t = ('\n' * lead + names_nordic.localize(t, lang).replace('⏎', '\n') + '\n' * trail) if t else fludd.wrap(e.msgstr)
    if not fludd.fits(t): bad.append((idx[0], t.replace('\n', '⏎')))
    e.msgstr = t
for e in po:
    if e.msgstr and any(o[0].startswith('scene/') for o in e.occurrences) and not any(o[0] == 'common/balloon' for o in e.occurrences):
        e.msgstr = fludd.layout_pages(e.msgstr)
po.save(path)
print('FLUDD lines that do not fit:', len(bad))
for b in bad: print(' ', b)
