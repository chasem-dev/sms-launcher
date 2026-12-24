"""GameCube texel encoders (the formats the menu pictures use) and the pack's
picture file: b'SVTX', fmt, w, h, then the texel data."""
import struct
TILE = {0: (8, 8), 2: (8, 4), 5: (4, 4)}

def _px(img):
    w, h = img.size
    return w, h, img.convert('RGBA').load()

def encode(img, fmt):
    w, h, px = _px(img)
    tw, th = TILE[fmt]
    out = bytearray()
    def get(x, y):
        return px[x, y] if x < w and y < h else (0, 0, 0, 0)
    for by in range(0, h, th):
        for bx in range(0, w, tw):
            if fmt == 0:      # I4
                for y in range(th):
                    for x in range(0, tw, 2):
                        a, b = get(bx + x, by + y), get(bx + x + 1, by + y)
                        ia = min(sum(a[:3]) // 3, a[3])
                        ib = min(sum(b[:3]) // 3, b[3])
                        out.append(((ia * 15 + 127) // 255) << 4 | ((ib * 15 + 127) // 255))
            elif fmt == 2:    # IA4
                for y in range(th):
                    for x in range(tw):
                        r, g, b, a = get(bx + x, by + y)
                        i = (r + g + b) // 3
                        out.append(((a * 15 + 127) // 255) << 4 | ((i * 15 + 127) // 255))
            elif fmt == 5:    # RGB5A3
                for y in range(th):
                    for x in range(tw):
                        r, g, b, a = get(bx + x, by + y)
                        if a >= 0xF0:
                            v = 0x8000 | (r >> 3) << 10 | (g >> 3) << 5 | (b >> 3)
                        else:
                            v = ((a * 7 + 127) // 255) << 12 | (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4)
                        out += struct.pack('>H', v)
    return bytes(out)

def svtx(img, fmt):
    return b'SVTX' + struct.pack('>BHH', fmt, *img.size) + encode(img, fmt)
