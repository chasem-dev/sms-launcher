"""Super Mario Eclipse's own pictures in Swedish; the ones it shares with
Super Mario Sunshine (same file, same picture) are the Sunshine pack's."""
import os, sys, shutil, struct
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from PIL import Image, ImageDraw
import random
import render as R, tex, make
ECL = os.environ.get('ECLIPSE_PICTURES', 'eclipse-text/bti/')   # the Eclipse disc's pictures (eclipse/dump.py's zip, unpacked), to match
OUT = 'out-eclipse'

def orig(p):
    sys.path.insert(0, '/tmp/hdx/tools')
    import gcdisc
    from decode import decode
    fm, w, h, data, pal, tfmt, _ = gcdisc.bti_texture(open(ECL + p, 'rb').read())
    return decode(data, fm, w, h, pal, tfmt).convert('RGBA'), fm

MENU = [(255, 255, 255), (240, 240, 240)]

def pause3():
    k = R.K
    im = Image.new('RGBA', (100 * k, 26 * k), (0, 0, 0, 0))
    st = dict(make.MENU_STYLE, r=1, shadow=(1, 2))
    a = R.word('LÄMNA BANAN', (66, 14), 2, 11, MENU, **st, fit=True, margin=1, jitter=0.5)
    b = R.word('STARTA OM', (66, 12), 2, 9, MENU, **st, fit=True, margin=1, jitter=0.5)
    im.alpha_composite(a, (33 * k, 0)); im.alpha_composite(b, (33 * k, 14 * k))
    icons(im, k)
    return im


def icons(im, k):
    """The pause menu's button icons beside the two exits, drawn here (as the disc's:
    a teal button with a slot by each, a purple pill below the first), so they are
    sharp at any size."""
    from PIL import ImageDraw, ImageFilter
    S2 = 4                       # drawn 4 times bigger again, then scaled down
    big = Image.new('RGBA', (im.width * S2, im.height * S2), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    u = k * S2
    def button(cx, cy, r):
        d.ellipse([(cx - r) * u, (cy - r + 0.8) * u, (cx + r) * u, (cy + r + 0.8) * u], fill=(14, 120, 92, 255))
        d.ellipse([(cx - r) * u, (cy - r) * u, (cx + r) * u, (cy + r) * u], fill=(57, 222, 181, 255))
        d.ellipse([(cx - r * 0.75) * u, (cy - r * 0.85) * u, (cx + r * 0.75) * u, (cy + r * 0.2) * u], fill=(98, 238, 204, 255))
        d.rounded_rectangle([(cx - 0.8) * u, (cy - r * 0.55) * u, (cx + 0.8) * u, (cy + r * 0.25) * u],
                            radius=0.8 * u, fill=(16, 160, 124, 255))
    button(16.5, 6.8, 6.3)
    button(25.0, 20.3, 5.2)
    d.rounded_rectangle([0.2 * u, 18.6 * u, 16.4 * u, 23.6 * u], radius=2.5 * u, fill=(84, 44, 170, 255))
    d.rounded_rectangle([0.2 * u, 18.0 * u, 16.4 * u, 22.8 * u], radius=2.4 * u, fill=(153, 85, 255, 255))
    d.rounded_rectangle([1.2 * u, 18.5 * u, 15.4 * u, 20.4 * u], radius=1.0 * u, fill=(180, 128, 255, 255))
    d.line([8.4 * u, 18.4 * u, 8.4 * u, 22.6 * u], fill=(100, 50, 200, 255), width=max(1, int(0.9 * u)))
    big = big.resize(im.size, Image.LANCZOS)
    im.alpha_composite(big)

def options():
    k = R.K
    im = Image.new('RGBA', (112 * k, 54 * k), (0, 0, 0, 0))
    rnd = random.Random(7)
    d = ImageDraw.Draw(im)
    cols = [(230, 40, 40), (40, 200, 60), (40, 120, 240), (250, 200, 30), (230, 80, 200), (30, 200, 200)]
    for (x, y) in [(36, 2), (74, 2), (32, 12), (80, 12), (36, 22), (74, 22)]:
        c = rnd.choice(cols); s = rnd.randint(5, 7) * k; x, y = x * k, y * k
        d.polygon([(x, y + s // 2), (x + s // 2, y), (x + s, y + s // 2), (x + s // 2, y + s)], fill=c + (255,), outline=(20, 20, 20, 255), width=k)
    ny = R.word('NY', (36, 14), 2, 11, MENU, **dict(make.MENU_STYLE, r=1, shadow=(1, 2)), fit=True, margin=1)
    im.alpha_composite(ny, (38 * k, 7 * k))
    alt = R.word('ALTERNATIV', (112, 22), 3, 17, MENU, **make.MENU_STYLE, fit=True, margin=1)
    im.alpha_composite(alt, (0, 27 * k))
    return im

def banner():
    o, _ = orig('data/char_select.szs/timg/banner.bti')
    stops, t, b = R.profile(o)
    return R.word('Välj spelare', o.size, t, b, stops, outline=(30, 10, 10), r=2.5, shadow=(2, 3), fit=True, margin=2)

def pushstart(p):
    o, _ = orig(p); w, h = o.size
    return R.word('TRYCK START', (w, h), 1, h - 3, [(255, 240, 60), (250, 225, 30)], outline=(0, 0, 0), r=0.01,
                  shadow=(0, 0), font=R.NUNITO % 700, jitter=0, fit=True, margin=0)

NEW = [  # (file on the disc, picture, format, patch from x: None = whole)
    ('data/game_6.szs/timg/pause_tx_3.bti', pause3, None),
    ('data/option.szs/timg/select_options.bti', options, None),
    ('data/char_select.szs/timg/banner.bti', banner, None),
    ('data/title.szs/timg/pushstart.bti', lambda: pushstart('data/title.szs/timg/pushstart.bti'), None),
    ('data/title.szs/timg/j_pushstart.bti', lambda: pushstart('data/title.szs/timg/j_pushstart.bti'), None),
]
ECL_BANNERS = [('erto', 'ERTOKLIPPAN'), ('lacrima', 'HOTELL LACRIMA'), ('lancia', 'LANCIA FREDDA-TOPPARNA'),
               ('lighthouse', 'FYRÖN'), ('lily', 'RÖDA LILJESTADEN'), ('mario_d', 'MARIOS DRÖM'),
               ('monte_pit', 'PIANTAGROPEN'), ('peach_b', 'PEACHSTRANDEN'), ('spettro', 'SPETTRO KASINO'),
               ('starglow', 'STJÄRNGLANSVÄGEN'), ('warship', 'KRIGSSKEPPSÖN'), ('waterpark', 'VATTENPARKEN'),
               ('yoshi_v', 'YOSHIBYN')]
for n, sv in ECL_BANNERS:
    p = 'data/select.szs/timg/sc_map_%s.bti' % n
    NEW.append((p, (lambda p, sv: lambda: make.banner(orig(p)[0], sv))(p, sv), None))
SKIP = {'option/select_options', 'game_6/pause_tx_3'} | {'option/title_start_%02d' % i for i in range(1, 12)}

def svtp(img, fmt, x0):
    return b'SVTP' + struct.pack('>BHHH', fmt, img.width, img.height, x0) + tex.encode(img, fmt)

def export(dest, sunshine_pictures):
    os.makedirs(OUT, exist_ok=True)
    n = 0
    # the Sunshine pack's pictures of the files Eclipse has unchanged
    for name, arc, f, fmt, *_ in make.JOBS:
        if name in SKIP:
            continue
        src = os.path.join(sunshine_pictures, arc.strip('/'), f.strip('/'))[:-4] + '.svtx'
        p = os.path.join(dest, arc.strip('/'), f.strip('/'))[:-4] + '.svtx'
        os.makedirs(os.path.dirname(p), exist_ok=True); shutil.copy(src, p); n += 1
        if os.path.exists(src[:-5] + '.png'):
            shutil.copy(src[:-5] + '.png', p[:-5] + '.png')
    for path, draw, x0 in NEW:
        o, fmt = orig(path)
        im = draw()
        assert im.size == o.size, (path, im.size, o.size)
        R.scale(4); hd = draw(); R.scale(1)
        im.save(os.path.join(OUT, os.path.basename(path)[:-4] + '.png'))
        p = os.path.join(dest, path[:-4] + '.svtx')
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'wb').write(tex.svtx(im, fmt) if x0 is None else svtp(im, fmt, x0)); n += 1
        # an HD texture pack's picture of it (of a part of one, that part: the build puts
        # the rest in from the HD pack's picture of the disc's, or the disc's made bigger)
        hd.save(p[:-5] + '.png')
    return n

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for path, draw, x0 in NEW:
        draw().save(os.path.join(OUT, os.path.basename(path)[:-4] + '.png'))
