#!/usr/bin/env python3
"""src/language-letters.json: the letters of each translation in src/language-packs.json whose own fonts the game needs a
list for (letters.json in its zip), so a custom level's name can be shown in them (src/language-letters.js). Run it when
such a pack's "md5" changes: python3 scripts/language-letters.py [folder with the zips already downloaded]"""
import hashlib
import io
import json
import os
import re
import sys
import urllib.request
import zipfile

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src')
packs = json.load(open(os.path.join(ROOT, 'language-packs.json'), encoding='utf-8'))['languages']
out = {}
for code, entry in packs.items():
    for key, pack in ((code, entry), (code + '-eclipse', entry.get('eclipse'))):
        if not pack or not pack.get('build'):
            continue
        url = pack['buildUrl']
        path = os.path.join(sys.argv[1], url.rsplit('/', 1)[1]) if len(sys.argv) > 1 else ''
        data = open(path, 'rb').read() if os.path.isfile(path) else b''
        if hashlib.md5(data).hexdigest() != pack['md5']:
            data = urllib.request.urlopen(url).read()
        if hashlib.md5(data).hexdigest() != pack['md5']:
            sys.exit('%s: %s is not the zip the list names' % (key, url))
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            name = next((n for n in z.namelist() if re.fullmatch(r'(?:[^/]+/)?letters\.json', n)), None)
            if name:
                d = json.loads(z.read(name).decode('utf-8'))
                codes = d['codes']
                if 'on' in d:       # (Turkish: a few letters of its own, the disc's accented ones kept)
                    codes = {**{bytes([c]).decode('cp1252'): c for c in (0x8A, 0x8E, 0x9A, 0x9E, *range(0xC0, 0x100)) if c not in codes.values()}, **codes}
                out[key] = {'md5': pack['md5'], 'letters': {k: v for k, v in codes.items() if v >= 0x80}}
                print(key, len(out[key]['letters']))
with open(os.path.join(ROOT, 'language-letters.json'), 'w', encoding='utf-8') as f:
    f.write('{\n' + ',\n'.join('%s: %s' % (json.dumps(k), json.dumps(v, ensure_ascii=False, separators=(',', ':'))) for k, v in out.items()) + '\n}\n')
