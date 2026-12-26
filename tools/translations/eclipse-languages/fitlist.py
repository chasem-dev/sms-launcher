import json,sys,re,glob
sys.path.insert(0,'/home/claude/sv-common'); import fludd
new=json.load(open('/home/claude/sv-eclipse/new.json'))
lang=sys.argv[1]
tr={}
for f in glob.glob(f'ecl/{lang}/b*.txt'):
  for l in open(f):
    l=l.rstrip('\n')
    if l: i,_,t=l.partition('|'); tr[int(i)]=t
ov={}
try: ov={int(k):v for k,v in json.load(open(f'ecl_fludd_{lang}.json')).items()}
except FileNotFoundError: pass
for i,e in enumerate(new):
  if not any(r.startswith('data/common.szs/2d/balloon.bmg:') for r in e['refs']): continue
  t=tr[i].lstrip('~').replace('⏎','\n')
  if lang=='fr': t=re.sub(r' ([!?:;»])','\u00a0\\1',t)
  w=fludd.wrap(t) if i not in ov else ov[i].replace('⏎','\n')
  if not fludd.fits(w.replace('\u00a0',' ')):
    print(f'{i}|{tr[i]}   <<EN: {e["en"].replace(chr(10)," ")}')
