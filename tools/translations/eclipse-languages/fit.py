# fit.py lang: short_<lang>.txt (idx|text) wrapped to FLUDD's balloon into ecl_fludd_<lang>.json; prints what does not fit
import json,sys,re
sys.path.insert(0,'/home/claude/sv-common'); import fludd
lang=sys.argv[1]; out={}; bad=0
for l in open(f'short_{lang}.txt',encoding='utf8'):
  l=l.rstrip('\n')
  if not l: continue
  i,_,t=l.partition('|'); t=t.replace('⏎','\n')
  if lang=='fr': t=re.sub(r' ([!?:;])','\u00a0\\1',t)
  w=fludd.wrap(t) if '\n' not in t else t
  w2=w.replace('\u00a0',' ')
  if not fludd.fits(w2): print('NO',i,w2.replace('\n','⏎')); bad+=1
  out[i]=w2.replace('\n','⏎')
json.dump(out,open(f'ecl_fludd_{lang}.json','w'),ensure_ascii=False,indent=0)
print(lang,'overrides',len(out),'not fitting',bad)
