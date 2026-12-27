"""Draw the Swedish pictures in the style of the game's own (sampled from the
kit's English PNGs: size, letter height, fill gradient), with Luckiest Guy
(OFL) for the Mario lettering and Nunito (OFL) for the plain text."""
import math, random, sys
import numpy as np, cv2


def dilate(img, size):
    """A max filter of `size` (odd), fast (OpenCV, a round brush), as an L picture."""
    if size <= 1:
        return img
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (size, size))
    return Image.fromarray(cv2.dilate(np.asarray(img), k))

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
KIT = '/tmp/lang/kit/sms-translation-kit/images/'
LUCKY = '/tmp/fonts/luckiest-guy/files/luckiest-guy-latin-400-normal.woff'
CHEWY = '/tmp/fonts/chewy/files/chewy-latin-400-normal.woff'
NUNITO = '/tmp/fonts/nunito/files/nunito-latin-%d-normal.woff'
# Polish needs the fonts' Latin Extended letters too: latin and latin-ext merged (fontTools) into /tmp/fonts/full
if __import__('os').environ.get('PACK_LANG') == 'pl':
    LUCKY = '/tmp/fonts/full/luckiest-guy-latin-400-normal.ttf'
    NUNITO = '/tmp/fonts/full/nunito-latin-%d-normal.ttf'
K = 1  # the picture's scale: 1 the game's size, 4 an HD texture pack's
S = 4  # drawn 4x (of K), then scaled down

def scale(k):
    global K, S
    K, S = k, 4 * k

def orig(name):
    return Image.open(KIT + name).convert('RGBA')

def profile(im):
    """Fill colour by row (bright pixels), the fill's top and bottom rows."""
    w, h = im.size; px = im.load(); rows = {}
    for y in range(h):
        c = [px[x, y] for x in range(w) if px[x, y][3] > 200]
        if not c: continue
        mx = max(sum(p[:3]) for p in c)
        f = [p for p in c if sum(p[:3]) > 0.6 * mx and mx > 300]
        if len(f) > 2: rows[y] = tuple(sum(p[i] for p in f) // len(f) for i in range(3))
    ys = sorted(rows)
    return [rows[y] for y in ys], ys[0], ys[-1]

def grad_img(stops, w, h):
    g = Image.new('RGBA', (w, h)); d = ImageDraw.Draw(g)
    for y in range(h):
        t = y / max(1, h - 1) * (len(stops) - 1); i = min(int(t), len(stops) - 2); f = t - i
        c = tuple(int(stops[i][k] * (1 - f) + stops[i + 1][k] * f) for k in range(3)) if len(stops) > 1 else stops[0]
        d.line([(0, y), (w, y)], fill=c + (255,))
    return g

def word(text, size, cap_top, cap_bot, stops, outline=(0, 0, 0), r=2.0, shadow=(1, 3), fit=False,
         per_letter=None, jitter=1.0, font=LUCKY, margin=3, arch=0.0, seed=None, glow=0, shadow_color=None, small_caps=1.0):
    """One line of Mario lettering. size: (w, h) or (None, h) for as wide as it needs."""
    rnd = random.Random(seed or text)
    W, H = size
    cap = (cap_bot - cap_top + 1) * S
    F = ImageFont.truetype(font, 10 * S)
    hb = F.getbbox('H'); fs = int(10 * S * cap / (hb[3] - hb[1]))
    F = ImageFont.truetype(font, fs); hb = F.getbbox('H')
    glyphs = []
    Fbig = F
    Fsmall = ImageFont.truetype(font, int(fs * small_caps)) if small_caps != 1.0 else F
    base = fs // 2 + Fbig.getmetrics()[0]     # the base line, in a glyph's picture
    for idx, ch in enumerate(text):
        if ch == ' ':
            glyphs.append(None); continue
        # the game's words have a big first letter and the rest smaller (small_caps)
        Fc = Fbig if idx == 0 or text[idx - 1] == ' ' else Fsmall
        if ord(ch) > 0xFF and '-latin-' in font and font.endswith('.woff'):  # Ł, Ż, Ę...: the font's latin-ext part
            Fc = ImageFont.truetype(font.replace('-latin-', '-latin-ext-'), Fc.size)
        bb = Fc.getbbox(ch)
        g = Image.new('L', (bb[2] - bb[0] + 8 * S, fs * 2), 0)
        ImageDraw.Draw(g).text((4 * S - bb[0], base), ch, font=Fc, fill=255, anchor='ls')
        a = rnd.uniform(-5, 5) * jitter
        g = g.rotate(a, resample=Image.BICUBIC, center=(g.width / 2, fs // 2 + hb[3] / 2))
        glyphs.append((g, bb, rnd.uniform(-0.8, 0.8) * jitter * S))
    track = -0.3 * S; space = fs * 0.28
    # lay out on a wide canvas, base line at y0
    total = sum((g[0].width - 8 * S + track) if g else space for g in glyphs)
    cw = int(total + 40 * S); chh = H * S * 3
    base_y = chh // 2 - (hb[1] + hb[3]) // 2 - fs // 2   # glyph image y so H's middle sits at canvas middle
    mask = Image.new('L', (cw, chh), 0); colmask = []
    x = 20 * S; n = len([g for g in glyphs if g])
    k = 0
    for g in glyphs:
        if not g: x += space; continue
        im, bb, dy = g
        ay = 0
        if arch:
            t = (k + 0.5) / n - 0.5; ay = arch * S * (4 * t * t - 1)
            im = im.rotate(-t * arch * 9, resample=Image.BICUBIC)
        m1 = Image.new('L', (cw, chh), 0); m1.paste(im, (int(x - 4 * S), int(base_y + dy + ay)))
        mask = ImageChops.lighter(mask, m1); colmask.append(m1)
        x += im.width - 8 * S + track; k += 1
    # fill colours
    top = chh // 2 - cap // 2
    if per_letter:
        fill = Image.new('RGBA', (cw, chh), (0, 0, 0, 0))
        for m1, st in zip(colmask, per_letter):
            gi = Image.new('RGBA', (cw, chh)); gi.paste(grad_img(st, cw, cap + 8 * S), (0, top - 4 * S))
            fill.paste(gi, (0, 0), m1)
    else:
        fill = Image.new('RGBA', (cw, chh)); fill.paste(grad_img(stops, cw, cap + 8 * S), (0, top - 4 * S))
        # above and below the cap: the end colours
        fill.paste(stops[0] + (255,), (0, 0, cw, top - 4 * S)); fill.paste(stops[-1] + (255,), (0, top + cap + 4 * S, cw, chh))
    fill.putalpha(mask)
    ro = max(1, int(r * S)) | 1
    om = dilate(mask, ro * 2 + 1) if ro > 1 else mask
    sh = Image.new('L', (cw, chh), 0)
    for i in range(1, int(max(abs(shadow[0]), abs(shadow[1])) * S) + 1):
        f = i / (max(abs(shadow[0]), abs(shadow[1])) * S)
        sh = ImageChops.lighter(sh, ImageChops.offset(om, int(shadow[0] * S * f), int(shadow[1] * S * f)))
    out = Image.new('RGBA', (cw, chh), (0, 0, 0, 0))
    if glow:
        halo = dilate(mask, S + 1 | 1).filter(ImageFilter.GaussianBlur(glow * S / 2))
        out.paste(outline + (255,), (0, 0), halo.point(lambda a: min(255, int(a * 1.6))))
    if shadow_color:
        out.paste(shadow_color + (255,), (0, 0), sh)
        out.paste(outline + (255,), (0, 0), om)
    else:
        out.paste(outline + (255,), (0, 0), ImageChops.lighter(sh, om) if r > 0.1 else sh)
    out.alpha_composite(fill)
    bb = out.getbbox()
    out = out.crop(bb)
    # into the picture: the cap's top at cap_top (lower if accents need room)
    capy = top - bb[1]          # cap top within the crop
    w4, h4 = out.size
    sx = 1.0
    if W is None:
        W = int(w4 / S + 2 * margin + 0.999)
    elif w4 / S > W - 2 * margin:
        if not fit: print('  %r wider than %d (%d)' % (text, W, w4 / S), file=sys.stderr)
        sx = (W - 2 * margin) * S / w4
    # a word too long for its picture: half narrower, half smaller (squeezed only, it looked fat)
    sy = (sx + 1) / 2
    if h4 * sy / S > H:
        sy = H * S / h4
    ty = cap_top * S - capy * sy
    ty = max(0, min(ty, H * S - h4 * sy))
    big = Image.new('RGBA', (W * S, H * S), (0, 0, 0, 0))
    out = out.resize((max(1, int(w4 * sx)), max(1, int(h4 * sy))), Image.LANCZOS)
    big.alpha_composite(out, (int((W * S - out.width) / 2), int(ty)))
    return big.resize((W * K, H * K), Image.LANCZOS)

def plain(lines, size, px, align='left', weight=700, glow=0, bold_glow=(0, 0, 0)):
    """White plain text (I4 pictures: intensity is the alpha), optional dark glow."""
    W, H = size
    F = ImageFont.truetype(NUNITO % weight, px * S)
    big = Image.new('RGBA', (W * S, H * S), (0, 0, 0, 0)); d = ImageDraw.Draw(big)
    lh = H * S / len(lines)
    for i, l in enumerate(lines):
        bb = d.textbbox((0, 0), l, font=F)
        wid = bb[2] - bb[0]
        if wid > W * S - 4 * S:
            F2 = ImageFont.truetype(NUNITO % weight, int(px * S * (W * S - 4 * S) / wid)); bb = d.textbbox((0, 0), l, font=F2)
        else: F2 = F
        wid = bb[2] - bb[0]
        x = {'left': 2 * S, 'right': W * S - wid - 2 * S, 'center': (W * S - wid) / 2}[align] - bb[0]
        y = i * lh + (lh - (F2.getbbox('Hg')[3] - F2.getbbox('H')[1])) / 2 - F2.getbbox('H')[1]
        d.text((x, y), l, font=F2, fill=(255, 255, 255, 255))
    return big.resize((W * K, H * K), Image.LANCZOS)

def title_letter(ch, orig_im):
    """PRESS START's letters: a white stroke round a see-through dark inside,
    a soft white glow, slanted; fitted to the English letter's box."""
    w, h = orig_im.size
    bb = orig_im.split()[3].point(lambda a: 255 if a > 128 else 0).getbbox()
    F = ImageFont.truetype(LUCKY, 60 * S)
    gb = F.getbbox(ch)
    g = Image.new('L', (gb[2] - gb[0] + 40 * S, gb[3] - gb[1] + 40 * S), 0)
    ImageDraw.Draw(g).text((20 * S - gb[0], 20 * S - gb[1]), ch, font=F, fill=255)
    g = g.transform(g.size, Image.AFFINE, (1, 0.18, -0.09 * g.height, 0, 1, 0), resample=Image.BICUBIC)
    g = g.crop(g.getbbox())
    bw, bh = (bb[2] - bb[0] - 6) * S, (bb[3] - bb[1] - 6) * S
    k = min(bw / g.width, bh / g.height)
    g = g.resize((max(1, int(g.width * k)), max(1, int(g.height * k))), Image.LANCZOS)
    M = Image.new('L', (w * S, h * S), 0)
    M.paste(g, (bb[0] * S + (bw - g.width) // 2, bb[1] * S + (bh - g.height) // 2))
    ring = dilate(M, 4 * S + 1)
    glow = dilate(ring, 2 * S + 1).filter(ImageFilter.GaussianBlur(3 * S))
    res = Image.new('RGBA', (w * S, h * S), (255, 255, 255, 0))
    res.putalpha(glow.point(lambda a: min(255, int(a * 0.7))))
    res.paste((255, 255, 255, 255), (0, 0), ring)
    res.paste((0, 0, 0, 120), (0, 0), M)
    return res.resize((w * K, h * K), Image.LANCZOS)
