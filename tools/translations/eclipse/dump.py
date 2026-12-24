#!/usr/bin/env python3
"""Pull Super Mario Eclipse's text (every .bmg) and its menu pictures (.bti in
the disc's top-level archives) out of the Eclipse disc into eclipse-text.zip,
for translating. Only the game's own files go in, for the translator; don't
share the zip publicly.

usage: dump.py "Super Mario Eclipse v1.1.0.iso"
"""
import os, sys, zipfile
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', '..', 'scripts', 'translation-kit'))
from make_language_packs import Disc, Rarc, yaz0_decode


def archives(name, data, depth=0):
    """(path in the archive, data) of every file, nested archives opened."""
    d = yaz0_decode(data)
    if d[:4] != b'RARC' or depth > 3:
        return
    try:
        files = Rarc(d).files()
    except Exception as e:
        print('  could not open %s (%s)' % (name, e))
        return
    for p, e in files.items():
        yield p, e['data']
        if p.endswith(('.szs', '.arc')):
            for q, x in archives(name + p, e['data'], depth + 1):
                yield p + q, x


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    disc = Disc(sys.argv[1])
    print('Disc %s, %d files' % (disc.id, len(disc.files)))
    out = os.path.join(os.path.dirname(os.path.abspath(sys.argv[1])), 'eclipse-text.zip')
    texts = pics = 0
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in sorted(disc.files):
            low = path.lower()
            if low.endswith('.bmg'):
                z.writestr('bmg' + path, disc.read(path)); texts += 1
                continue
            if not low.endswith(('.szs', '.arc')):
                continue
            top = low.count('/') == 2 and low.startswith('/data/')
            for p, data in archives(path, disc.read(path)):
                if p.endswith('.bmg'):
                    z.writestr('bmg' + path + p, data); texts += 1
                elif top and p.endswith('.bti'):
                    z.writestr('bti' + path + p, data); pics += 1
    print('%d text files and %d pictures in %s' % (texts, pics, out))
    print('Send that file to Claude.')


if __name__ == '__main__':
    main()
