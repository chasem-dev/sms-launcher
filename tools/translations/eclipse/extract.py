import os, sys, json, re
K=os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'scripts', 'translation-kit')
sys.path.insert(0, K)
import types
pil=types.ModuleType('PIL')
for p in ('Image','ImageChops','ImageDraw','ImageFilter'):
    m=types.ModuleType('PIL.'+p); setattr(pil,p,m); sys.modules['PIL.'+p]=m
sys.modules['PIL']=pil
from make_translation_kit import messages, tag_text
import polib
sv={e.msgid:e.msgstr for e in polib.pofile(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'scripts', 'translations', 'sv', 'text.po')) if e.msgid}
entries={}  # text -> refs
bad=0
for base,_,fs in os.walk('/tmp/ecl/bmg'):
    for f in fs:
        p=os.path.join(base,f); rel=os.path.relpath(p,'/tmp/ecl/bmg')
        try: ms=messages(open(p,'rb').read())
        except Exception as e: bad+=1; print('bad',rel,e); continue
        for k,t in ms:
            if not t: continue
            try: s=tag_text(t)
            except Exception as e: bad+=1; print('tag',rel,k,e); continue
            entries.setdefault(s,[]).append('%s:%d'%(rel,k))
known={s:r for s,r in entries.items() if s in sv}
new={s:r for s,r in entries.items() if s not in sv}
print('unique',len(entries),'known from Sunshine',len(known),'new',len(new),'words new',sum(len(s.split()) for s in new))
json.dump([{'en':s,'refs':r,'sv':sv.get(s,'')} for s,r in sorted(entries.items(), key=lambda x:x[1][0])],open('eclipse.json','w'),ensure_ascii=False,indent=0)
