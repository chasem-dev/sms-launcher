"""official.py: each Sunshine line's text in a language pack (fr de es it pl pt-br), by its English
(text.pot's places in the US game; the packs' text files keep the US game's message order)."""
import sys, os, json, polib, zipfile, io
sys.path.insert(0, '/tmp/lsv/scripts/translation-kit')
from make_translation_kit import messages, tag_text
from make_language_packs import Rarc, yaz0_decode

def pack_files(code):
    z = zipfile.ZipFile(f'/tmp/lp/{code}.zip')
    return {n.split('/files/', 1)[1]: z.read(n) for n in z.namelist() if '/files/' in n and not n.endswith('/')}

def pack_path(kit):
    kind, name = kit.split('/', 1)
    if kind == 'common': return 'data/common.szs/2d/%s.bmg' % name
    if kind == 'scene': return 'data/scene/%s.szs/map/message.bmg' % name
    return {'option': 'data/option.szs/loadmessage.bmg', 'guide': 'data/guide.szs/guidemess.bmg',
            'subtitle': 'data/subtitle.szs/%s.bmg' % name, 'title': 'data/title.szs/marisun_stage.bmg'}[kind]

def official(code):
    files = pack_files(code)
    cache = {}
    def bmg(kit):
        if kit in cache: return cache[kit]
        kind, name = kit.split('/', 1)
        d = None
        if kind == 'common': d = files.get(f'data/common.szs/2d/{name}.bmg')
        elif kind == 'scene': d = files.get(f'data/scene/{name}.szs/map/message.bmg')
        else:
            arc, member = {'option': ('data/option.szs', '/loadmessage.bmg'), 'guide': ('data/guide.szs', '/guidemess.bmg'),
                           'subtitle': ('data/subtitle.szs', f'/{name}.bmg'), 'title': ('data/title.szs', '/marisun_stage.bmg')}[kind]
            loose = files.get(arc + member)
            if loose: d = loose
            elif arc in files:
                a = Rarc(yaz0_decode(files[arc]))
                d = a.get(member) if a.has(member) else None
        cache[kit] = {k: tag_text(t) for k, t in messages(d)} if d else None
        return cache[kit]
    out, loc = {}, {}
    for e in polib.pofile('/home/claude/sv-translation/text.pot'):
        if not e.msgid or e.msgid in out: continue
        for f, i in e.occurrences:
            m = bmg(f)
            if m is not None and int(i) in m:
                out[e.msgid] = m[int(i)]; loc[e.msgid] = '%s:%s' % (pack_path(f), i); break
    return out, loc

if __name__ == '__main__':
    for code in sys.argv[1:]:
        o, loc = official(code)
        json.dump(loc, open(f'where-{code}.json', 'w'), ensure_ascii=False, indent=0)
        if code == 'pl':   # the Polish letters sit in Windows-1250's slots (extra_letters.POLISH)
            from extra_letters import POLISH
            back = {bytes([v]).decode('cp1252', 'replace'): k for k, v in POLISH.items()}
            o = {k: ''.join(back.get(ch, ch) for ch in v) if True else v for k, v in o.items()}
        json.dump(o, open(f'official-{code}.json', 'w'), ensure_ascii=False, indent=0)
        print(code, len(o))
