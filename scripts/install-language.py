#!/usr/bin/env python3
"""Install a language pack into the game folder (the working directory).

usage: install-language.py CODE NAME URL MD5 SIZE
       install-language.py CODE NAME --build FOLDER MD5 DISC

Downloads the pack from URL, checks its MD5, unpacks it (<CODE>/files/...)
into mods/languages/<CODE> in place of any earlier one, and records the
release in mods/languages/<CODE>/.release. SMS Launcher runs it through
texture-progress.py, which reports the download's progress.

With --build, the pack is a translation the launcher carries: FOLDER holds
text.po (the translation kit's text.pot filled in) and pictures/, redrawn
pictures as <archive>/<file>.svtx (b'SVTX', format, width, height, texels).
It is built from the player's own North American disc: the text with the
kit's make_translation_pack.py (in translation-kit/ beside this script), and
each picture as the disc's own .bti with its texels and size replaced. No
game files are downloaded. .release records MD5 (the launcher's, of the
folder), so a changed translation is built again.
"""
import hashlib
import json
import re
import os
import shutil
import sys
import tempfile
import urllib.request
import zipfile


def check_code(code):
    if not code.replace('-', '').replace('_', '').isalnum():
        sys.exit('error: bad language code %r' % code)


def without_pillow():
    """The kit's tools import Pillow for drawing letters into the fonts; a
    translation whose letters the fonts have never draws, so the game's
    Python needs no Pillow for it."""
    try:
        import PIL.Image  # noqa: F401
        return
    except ImportError:
        pass
    import types
    pil = types.ModuleType('PIL')
    for part in ('Image', 'ImageChops', 'ImageDraw', 'ImageFilter'):
        mod = types.ModuleType('PIL.' + part)
        setattr(pil, part, mod)
        sys.modules['PIL.' + part] = mod
    sys.modules['PIL'] = pil


def pillow_draws():
    """Whether the real Pillow is there (without_pillow puts empty stand-ins in its place)."""
    try:
        import PIL.Image
        return hasattr(PIL.Image, 'new')
    except ImportError:
        return False


def yaz0_compress(src, depth=32):
    """Yaz0, as small as the game's own: matches of 3 to 273 bytes within 4 KiB
    (hash chains of 3 bytes), one step of lazy matching."""
    import struct
    n = len(src)
    out = bytearray(b'Yaz0' + struct.pack('>I', n) + bytes(8))
    heads = {}
    added = 0

    def index(upto):
        nonlocal added
        while added < min(upto, n - 2):
            key = src[added:added + 3]
            c = heads.get(key)
            if c is None:
                heads[key] = [added]
            else:
                c.append(added)
                if len(c) > depth * 2:
                    del c[:depth]
            added += 1

    def find(i):
        if i + 3 > n:
            return 0, 0
        index(i)
        chain = heads.get(src[i:i + 3])
        if not chain:
            return 0, 0
        best_len, best_dist, maxl = 0, 0, min(0x111, n - i)
        for p in reversed(chain[-depth:]):
            d = i - p
            if d > 0x1000:
                break
            if best_len and src[p + best_len] != src[i + best_len]:
                continue
            l = 3
            while l < maxl and src[p + l] == src[i + l]:
                l += 1
            if l > best_len:
                best_len, best_dist = l, d
                if l == maxl:
                    break
        return best_len, best_dist

    i = 0
    pending = None
    while i < n:
        code_at = len(out)
        out.append(0)
        code = 0
        for bit in range(8):
            if i >= n:
                break
            l, d = pending or find(i)
            pending = None
            if l >= 3 and l < 0x111:
                l2, d2 = find(i + 1)
                if l2 > l + 1:      # better to take one literal and the longer match
                    l = 0
                    pending = (l2, d2)
            if l >= 3:
                d -= 1
                if l >= 0x12:
                    out += bytes([d >> 8, d & 0xFF, l - 0x12])
                else:
                    out += bytes([((l - 2) << 4) | (d >> 8), d & 0xFF])
                i += l
            else:
                code |= 0x80 >> bit
                out.append(src[i])
                i += 1
        out[code_at] = code
    return bytes(out)


M64 = (1 << 64) - 1
P1, P2, P3, P4, P5 = 0x9E3779B185EBCA87, 0xC2B2AE3D27D4EB4F, 0x165667B19E3779F9, 0x85EBCA77C2B2AE63, 0x27D4EB2F165667C5


def xxh64(data, seed=0):
    """XXH64, as the game names a texture pack's pictures by (gx_hires.cpp)."""
    import struct
    rotl = lambda x, r: ((x << r) | (x >> (64 - r))) & M64
    rnd = lambda acc, v: (rotl((acc + v * P2) & M64, 31) * P1) & M64
    n, i = len(data), 0
    if n >= 32:
        v = [(seed + P1 + P2) & M64, (seed + P2) & M64, seed, (seed - P1) & M64]
        while n - i >= 32:
            for k in range(4):
                v[k] = rnd(v[k], struct.unpack_from('<Q', data, i + 8 * k)[0])
            i += 32
        h = (rotl(v[0], 1) + rotl(v[1], 7) + rotl(v[2], 12) + rotl(v[3], 18)) & M64
        for x in v:
            h = ((h ^ rnd(0, x)) * P1 + P4) & M64
    else:
        h = (seed + P5) & M64
    h = (h + n) & M64
    while n - i >= 8:
        h = (rotl(h ^ rnd(0, struct.unpack_from('<Q', data, i)[0]), 27) * P1 + P4) & M64
        i += 8
    if n - i >= 4:
        h = (rotl(h ^ (struct.unpack_from('<I', data, i)[0] * P1 & M64), 23) * P2 + P3) & M64
        i += 4
    while i < n:
        h = (rotl(h ^ (data[i] * P5 & M64), 11) * P1) & M64
        i += 1
    h ^= h >> 33; h = (h * P2) & M64
    h ^= h >> 29; h = (h * P3) & M64
    return h ^ (h >> 32)


def png_read(path):
    """(width, height, RGBA bytes) of an 8-bit RGB or RGBA PNG, not interlaced."""
    import struct, zlib
    with open(path, 'rb') as f:
        data = f.read()
    pos, idat, w = 8, b'', 0
    while pos < len(data):
        n, kind = struct.unpack('>I4s', data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + n]
        if kind == b'IHDR':
            w, h, depth, ctype, _, _, inter = struct.unpack('>IIBBBBB', body)
            if depth != 8 or ctype not in (2, 6) or inter:
                return None
        elif kind == b'IDAT':
            idat += body
        pos += 12 + n
    bpp = 4 if ctype == 6 else 3
    raw, stride = zlib.decompress(idat), w * bpp
    out, prev = bytearray(), bytearray(stride)
    for y in range(h):
        ft, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for i in range(stride):
            a = line[i - bpp] if i >= bpp else 0
            b, c = prev[i], prev[i - bpp] if i >= bpp else 0
            if ft == 1: line[i] = (line[i] + a) & 255
            elif ft == 2: line[i] = (line[i] + b) & 255
            elif ft == 3: line[i] = (line[i] + (a + b) // 2) & 255
            elif ft == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out += line if bpp == 4 else b''.join(bytes(line[i:i + 3]) + b'\xff' for i in range(0, stride, 3))
        prev = line
    return w, h, bytes(out)


def png_write(path, w, h, rgba):
    import struct, zlib
    chunk = lambda k, b: struct.pack('>I', len(b)) + k + b + struct.pack('>I', zlib.crc32(k + b) & 0xFFFFFFFF)
    raw = b''.join(b'\0' + rgba[y * w * 4:(y + 1) * w * 4] for y in range(h))
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def rgb5a3_rgba(texels, w, h):
    """RGBA bytes of RGB5A3 texels (4x4 blocks)."""
    import struct
    out = bytearray(w * h * 4)
    k = 0
    for by in range(0, h, 4):
        for bx in range(0, w, 4):
            for y in range(by, by + 4):
                for x in range(bx, bx + 4):
                    v = struct.unpack_from('>H', texels, k)[0]; k += 2
                    if x >= w or y >= h:
                        continue
                    if v & 0x8000:
                        px = ((v >> 10 & 31) * 255 // 31, (v >> 5 & 31) * 255 // 31, (v & 31) * 255 // 31, 255)
                    else:
                        px = ((v >> 8 & 15) * 17, (v >> 4 & 15) * 17, (v & 15) * 17, (v >> 12 & 7) * 255 // 7)
                    out[(y * w + x) * 4:(y * w + x) * 4 + 4] = bytes(px)
    return out


def texels_of(bti):
    import struct
    fmt, w, h = bti[0], *struct.unpack('>HH', bti[2:6])
    tw, th = {0: (8, 8), 2: (8, 4), 5: (4, 4), 6: (4, 4)}[fmt]
    off = struct.unpack('>I', bti[0x1C:0x20])[0]
    return bti[off:off + (-(-w // tw)) * (-(-h // th)) * (64 if fmt == 6 else 32)]


def tex_name(bti):
    import struct
    fmt, w, h = bti[0], *struct.unpack('>HH', bti[2:6])
    return 'tex1_%dx%d_%016x_%d' % (w, h, xxh64(texels_of(bti)), fmt)


def scaled(w, h, rgba, nw, nh):
    """RGBA bytes scaled to nw x nh (each new pixel the nearest old one)."""
    out = bytearray(nw * nh * 4)
    for y in range(nh):
        sy = min(h - 1, y * h // nh)
        for x in range(nw):
            sx = min(w - 1, x * w // nw)
            out[(y * nw + x) * 4:(y * nw + x) * 4 + 4] = rgba[(sy * w + sx) * 4:(sy * w + sx) * 4 + 4]
    return out


def hd_picture(pack, svtx_path, bti, old=None, hd_packs=()):
    """The picture drawn 4 times as big (the .png beside its .svtx) into the pack's
    textures/, named as an HD texture pack names the game's texture it replaces, so
    with HD textures on it is as sharp as the pack's own. A picture of part of one
    (SVTP, from x0 on) gets the rest from the HD pack's picture of the disc's
    texture (`old`), else from the disc's own made bigger."""
    import struct
    png = svtx_path[:-5] + '.png'
    if not os.path.exists(png):
        return
    os.makedirs(os.path.join(pack, 'textures'), exist_ok=True)
    dest = os.path.join(pack, 'textures', tex_name(bti) + '.png')
    with open(svtx_path, 'rb') as f:
        head = f.read(11)
    if head[:4] != b'SVTP' or old is None:
        shutil.copyfile(png, dest)
        return
    x0 = struct.unpack('>H', head[9:11])[0]
    fmt, w, h = old[0], *struct.unpack('>HH', old[2:6])
    mine = png_read(png)
    if not mine or fmt != 5:
        return
    W, H, rgba = mine
    rest = None
    want = tex_name(old)
    for d in hd_packs:
        for base, _, names in os.walk(d):
            for n in names:
                if n.startswith(want) and n.endswith('.png'):
                    got = png_read(os.path.join(base, n))
                    if got:
                        rest = scaled(got[0], got[1], got[2], W, H)
                    break
            if rest:
                break
        if rest:
            break
    if rest is None:
        rest = scaled(w, h, rgb5a3_rgba(texels_of(old), w, h), W, H)
    cut = x0 * W // w
    out = bytearray(rgba)
    for y in range(H):
        out[y * W * 4:(y * W + cut) * 4] = rest[y * W * 4:(y * W + cut) * 4]
    png_write(dest, W, H, bytes(out))


# archives the game unpacks into a fixed buffer (make_language_packs.py)
BUFFER = {'/data/game_6.szs': 0x64000, '/data/guide.szs': 0x64000}


def put_pictures(disc, folder, out):
    """Each pictures/<archive>/<file>.svtx as that archive's .bti, the disc's own
    header (wrap, filters) with this picture's format, size and texels. An
    archive with pictures is written whole (files/data/<archive>), its other
    replaced files (the text) put in too, and packed as small as the disc's
    (guide.szs and game_6.szs are kept packed in ARAM, which has little room to
    spare: an archive grown by the port's replacing inside it, or stored
    unpacked, left no room and the game crashed at start), and game_6.szs and
    guide.szs must still fit the game's buffer."""
    import struct
    from make_language_packs import Disc, Rarc, yaz0_decode, yaz0_store
    root = os.path.join(folder, 'pictures')
    if not os.path.isdir(root):
        return 0
    found = {}
    for base, _, names in os.walk(root):
        for n in sorted(names):
            if n.endswith('.svtx'):
                rel = os.path.relpath(os.path.join(base, n), root).replace(os.sep, '/')
                arc, _, member = rel.partition('.szs/')
                found.setdefault('/' + arc + '.szs', []).append(('/' + member[:-5] + '.bti', os.path.join(base, n)))
    us, done = Disc(disc), 0
    for arc in sorted(found):
        a = Rarc(yaz0_decode(us.read(arc)))
        n = 0
        for member, path in found[arc]:
            with open(path, 'rb') as f:
                data = f.read()
            if data[:4] != b'SVTX' or not a.has(member):
                print('  %s%s: not a picture this can put in, kept' % (arc, member), flush=True)
                continue
            fmt, w, h = struct.unpack('>BHH', data[4:9])
            old = a.get(member)
            if old[0] != fmt or old[8]:
                print('  %s%s: not the picture expected, kept' % (arc, member), flush=True)
                continue
            head = bytearray(old[:0x20])
            struct.pack_into('>HH', head, 2, w, h)
            head[0x10] = 0          # no mipmaps
            head[0x17] = 0          # max LOD
            head[0x18] = 1          # one image
            struct.pack_into('>I', head, 0x1C, 0x20)
            a.put(member, bytes(head) + data[9:])
            hd_picture(out, path, bytes(head) + data[9:])
            n += 1
        # the text already made for this archive, as files inside it
        inside = os.path.join(out, 'files', arc.strip('/'))
        moved = []
        if os.path.isdir(inside):
            for base, _, names in os.walk(inside):
                for m in names:
                    full = os.path.join(base, m)
                    member = '/' + os.path.relpath(full, inside).replace(os.sep, '/')
                    with open(full, 'rb') as f:
                        a.put(member, f.read())
                    moved.append(full)
        built = a.build()
        if len(built) > BUFFER.get(arc, 1 << 30):
            print('  %s would not fit the game\'s buffer with its pictures: they stay English' % arc, flush=True)
            continue
        if os.path.isdir(inside):
            shutil.rmtree(inside)
        with open(inside, 'wb') as f:
            f.write(yaz0_compress(built))
        done += n
    return done


def svtx_bti(old, data):
    """The disc's .bti `old` with an .svtx picture's format, size and texels, or None.
    b'SVTP' (format, width, height, x0, texels) is a picture of the old one's size
    that replaces only its blocks of texels from x0 on (the rest stays the disc's)."""
    import struct
    if data[:4] == b'SVTP':
        fmt, w, h, x0 = struct.unpack('>BHHH', data[4:11])
        if old[0] != fmt or old[8] or struct.unpack('>HH', old[2:6]) != (w, h):
            return None
        tw, th = {0: (8, 8), 2: (8, 4), 5: (4, 4)}[fmt]
        bw, size = -(-w // tw), 32
        texels = bytearray(old[struct.unpack('>I', old[0x1C:0x20])[0]:][:len(data) - 11])
        mine = data[11:]
        for k in range(len(mine) // size):
            if (k % bw) * tw >= x0:
                texels[k * size:(k + 1) * size] = mine[k * size:(k + 1) * size]
        data = b'SVTX' + data[4:9] + bytes(texels)
    if data[:4] != b'SVTX':
        return None
    fmt, w, h = struct.unpack('>BHH', data[4:9])
    if old[0] != fmt or old[8]:
        return None
    head = bytearray(old[:0x20])
    struct.pack_into('>HH', head, 2, w, h)
    head[0x10] = 0          # no mipmaps
    head[0x17] = 0          # max LOD
    head[0x18] = 1          # one image
    struct.pack_into('>I', head, 0x1C, 0x20)
    return bytes(head) + data[9:]


def build_disc_text(code, folder, disc, out, sunshine=None):
    """A translation of a disc the kit doesn't know (Super Mario Eclipse): text.po's
    places are the disc's own (data/scene/x.szs/map/message.bmg:3). The text goes in
    as files inside their archives (the port replaces them as it loads); an archive
    with pictures, or one the game unpacks into a fixed buffer, is written whole,
    rebuilt with them in place."""
    import make_translation_pack as T
    from make_language_packs import Disc, Rarc, yaz0_decode, yaz0_store
    from make_translation_kit import messages, tag_text
    import extra_letters
    # lines and pictures Eclipse shares with Sunshine, taken from that language's Sunshine pack
    # (sunshine.json: each line's place in the pack, the pictures to take; the pack's folder)
    shared = {'lines': {}, 'pictures': []}
    if sunshine and os.path.exists(os.path.join(folder, 'sunshine.json')):
        with open(os.path.join(folder, 'sunshine.json'), encoding='utf-8') as f:
            shared = json.load(f)
    pack_cache = {}

    def pack_file(rel):
        """A file of the Sunshine pack: loose, or a member of an archive it has whole."""
        p = os.path.join(sunshine, rel)
        if os.path.isfile(p):
            with open(p, 'rb') as f:
                return f.read()
        arc, sep, member = rel.partition('.szs/')
        if not sep:
            return None
        arc = os.path.join(sunshine, arc + '.szs')
        if not os.path.isfile(arc):
            return None
        if arc not in pack_cache:
            with open(arc, 'rb') as f:
                pack_cache[arc] = Rarc(yaz0_decode(f.read()))
        a = pack_cache[arc]
        return a.get('/' + member) if a.has('/' + member) else None
    pack_texts = {}

    def pack_line(where):
        rel, _, i = where.rpartition(':')
        if rel not in pack_texts:
            data = pack_file(rel)
            pack_texts[rel] = {k: tag_text(t) for k, t in messages(data)} if data else {}
        t = pack_texts[rel].get(int(i))
        if t and code.startswith('pl'):   # the pack's Polish letters sit in their font slots
            back = {bytes([v]).decode('cp1252', 'replace'): k for k, v in extra_letters.POLISH.items()}
            t = ''.join(back.get(ch, ch) for ch in t)
        return t
    texts = {}
    for mid, ms, refs in T.parse_po(os.path.join(folder, 'text.po')):
        if not ms and mid in shared['lines']:
            ms = pack_line(shared['lines'][mid])
        if ms:
            for f, i in refs:
                texts.setdefault(f, {})[i] = (mid, ms)
    # letters the fonts lack (Polish), drawn into the disc's own fonts as the kit does
    used = set(''.join(re.sub(r'\{[^}]*\}', '', ms) + ''.join(re.findall(r'\{choice\d:([^}]*)\}', ms))
                       for f in texts.values() for _, ms in f.values()))
    slots, builder = None, None
    if any(ch != '\n' and not T._cp1252(ch) for ch in used):
        slots, builder = extra_letters.LANGUAGES.get(code.split('-')[0], (None, None))  # pl-eclipse as pl
    us = Disc(disc)
    archives, loose, lines, stale = {}, {}, 0, 0
    changed, whole = {}, set(BUFFER)

    def archive(arc):
        if arc not in archives:
            archives[arc] = Rarc(yaz0_decode(us.read(arc)))
        return archives[arc]

    for f in sorted(texts):
        arc, sep, member = f.partition('.szs/')
        if sep:
            arc, member = '/' + arc + '.szs', '/' + member
            if '/' + f.split('.szs/')[0] + '.szs' not in us.files:
                stale += len(texts[f])
                continue
            a = archive(arc)
            if not a.has(member):
                stale += len(texts[f])
                continue
            old = a.get(member)
        elif '/' + f in us.files:
            old = us.read('/' + f)
        else:
            stale += len(texts[f])
            continue
        english = {k: tag_text(t) for k, t in messages(old)}
        new = {}
        for i, (mid, ms) in texts[f].items():
            if english.get(i) != mid:
                stale += 1
                continue
            new[i] = T.encode_text(ms, slots)
        if not new:
            continue
        bmg = T.rebuild_bmg(old, new)
        if sep:
            a.put(member, bmg)
            changed.setdefault(arc, {})[member] = bmg
        else:
            loose['/' + f] = bmg
        lines += len(new)
    if builder:
        for arc, member, outlined in (('/data/nintendo.szs', '/font/standard_fontex.bfn', False),
                                      ('/data/subtitle.szs', '/font/demo_font.bfn', True)):
            if arc in us.files and archive(arc).has(member):
                f = T.Font(archive(arc).get(member))
                if pillow_draws():
                    builder(f, outlined)
                else:  # no Pillow (the game's Python on Windows): the letters as the Sunshine pack's font has them
                    packed = pack_file(arc[1:] + member) if sunshine else None
                    if not packed:
                        sys.exit('error: drawing the extra letters into %s needs Pillow' % member)
                    src = T.Font(packed)
                    try:
                        for slot in sorted(set(slots.values())):
                            f.copy_glyph(src, slot)
                    except ValueError as e:
                        sys.exit('error: the extra letters for %s could not be taken from the Sunshine pack (%s)' % (member, e))
                font = bytes(f.d)
                archive(arc).put(member, font)
                changed.setdefault(arc, {})[member] = font
    # HD pictures made for the translation (the fonts with its letters: textures/, named for the textures
    # the build makes), into the pack's textures/ for the HD texture pack to find
    hd_dir = os.path.join(folder, 'textures')
    if os.path.isdir(hd_dir):
        for n in sorted(os.listdir(hd_dir)):
            if n.endswith('.png'):
                os.makedirs(os.path.join(out, code, 'textures'), exist_ok=True)
                shutil.copyfile(os.path.join(hd_dir, n), os.path.join(out, code, 'textures', n))
    pics = 0
    for rel in shared['pictures']:
        arc, _, member = rel.partition('.szs/')
        arc, member = '/' + arc + '.szs', '/' + member
        bti = pack_file(rel)
        if bti and arc in us.files and archive(arc).has(member) and archive(arc).get(member)[0] == bti[0]:
            archive(arc).put(member, bti)
            whole.add(arc)
            pics += 1
    root = os.path.join(folder, 'pictures')
    for base, _, names in os.walk(root):
        for n in sorted(names):
            if not n.endswith('.svtx'):
                continue
            rel = os.path.relpath(os.path.join(base, n), root).replace(os.sep, '/')
            arc, _, member = rel.partition('.szs/')
            arc, member = '/' + arc + '.szs', '/' + member[:-5] + '.bti'
            if arc not in us.files or not archive(arc).has(member):
                continue
            disc_bti = archive(arc).get(member)
            with open(os.path.join(base, n), 'rb') as f:
                bti = svtx_bti(disc_bti, f.read())
            if bti:
                archive(arc).put(member, bti)
                hd_picture(os.path.join(out, code), os.path.join(base, n), bti, disc_bti,
                           [os.path.join('mods', 'eclipse-textures'), os.path.join('mods', 'textures')])
                whole.add(arc)
                pics += 1
    for arc, a in sorted(archives.items()):
        built = a.build() if arc in whole else None
        if built and len(built) > BUFFER.get(arc, 1 << 30):
            # bigger than the buffer (Eclipse's may be already): its text as files
            # inside it, as the port puts them in, and its pictures stay English
            print('  %s with its pictures would not fit the game\'s buffer: they stay English' % arc, flush=True)
            built = None
        if not built:
            for member, data in changed.get(arc, {}).items():
                path = os.path.join(out, code, 'files', arc.strip('/'), member.strip('/'))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, 'wb') as f:
                    f.write(data)
            continue
        path = os.path.join(out, code, 'files', arc.strip('/'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(yaz0_compress(built))
    for p, data in loose.items():
        path = os.path.join(out, code, 'files', p.strip('/'))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(data)
    print('%d lines and %d pictures in %d files%s' % (lines, pics, len(archives) + len(loose),
          '; %d places skipped whose English differs from the .po' % stale if stale else ''), flush=True)


def disc_places(folder):
    """Whether text.po's places are a disc's own paths (not the kit's names)."""
    with open(os.path.join(folder, 'text.po'), encoding='utf-8') as f:
        for line in f:
            if line.startswith('#:'):
                return '.szs/' in line or '.bmg:' in line
    return False


def sunshine_pack(code, url, md5, tmp):
    """The files of a language's Sunshine pack: the installed one if it is that release,
    else downloaded into tmp."""
    base = os.path.join('mods', 'languages', code)
    try:
        with open(os.path.join(base, '.release'), encoding='utf-8') as f:
            if json.load(f).get('md5') == md5:
                return os.path.join(base, 'files')
    except (OSError, ValueError):
        pass
    print('Downloading the %s Super Mario Sunshine pack for the lines Eclipse shares with it' % code, flush=True)
    archive = os.path.join(tmp, 'sunshine.zip')
    req = urllib.request.Request(url, headers={'User-Agent': 'SMS Launcher language installer'})
    h = hashlib.md5()
    with urllib.request.urlopen(req) as r, open(archive, 'wb') as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            h.update(chunk)
            f.write(chunk)
    if h.hexdigest() != md5:
        sys.exit('error: the Sunshine pack does not match the expected release (MD5 %s, expected %s)' % (h.hexdigest(), md5))
    with zipfile.ZipFile(archive) as z:
        names = [n for n in z.namelist() if not n.endswith('/')]
        if any(not n.startswith(code + '/files/') or '..' in n.split('/') for n in names):
            sys.exit('error: the Sunshine pack is not laid out as expected (%s/files/...)' % code)
        z.extractall(os.path.join(tmp, 'sunshine'))
    return os.path.join(tmp, 'sunshine', code, 'files')


def translation_zip(url, md5, tmp):
    """A translation's folder from its release zip (one folder, its files in it), checked against its MD5."""
    print('Downloading the translation', flush=True)
    archive = os.path.join(tmp, 'translation.zip')
    req = urllib.request.Request(url, headers={'User-Agent': 'SMS Launcher language installer'})
    h = hashlib.md5()
    with urllib.request.urlopen(req) as r, open(archive, 'wb') as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            h.update(chunk)
            f.write(chunk)
    if h.hexdigest() != md5:
        sys.exit('error: the translation does not match the expected release (MD5 %s, expected %s)' % (h.hexdigest(), md5))
    with zipfile.ZipFile(archive) as z:
        names = [n for n in z.namelist() if not n.endswith('/')]
        tops = {n.split('/')[0] for n in names}
        if len(tops) != 1 or any('..' in n.split('/') or n.startswith('/') for n in names):
            sys.exit('error: the translation is not laid out as expected (one folder)')
        z.extractall(os.path.join(tmp, 'translation'))
    os.remove(archive)
    return os.path.join(tmp, 'translation', tops.pop())


def build(code, name, folder, md5, disc, sunshine_url=None, sunshine_md5=None):
    check_code(code)
    install = os.path.join('mods', 'languages', code)
    os.makedirs(os.path.dirname(install), exist_ok=True)
    print('Building the %s language pack from your disc' % name, flush=True)
    kit = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'translation-kit')
    sys.path.insert(0, kit)
    without_pillow()
    import make_translation_pack
    tmp = tempfile.mkdtemp(prefix='.language-', dir=os.path.dirname(install))
    try:
        if re.match(r'https://', folder):  # the translation's zip (Allebale/sms-languages): <folder>/ in it
            folder = translation_zip(folder, md5, tmp)
        if disc_places(folder):
            shared = None
            if sunshine_url and os.path.exists(os.path.join(folder, 'sunshine.json')):
                shared = sunshine_pack(code[:-len('-eclipse')] if code.endswith('-eclipse') else code,
                                       sunshine_url, sunshine_md5, tmp)
            build_disc_text(code, folder, disc, tmp, shared)
        else:
            sys.argv = ['make_translation_pack.py', disc, os.path.join(folder, 'text.po'), code, tmp]
            make_translation_pack.main()
        if not os.path.isdir(os.path.join(tmp, code, 'files')):
            sys.exit('error: the translation built no files')
        n = 0 if disc_places(folder) else put_pictures(disc, folder, os.path.join(tmp, code))
        if n:
            print('%d pictures in %s' % (n, name), flush=True)
        with open(os.path.join(tmp, code, '.release'), 'w', encoding='utf-8') as f:
            json.dump({'name': name, 'file': os.path.basename(folder.rstrip('/\\')), 'md5': md5}, f, indent=2, ensure_ascii=False)
        if os.path.isdir(install):
            shutil.rmtree(install)
        os.replace(os.path.join(tmp, code), install)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print('Installed %s in %s.' % (name, install), flush=True)


def main():
    if len(sys.argv) > 3 and sys.argv[3] == '--build':
        return build(sys.argv[1], sys.argv[2], *sys.argv[4:9])
    code, name, url, md5, size = sys.argv[1:6]
    check_code(code)
    install = os.path.join('mods', 'languages', code)
    os.makedirs(os.path.dirname(install), exist_ok=True)
    print('Downloading Super Mario Sunshine language packs (%s)' % name, flush=True)
    print('  from %s' % url, flush=True)
    tmp = tempfile.mkdtemp(prefix='.language-', dir=os.path.dirname(install))
    try:
        archive = os.path.join(tmp, 'pack.zip')
        req = urllib.request.Request(url, headers={'User-Agent': 'SMS Launcher language installer'})
        h = hashlib.md5()
        with urllib.request.urlopen(req) as r, open(archive, 'wb') as f:
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                h.update(chunk)
                f.write(chunk)
        if h.hexdigest() != md5:
            sys.exit('error: the download does not match the expected release (MD5 %s, expected %s)'
                     % (h.hexdigest(), md5))
        with zipfile.ZipFile(archive) as z:
            names = [n for n in z.namelist() if not n.endswith('/')]
            if not names or any(not n.startswith(code + '/files/') or '..' in n.split('/') for n in names):
                sys.exit('error: the archive is not laid out as expected (%s/files/...)' % code)
            z.extractall(tmp)
        with open(os.path.join(tmp, code, '.release'), 'w', encoding='utf-8') as f:
            json.dump({'name': name, 'file': os.path.basename(url), 'md5': md5}, f, indent=2, ensure_ascii=False)
        if os.path.isdir(install):
            shutil.rmtree(install)
        os.replace(os.path.join(tmp, code), install)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print('Installed %s in %s.' % (name, install), flush=True)


if __name__ == '__main__':
    main()
