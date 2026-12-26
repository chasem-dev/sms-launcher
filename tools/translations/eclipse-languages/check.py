import sys,re,glob
# check.py fr,de [N...]: Eclipse batches against the Swedish (ids, tags, choices, letters)
kind='ecl'; LANGS=sys.argv[1].split(','); ns=[int(x) for x in sys.argv[2:]]
src={'sun':'/home/claude/sv-translation/sv','ecl':'/home/claude/sv-eclipse/sv'}[kind]
TAG=re.compile(r'\{[^}]*\}')
def load(p):
    d={}
    for l in open(p,encoding='utf8'):
        l=l.rstrip('\n')
        if not l: continue
        i,_,t=l.partition('|'); d[int(i)]=t
    return d
bad=0
files=sorted(glob.glob(f'{src}/b*.txt')) if not ns else [f'{src}/b{n:02d}.txt' for n in ns]
for f in files:
    b=f[-7:]; sv=load(f)
    for lang in LANGS:
        p=f'{kind}/{lang}/{b}'
        try: t=load(p)
        except FileNotFoundError: print('missing',p); bad+=1; continue
        if set(t)!=set(sv): print(p,'ids differ',sorted(set(sv)^set(t))[:10]); bad+=1
        for i,s in sv.items():
            x=t.get(i)
            if x is None: continue
            a=[g for g in TAG.findall(s) if not g.startswith('{choice')]; c=[g for g in TAG.findall(x) if not g.startswith('{choice')]
            if a!=c: print(p,i,'tags',a,c); bad+=1
            if s.count('{choice')!=x.count('{choice'): print(p,i,'choice'); bad+=1
            if s.startswith('~')!=x.startswith('~'): print(p,i,'~'); bad+=1
            if s.startswith('⏎')!=x.startswith('⏎') or s.endswith('⏎')!=x.endswith('⏎'): print(p,i,'edge'); bad+=1
            for ch in re.findall(r'\{choice\d:([^}]*)\}',x):
                if len(ch)>16: print(p,i,'choice long',ch); bad+=1
            try: TAG.sub('',x).replace('⏎','').translate({ord(c):None for c in ('ąćęłńśźżĄĆĘŁŃŚŹŻ' if lang=='pl' else '')}).encode('cp1252')
            except UnicodeEncodeError as e: print(p,i,'letter',e); bad+=1
print('problems',bad)
