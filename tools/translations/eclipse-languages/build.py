import json, re, glob, sys, polib
sys.path.insert(0, '/home/claude/sv-common')
import fludd
import os
lang = sys.argv[1]
class names:
    swedish = staticmethod(lambda t: t)   # the place names are written in each language's own
ECL_FLUDD = {int(k): v for k, v in json.load(open(f'/home/claude/eclang/ecl_fludd_{lang}.json')).items()} if os.path.exists(f'/home/claude/eclang/ecl_fludd_{lang}.json') else {}
sun = json.load(open(f'/home/claude/eclang/official-{lang}.json'))
where = json.load(open(f'/home/claude/eclang/where-{lang}.json'))
from_pack = {k for k, v in sun.items() if v}   # Nintendo's (or the pack's) own lines: not stored, the build reads them from the pack
for k, v in json.load(open('/home/claude/eclang/extra.json'))[lang].items():
    if not sun.get(k): sun[k] = v   # only where the pack has no line
new = json.load(open('/home/claude/sv-eclipse/new.json')); allent = json.load(open('/home/claude/sv-eclipse/eclipse.json'))
for e in allent:
    if e['sv']:
        e['sv'] = sun.get(e['en'], '')
        if not e['sv']: print('no Sunshine line for', repr(e['en'][:40]))
TAG = re.compile(r'(\{[^}]*\})')
def tw(t):
    if re.match(r'\{(A|B|X|Y|Z|L|R|C|left|right|left2|right2)\}', t): return 2
    if t.startswith('{value'): return 3
    return 0
def width(l): return sum(tw(p) if p.startswith('{') else len(p) for p in TAG.split(l) if p)
def W(s): return max((width(l) for l in s.split('\n')), default=0)
PL = {ord(c): None for c in ('ąćęłńśźżĄĆĘŁŃŚŹŻ' if lang == 'pl' else '')}
def cap_for(en):
    a = W(en); n = en.count('\n')
    if n == 0 or (n == 1 and en.endswith('\n')): return None
    if a <= 16: return a + 1
    if a >= 26: return min(a + 3, 26)
    return max(a + 2, 23)
def wrap_par(lines, cap):
    words = ' '.join(lines).split(' '); out = []; cur = ''
    for w in words:
        if not w: continue
        t = cur + ' ' + w if cur else w
        if width(t) <= cap or not cur: cur = t
        else: out.append(cur); cur = w
    if cur: out.append(cur)
    return out
def rewrap(s, cap):
    lines = s.split('\n'); res = []; par = []
    for l in lines + [None]:
        if l is None or l == '':
            if par:
                res += wrap_par(par, cap) if max(width(x) for x in par) > cap else par
                par = []
            if l is not None: res.append('')
        else: par.append(l)
    return '\n'.join(res)
sv = {}
for f in sorted(glob.glob(f'/home/claude/eclang/ecl/{lang}/b*.txt')):
    for line in open(f, encoding='utf-8'):
        line = line.rstrip('\n')
        if not line: continue
        i, _, t = line.partition('|'); sv[int(i)] = t
errs = []; out = {}
for i, e in enumerate(new):
    en = e['en']
    if i not in sv: errs.append((i, 'missing')); continue
    t = sv[i]; nowrap = t.startswith('~')
    if nowrap: t = t[1:]
    t = names.swedish(t.replace('⏎', '\n'))
    t = t.replace('« ', '"').replace(' »', '"')
    for q in '«»„“”': t = t.replace(q, '"')   # the games' own text quotes with " only
    t = re.sub(r' ([!?:;»])', '\u00a0\\1', t).replace('« ', '«\u00a0')   # French: no line break before ! ? : ;
    t = t.strip('\n')
    lead = len(en) - len(en.lstrip('\n')); trail = len(en) - len(en.rstrip('\n'))
    core = en.strip('\n')
    t = '\n' * lead + t + '\n' * trail
    cap = cap_for(core)
    if cap and not nowrap and '\n' not in t.strip('\n') or (cap and not nowrap and W(t) > cap):
        t = '\n' * lead + rewrap(t.strip('\n'), cap) + '\n' * trail
    a = [x for x in TAG.findall(en) if not x.startswith('{choice')]
    b = [x for x in TAG.findall(t) if not x.startswith('{choice')]
    if a != b: errs.append((i, 'tags', a, b))
    if ('{choice1' in en) != ('{choice1' in t): errs.append((i, 'choice'))
    for c in re.findall(r'\{choice\d:([^}]*)\}', t):
        if len(c.encode('cp1252')) > 16: errs.append((i, 'choice long'))
    try: TAG.sub('', t).translate(PL).encode('cp1252')
    except UnicodeEncodeError as x: errs.append((i, 'cp1252', str(x)))
    if not nowrap and any(r.startswith('data/scene/') for r in e['refs']):
        t = fludd.layout_pages(t)
    if any(r.startswith('data/common.szs/2d/balloon.bmg:') for r in e['refs']):
        o = ECL_FLUDD.get(i)
        t = ('\n' * lead + names.swedish(o).replace('⏎', '\n') + '\n' * trail) if o else fludd.wrap(t)
        if not fludd.fits(t.replace('\u00a0', ' ')): errs.append((i, 'fludd', t.replace('\n', '⏎')))
    out[en] = t.replace('\u00a0', ' ')
print('errors', len(errs)); [print(x) for x in errs[:40]]
po = polib.POFile(); po.metadata = {'Content-Type': 'text/plain; charset=UTF-8', 'Language': lang, 'Last-Translator': 'Allebale'}
n = 0
pack_lines = {}
for e in allent:
    s = names.swedish(e['sv']) or out.get(e['en'], '')
    if e['sv'] and e['en'] in from_pack:
        pack_lines[e['en']] = where[e['en']]; s = ''
    # the Sunshine lines are the language's own (the official translation, or its pack's), kept as they are
    if s: n += 1
    po.append(polib.POEntry(msgid=e['en'], msgstr=s, occurrences=[tuple(r.rsplit(':', 1)) for r in e['refs']]))
po.save(f'/home/claude/eclang/out/{lang}/eclipse.po')
json.dump(dict(sorted(pack_lines.items())), open(f'/home/claude/eclang/out/{lang}/sunshine.json', 'w'), ensure_ascii=False, indent=0)
print('from the Sunshine pack', len(pack_lines)); print('translated', n, 'of', len(allent))
