import os, sys
import polib, subprocess
subprocess.run(['python3','build_po.py'],check=True)
# level names in Swedish (sv-common/names.py)
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'common'))
import names
po = polib.pofile('text.po')
for e in po:
    e.msgstr = names.swedish(e.msgstr)
po.save('text.po')
subprocess.run(['python3','rewrap.py','--save'],check=True,stdout=subprocess.DEVNULL)
po=polib.pofile('text.po'); ents=[x for x in po if x.msgid]
fix={171:'Vägen till stora väderkvarnen',187:'Shadow Mario! Efter honom!',216:'Gooper Blooper bryter sig ut',262:'Till titelskärmen',
755:'Ska jag ta dig ut{choice1:Ja}{choice2:Nej}\ntill flygfältet?\nDet kostar 10 mynt...',
1325:'Välkommen till\nnyinvigningen av\nberg- och dalbanan!\nVi har ett spel där\nman spräcker ballonger\nmed vattenraketer!\nVill du prova?{choice1:Ja}{choice2:Nej}'}
for i,t in fix.items(): ents[i].msgstr=t
po.save('text.po')

# FLUDD's bubble: narrow and fixed (sv-common/fludd.py)
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'common'))
import fludd, sun_fludd
po = polib.pofile('text.po')
for e in po:
    idx = [int(o[1]) for o in e.occurrences if o[0] == 'common/balloon']
    if not idx or not e.msgstr:
        continue
    lead = len(e.msgid) - len(e.msgid.lstrip('\n')); trail = len(e.msgid) - len(e.msgid.rstrip('\n'))
    t = sun_fludd.OVR.get(idx[0])
    t = ('\n' * lead + names.swedish(t).replace('⏎', '\n') + '\n' * trail) if t else fludd.wrap(e.msgstr)
    assert fludd.fits(t), (idx, t)
    e.msgstr = t
po.save('text.po')

# people's speech bubbles: lines no wider than the game's own
po = polib.pofile('text.po')
for e in po:
    if e.msgstr and any(o[0].startswith('scene/') for o in e.occurrences) and not any(o[0] == 'common/balloon' for o in e.occurrences):
        e.msgstr = fludd.layout_pages(e.msgstr)
po.save('text.po')
