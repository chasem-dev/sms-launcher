"""HD Polish font pictures for a texture pack: an HD pack's picture of the game's font sheet
(16x, say) with the Polish letters drawn into their slots the way extra_letters draws them
into the game's own font, at that scale. Named after the sheet the language pack makes
(the game's font with the letters copied in from the Polish Sunshine pack's font), so the
texture pack finds it.
python3 hd_polish_font.py <game font sheet dump .png> <HD .png> <Polish Sunshine pack .bfn> <outlined 0/1> <out dir>"""
import os, sys
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts', 'translation-kit'))
import bfn, gcdisc
import extra_letters as X
from extra_letters import POLISH, c


def rows_with_ink(im, thresh=40):
    return list(np.nonzero((np.asarray(im) > thresh).any(axis=1))[0])


def cols_with_ink(im, thresh=40):
    return list(np.nonzero((np.asarray(im) > thresh).any(axis=0))[0])


def centre_x(A):
    xs = cols_with_ink(A)
    return (xs[0] + xs[-1]) / 2 if xs else A.width / 2


crop_rows, shifted = X.crop_rows, X.shifted


def encode(png, fmt, w, h):
    """a dumped sheet (RGBA) back to the game's I4 / IA4 bytes"""
    a = np.asarray(Image.open(png).convert('RGBA')).astype(np.int32)
    out = bytearray()
    if fmt == 0:
        for by in range(0, h, 8):
            for bx in range(0, w, 8):
                blk = a[by:by + 8, bx:bx + 8, 0] // 17
                for y in range(8):
                    for x in range(0, 8, 2):
                        out.append((int(blk[y, x]) << 4) | int(blk[y, x + 1]))
    else:
        for by in range(0, h, 4):
            for bx in range(0, w, 8):
                for y in range(4):
                    for x in range(8):
                        p = a[by + y, bx + x]
                        out.append(((int(p[3]) // 17) << 4) | (int(p[0]) // 17))
    return bytes(out)


class Sheet:
    """an HD sheet's glyph cells as (I, A) pictures"""
    def __init__(self, hd, font):
        self.im, self.f = hd.convert('RGBA'), font
        self.k = self.im.width // font.sw

    def box(self, code):
        g = self.f.index(code); per = self.f.cols * self.f.rows
        r, col = divmod(g % per, self.f.cols)
        k = self.k
        return (col * self.f.cw * k, r * self.f.ch * k, (col + 1) * self.f.cw * k, (r + 1) * self.f.ch * k)

    def get(self, code):
        cell = self.im.crop(self.box(code))
        return cell.split()[0], cell.split()[3]

    def put(self, code, I, A):
        cell = Image.merge('RGBA', (I, I, I, A))
        self.im.paste(cell, self.box(code)[:2])


def build_hd(font, outlined):
    """extra_letters.build at the sheet's scale k (its pixel measures times k)"""
    k = font.k
    out_r = (2 if outlined else 0) * k
    get = lambda ch: font.get(c(ch))

    def mark(base_ch, accented_ch):
        bI, bA = get(base_ch); aI, aA = get(accented_ch)
        top = rows_with_ink(bA)[0]
        return crop_rows(aI, 0, top - k), crop_rows(aA, 0, top - k), centre_x(crop_rows(aA, 0, top - k))

    def place(base_ch, mI, mA, mcx, dy=0):
        bI, bA = get(base_ch)
        dx = round(centre_x(bA) - mcx)
        return ImageChops.lighter(bI, shifted(mI, dx, dy)), ImageChops.lighter(bA, shifted(mA, dx, dy))

    def stroke_shape(I, A, draw_fn):
        s = Image.new('L', I.size, 0)
        draw_fn(ImageDraw.Draw(s))
        if outlined:
            A = ImageChops.lighter(A, s.filter(ImageFilter.MaxFilter(2 * out_r + 1)))
            I = ImageChops.lighter(I, s)
        else:
            I = ImageChops.lighter(I, s); A = I
        return I, A

    acute_lo = mark('e', 'é')
    if outlined:
        core = lambda ch: rows_with_ink(get(ch)[0], 120)
        acute_hi = (shifted(acute_lo[0], 0, core('E')[0] - core('e')[0]),
                    shifted(acute_lo[1], 0, core('E')[0] - core('e')[0]), acute_lo[2])
    else:
        acute_hi = mark('E', 'É')
    iI, iA = get('i')
    ys = rows_with_ink(iI if outlined else iA, 120)
    gap = next(y for y in range(ys[0], ys[-1]) if y not in ys)
    if outlined:
        gap += k
    dot = (crop_rows(iI, 0, gap), crop_rows(iA, 0, gap), centre_x(crop_rows(iA, 0, gap)))
    dot_lo_dy = rows_with_ink(acute_lo[1])[-1] - rows_with_ink(dot[1])[-1]
    dot_hi_dy = rows_with_ink(acute_hi[1])[-1] - rows_with_ink(dot[1])[-1]
    made = {}
    for lo, up, bl, bu in [('ć', 'Ć', 'c', 'C'), ('ń', 'Ń', 'n', 'N'), ('ś', 'Ś', 's', 'S'), ('ź', 'Ź', 'z', 'Z')]:
        made[lo] = place(bl, *acute_lo); made[up] = place(bu, *acute_hi)
    made['ż'] = place('z', dot[0], dot[1], dot[2], dot_lo_dy)
    made['Ż'] = place('Z', dot[0], dot[1], dot[2], dot_hi_dy)
    th = (2 if not outlined else 3) * k
    for ch, base in [('ł', 'l'), ('Ł', 'L')]:
        bI, bA = get(base)
        core = bA if not outlined else bI
        xs, ys = cols_with_ink(core, 120), rows_with_ink(core, 120)
        stem_x = xs[0] + (2 if outlined else 1) * k
        mid = (ys[0] + ys[-1]) // 2 + (k if base == 'l' else 0)
        reach = max(3 * k, (xs[-1] - xs[0]) // 2 if base == 'l' else 3 * k)
        x0, x1 = stem_x - reach - (k if outlined else 0), stem_x + reach + k
        made[ch] = stroke_shape(bI, bA, lambda d, x0=x0, x1=x1, mid=mid: d.line([(x0, mid + 2 * k), (x1, mid - 2 * k)], fill=255, width=th))
    for ch, base in [('ą', 'a'), ('ę', 'e'), ('Ą', 'A'), ('Ę', 'E')]:
        bI, bA = get(base)
        core = bA if not outlined else bI
        ys = rows_with_ink(core, 120); bottom = ys[-1]
        row = np.asarray(core)[bottom]
        bx = list(np.nonzero(row > 120)[0])
        xr = bx[-1] if bx else cols_with_ink(core)[-1]
        if base in ('e', 'E'):
            xr = (bx[0] + bx[-1]) // 2 + (2 if not outlined else 3) * k if bx else xr
        h = (3 if not outlined else 4) * k; w = (3 if not outlined else 4) * k
        made[ch] = stroke_shape(bI, bA, lambda d, xr=xr, bottom=bottom, h=h, w=w:
                                d.arc([xr - 2 * w, bottom - h + k, xr, bottom + h + k], 0, 150, fill=255, width=th))
    for ch, (I, A) in made.items():
        font.put(POLISH[ch], I, A)


if __name__ == '__main__':
    dump, hd, packbfn, outlined, outdir = sys.argv[1:6]
    pf = bfn.Font(open(packbfn, 'rb').read())
    fmt = 0 if pf.fmt == 0 else 2
    game = encode(dump, fmt, pf.sw, pf.sh)
    # the sheet the language pack makes: the game's, the Polish letters copied in from the pack's font
    made = bfn.Font(bytes(pf.d))
    o = made.gly + 0x20
    made.d[o:o + made.sheet_size] = game
    for slot in sorted(set(POLISH.values())):
        made.copy_glyph(pf, slot)
    name = gcdisc.texture_name(fmt, pf.sw, pf.sh, bytes(made.d[o:o + made.sheet_size]))
    s = Sheet(Image.open(hd), pf)
    build_hd(s, outlined == '1')
    os.makedirs(outdir, exist_ok=True)
    s.im.save(os.path.join(outdir, name + '.png'))
    print(name, s.k, 'x')
