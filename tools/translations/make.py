import os, sys, struct
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from PIL import Image
import render as R, tex
WHITE = [(255, 255, 255), (235, 235, 235)]
# the game's menu words: a big first letter, a thin black edge and shadow
MENU_STYLE = dict(font=R.LUCKY, outline=(0, 0, 0), r=1.2, shadow=(1, 3), shadow_color=(0, 0, 0), small_caps=0.85)
# the pack's language: python3 make.py [sv|da|nb] (default sv)
LANG = os.environ.get('PACK_LANG') or (sys.argv[1] if __name__ == '__main__' and len(sys.argv) > 1 else 'sv')
OUT = 'out' if LANG == 'sv' else 'out-' + LANG
# each language's words (sv: Swedish, da: Danish, nb: Norwegian Bokmål)
WORDS = {
    'sv': dict(
        menu=dict(start='STARTA', copy='KOPIERA', erase='RADERA', score='POÄNG', new='NY', options='ALTERNATIV', yes='JA',
                  no='NEJ', quit='AVSLUTA', rumble='VIBRATION', sound='LJUD', subtitles='UNDERTEXTER', on='PÅ', off='AV',
                  total='TOTALT'),
        airport='DELFINO FLYGFÄLT', press='TRYCK', water='VATTEN', juice='FRUKT', life='LIV', time='TID',
        resume='FORTSÄTT', save='SPARA', exit='LÄMNA BANAN', yes='JA', no='NEJ', end='SLUT',
        holiday='Ha en avkopplande semester!',
        guide1=['Välkommen till Isle Delfino, södra', 'havens glittrande juvel. Här skiner', 'solen alltid, så kom och hälsa på!'],
        guide2=['Pittoreska vikar, böljande kullar, sköna', 'byar och mer väntar på dig... Kontakta', 'Delfino Tours och planera din semester!'],
        click='KLICK!', total='TOTALT', score='POÄNG', episode='EPISOD',
        stages=dict(bianco='BIANCO-KULLARNA', dolpictown='DELFINOTORGET', mamma='GELATOSTRANDEN', mare='NOKIVIKEN',
                    monte='PIANTABYN', pinna='PINNAPARKEN', ricco='RICCO HAMN', sirena='SIRENASTRANDEN', corona='CORONABERGET'),
        places=['Delfino flygfält', 'Delfinotorget', 'Bianco-kullarna', 'Ricco hamn', 'Gelatostranden', 'Pinnaparken',
                'Sirenastranden', 'Piantabyn', 'Nokiviken', 'Corona-\nberget'],
        # Eclipse's own
        restart='STARTA OM', players='Välj spelare', press_start='TRYCK START',
        ecl=dict(erto='ERTOKLIPPAN', lacrima='HOTELL LACRIMA', lancia='LANCIA FREDDA-TOPPARNA', lighthouse='FYRÖN',
                 lily='RÖDA LILJESTADEN', mario_d='MARIOS DRÖM', monte_pit='PIANTAGROPEN', peach_b='PEACHSTRANDEN',
                 spettro='SPETTRO KASINO', starglow='STJÄRNGLANSVÄGEN', warship='KRIGSSKEPPSÖN', waterpark='VATTENPARKEN',
                 yoshi_v='YOSHIBYN')),
    'da': dict(
        menu=dict(start='START', copy='KOPIER', erase='SLET', score='POINT', new='NY', options='INDSTILLINGER', yes='JA',
                  no='NEJ', quit='AFSLUT', rumble='VIBRATION', sound='LYD', subtitles='UNDERTEKSTER', on='TIL', off='FRA',
                  total='I ALT'),
        airport='DELFINO FLYVEPLADS', press='TRYK', water='VAND', juice='FRUGT', life='LIV', time='TID',
        resume='FORTSÆT', save='GEM', exit='FORLAD BANEN', yes='JA', no='NEJ', end='SLUT',
        holiday='Hav en afslappende ferie!',
        guide1=['Velkommen til Isle Delfino, de sydlige', 'haves funklende juvel. Her skinner', 'solen altid, så kom på besøg!'],
        guide2=['Maleriske bugter, bølgende bakker, skønne', 'landsbyer og mere venter på dig... Kontakt', 'Delfino Tours og planlæg din ferie!'],
        click='KLIK!', total='I ALT', score='POINT', episode='EPISODE',
        stages=dict(bianco='BIANCO-BAKKERNE', dolpictown='DELFINOTORVET', mamma='GELATOSTRANDEN', mare='NOKIBUGTEN',
                    monte='PIANTALANDSBYEN', pinna='PINNAPARKEN', ricco='RICCO HAVN', sirena='SIRENASTRANDEN', corona='CORONABJERGET'),
        places=['Delfino flyveplads', 'Delfinotorvet', 'Bianco-bakkerne', 'Ricco havn', 'Gelatostranden', 'Pinnaparken',
                'Sirenastranden', 'Piantalandsbyen', 'Nokibugten', 'Corona-\nbjerget'],
        restart='START FORFRA', players='Vælg spiller', press_start='TRYK START',
        ecl=dict(erto='ERTOKLIPPEN', lacrima='HOTEL LACRIMA', lancia='LANCIA FREDDA-TINDERNE', lighthouse='FYRØEN',
                 lily='RØDE LILJEBY', mario_d='MARIOS DRØM', monte_pit='PIANTAGRAVEN', peach_b='PEACHSTRANDEN',
                 spettro='SPETTRO KASINO', starglow='STJERNEGLANSVEJEN', warship='KRIGSSKIBSØEN', waterpark='VANDPARKEN',
                 yoshi_v='YOSHILANDSBYEN')),
    'nb': dict(
        menu=dict(start='START', copy='KOPIER', erase='SLETT', score='POENG', new='NY', options='INNSTILLINGER', yes='JA',
                  no='NEI', quit='AVSLUTT', rumble='VIBRASJON', sound='LYD', subtitles='UNDERTEKSTER', on='PÅ', off='AV',
                  total='TOTALT'),
        airport='DELFINO FLYPLASS', press='TRYKK', water='VANN', juice='FRUKT', life='LIV', time='TID',
        resume='FORTSETT', save='LAGRE', exit='FORLAT BANEN', yes='JA', no='NEI', end='SLUTT',
        holiday='Ha en avslappende ferie!',
        guide1=['Velkommen til Isle Delfino, de sørlige', 'havenes glitrende juvel. Her skinner', 'sola alltid, så kom på besøk!'],
        guide2=['Pittoreske bukter, bølgende hauger, vakre', 'landsbyer og mer venter på deg... Kontakt', 'Delfino Tours og planlegg ferien din!'],
        click='KLIKK!', total='TOTALT', score='POENG', episode='EPISODE',
        stages=dict(bianco='BIANCO-HAUGENE', dolpictown='DELFINOTORGET', mamma='GELATOSTRANDEN', mare='NOKIBUKTA',
                    monte='PIANTALANDSBYEN', pinna='PINNAPARKEN', ricco='RICCO HAVN', sirena='SIRENASTRANDEN', corona='CORONAFJELLET'),
        places=['Delfino flyplass', 'Delfinotorget', 'Bianco-haugene', 'Ricco havn', 'Gelatostranden', 'Pinnaparken',
                'Sirenastranden', 'Piantalandsbyen', 'Nokibukta', 'Corona-\nfjellet'],
        restart='START PÅ NYTT', players='Velg spiller', press_start='TRYKK START',
        ecl=dict(erto='ERTOKLIPPEN', lacrima='HOTELL LACRIMA', lancia='LANCIA FREDDA-TOPPENE', lighthouse='FYRØYA',
                 lily='RØDE LILJEBY', mario_d='MARIOS DRØM', monte_pit='PIANTAGROPA', peach_b='PEACHSTRANDEN',
                 spettro='SPETTRO KASINO', starglow='STJERNEGLANSVEIEN', warship='KRIGSSKIPSØYA', waterpark='VANNPARKEN',
                 yoshi_v='YOSHILANDSBYEN')),
    'pl': dict(
        menu=dict(start='START', copy='KOPIUJ', erase='USUŃ', score='WYNIK', new='NOWY', options='OPCJE', yes='TAK',
                  no='NIE', quit='WYJDŹ', rumble='WIBRACJE', sound='DŹWIĘK', subtitles='NAPISY', on='WŁ.', off='WYŁ.',
                  total='RAZEM'),
        airport='LOTNISKO DELFINO', press='', water='WODA', juice='OWOC', life='ŻYCIE', time='CZAS',
        resume='KONTYNUUJ', save='ZAPISZ', exit='WYJDŹ Z POZIOMU', yes='TAK', no='NIE', end='KONIEC',
        holiday='Udanych, spokojnych wakacji!',
        guide1=['Witaj na Wyspie Delfino, lśniącym', 'klejnocie południowych mórz. Tu zawsze', 'świeci słońce, więc wpadnij w odwiedziny!'],
        guide2=['Malownicze zatoki, łagodne wzgórza, urocze', 'wioski i wiele więcej czeka na ciebie... Napisz', 'do Delfino Tours i zaplanuj swoje wakacje!'],
        click='KLIK!', total='RAZEM', score='WYNIK', episode='EPIZOD',
        stages=dict(bianco='WZGÓRZA BIANCO', dolpictown='PLAC DELFINO', mamma='PLAŻA GELATO', mare='ZATOKA NOKI',
                    monte='WIOSKA PIANTA', pinna='PARK PINNA', ricco='PORT RICCO', sirena='PLAŻA SIRENA', corona='GÓRA CORONA'),
        places=['Lotnisko Delfino', 'Plac Delfino', 'Wzgórza Bianco', 'Port Ricco', 'Plaża Gelato', 'Park Pinna',
                'Plaża Sirena', 'Wioska Pianta', 'Zatoka Noki', 'Góra\nCorona'],
        restart='OD NOWA', players='Wybierz gracza', press_start='NACIŚNIJ START',
        ecl=dict(erto='SKAŁA ERTO', lacrima='HOTEL LACRIMA', lancia='SZCZYTY LANCIA FREDDA', lighthouse='WYSPA LATARNI',
                 lily='MIASTO CZERWONYCH LILII', mario_d='SEN MARIO', monte_pit='JAMA PIANT', peach_b='PLAŻA PEACH',
                 spettro='KASYNO SPETTRO', starglow='GWIEZDNA DROGA', warship='WYSPA OKRĘTU', waterpark='PARK WODNY',
                 yoshi_v='WIOSKA YOSHI')),
}
W = WORDS[LANG]
# kit name, archive, file in it, format, words, kind, same size
MENU = [(n, W['menu'][n]) for n in ('start', 'copy', 'erase', 'score', 'new', 'options', 'yes', 'no', 'quit', 'rumble',
                                    'sound', 'subtitles', 'on', 'off', 'total')]
JOBS = [('option/select_%s' % n, '/data/option.szs', '/timg/select_%s.bti' % n, 2, sv, 'menu', True) for n, sv in MENU]
JOBS += [('option/stage_airport', '/data/option.szs', '/timg/stage_airport.bti', 2, W['airport'], 'menu', True)]
# PRESS: one picture a letter, five of them (a shorter word leaves the rest empty)
JOBS += [('option/title_start_%02d' % (i + 1), '/data/option.szs', '/timg/title_start_%02d.bti' % (i + 1), 2, ch, 'title', True)
         for i, ch in enumerate(W['press'].ljust(5))]
JOBS += [
    ('game_6/water_text_0', '/data/game_6.szs', '/timg/water_text_0.bti', 5, W['water'], 'hud', True),
    ('game_6/juice_text_0', '/data/game_6.szs', '/timg/juice_text_0.bti', 5, W['juice'], 'hud', True),
    ('game_6/life_text', '/data/game_6.szs', '/timg/life_text.bti', 5, W['life'], 'hud', True),
    ('game_6/time_text', '/data/game_6.szs', '/timg/time_text.bti', 5, W['time'], 'hud', True),
    ('game_6/pause_tx_1', '/data/game_6.szs', '/timg/pause_tx_1.bti', 2, W['resume'], 'menu', True),
    ('game_6/pause_tx_2', '/data/game_6.szs', '/timg/pause_tx_2.bti', 2, W['save'], 'menu', True),
    ('game_6/pause_tx_3', '/data/game_6.szs', '/timg/pause_tx_3.bti', 2, W['exit'], 'menu', True),
    ('game_6/select_yes', '/data/game_6.szs', '/timg/select_yes.bti', 2, W['yes'], 'menu', True),
    ('game_6/select_no', '/data/game_6.szs', '/timg/select_no.bti', 2, W['no'], 'menu', True),
    ('endsave/select_yes', '/data/endsave.szs', '/timg/select_yes.bti', 2, W['yes'], 'menu', True),
    ('endsave/select_no', '/data/endsave.szs', '/timg/select_no.bti', 2, W['no'], 'menu', True),
    ('endsave/end_text_1', '/data/endsave.szs', '/timg/end_text_1.bti', 2, W['end'], 'end', True),
    ('endsave/end_text_2', '/data/endsave.szs', '/timg/end_text_2.bti', 2, W['holiday'], 'end2', True),
    ('guide/guide_tx_1', '/data/guide.szs', '/timg/guide_tx_1.bti', 0, W['guide1'], 'para', True),
    ('guide/guide_tx_2', '/data/guide.szs', '/timg/guide_tx_2.bti', 0, W['guide2'], 'para2', True),
    ('guide/guide_tx_click', '/data/guide.szs', '/timg/guide_tx_click.bti', 2, W['click'], 'menu', True),
    ('guide/guide_tx_score', '/data/guide.szs', '/timg/guide_tx_score.bti', 0, W['total'], 'arch', True),
    ('guide/guide_total', '/data/guide.szs', '/timg/guide_total.bti', 5, W['total'], 'hud', True),
    ('guide/sc_myscore', '/data/guide.szs', '/timg/sc_myscore.bti', 5, W['score'], 'hud', True),
    ('select/sc_myscore', '/data/select.szs', '/timg/sc_myscore.bti', 5, W['score'], 'hud', True),
    ('select/sc_story', '/data/select.szs', '/timg/sc_story.bti', 5, W['episode'], 'rainbow', True),
]

# level names (Allebale, Dec 24: in the pack's language everywhere)
ST = W['stages']
STAGES = [(n, ST[n]) for n in ('bianco', 'dolpictown', 'mamma', 'mare', 'monte', 'pinna', 'ricco', 'sirena')]
JOBS += [('option/stage_%s' % n, '/data/option.szs', '/timg/stage_%s.bti' % n, 2, sv, 'menu', True) for n, sv in STAGES]
GUIDE = [W['airport'], ST['dolpictown'], ST['bianco'], ST['ricco'], ST['mamma'], ST['pinna'], ST['sirena'], ST['monte'],
         ST['mare'], ST['corona']]
JOBS += [('guide/guide_guide_title_%02d' % i, '/data/guide.szs', '/timg/guide_guide_title_%02d.bti' % i, 0, sv, 'gtitle', True)
         for i, sv in enumerate(GUIDE)]
PLACES = W['places']
JOBS += [('guide/guide_place_name_%02d' % i, '/data/guide.szs', '/timg/guide_place_name_%02d.bti' % i, 2, sv, 'place', True)
         for i, sv in enumerate(PLACES)]
JOBS += [('guide/guide_map_dolphic_title', '/data/guide.szs', '/timg/guide_map_dolphic_title.bti', 5, PLACES[1], 'sign', True)]
BANNERS = [(n, ST[n]) for n in ('bianco', 'corona', 'mamma', 'mare', 'monte', 'pinna', 'ricco', 'sirena')]
JOBS += [('select/sc_map_%s' % n, '/data/select.szs', '/timg/sc_map_%s.bti' % n, 5, sv, 'banner', True) for n, sv in BANNERS]

FREDOKA = '/tmp/fonts/fredoka/files/fredoka-latin-%d-normal.woff'
if LANG == 'pl':  # Fredoka has no ą ę ś ż...: Nunito, with the Latin Extended letters (render.py)
    FREDOKA = '/tmp/fonts/full/nunito-latin-%d-normal.ttf'


def colour_field(o, k):
    """The English picture's letters' colours, smoothed into a field (no detail of the
    picture, only where it is which colour), at k times its size."""
    import numpy as np
    from PIL import ImageFilter
    a = np.asarray(o).astype(np.float32)
    lum = a[..., :3].mean(2)
    m = ((a[..., 3] > 200) & (lum > 0.4 * lum.max())).astype(np.float32)
    col = Image.fromarray(np.uint8(a[..., :3] * m[..., None]))
    msk = Image.fromarray(np.uint8(m * 255))
    out = None
    for r in (4, 10, 30):
        c = np.asarray(col.filter(ImageFilter.GaussianBlur(r))).astype(np.float32)
        w = np.asarray(msk.filter(ImageFilter.GaussianBlur(r))).astype(np.float32)[..., None] / 255
        f = c / np.maximum(w, 1e-3)
        out = f if out is None else np.where(acc > 0.02, out, f)
        acc = w if out is f else np.maximum(acc, w)
    return Image.fromarray(np.uint8(np.clip(out, 0, 255))).resize((o.width * k, o.height * k), Image.BILINEAR)


def banner(o, text):
    """An episode select title: our letters, coloured by the English one's colours."""
    import numpy as np
    bb = o.split()[3].point(lambda a: 255 if a > 200 else 0).getbbox()
    t, b = bb[1] + 3, bb[3] - 6          # the letters, inside their edge and shadow
    im = R.word(text, o.size, t, b, [(255, 255, 255)], outline=(20, 20, 30), r=2,
                shadow=(2, 3), shadow_color=(10, 10, 20), fit=True, margin=2, jitter=0.6)
    a = np.asarray(im).astype(np.float32)
    f = np.asarray(colour_field(o, R.K)).astype(np.float32)
    lum = a[..., :3].mean(2, keepdims=True) / 255
    shade = 0.55 + 0.45 * lum            # white fill: the field's colour; the dark edge stays dark
    rgb = np.where(lum > 0.25, f * shade * (0.85 + 0.3 * lum), a[..., :3])
    return Image.fromarray(np.uint8(np.dstack([np.clip(rgb, 0, 255), a[..., 3]])))


def letter_stops(c):
    hi = tuple(min(255, v + 150) for v in c); lo = tuple(int(v * 0.75) for v in c)
    return [hi, c, c, lo]

def draw(name, fmt, sv, kind, same):
    o = R.orig(name + '.png'); w, h = o.size
    if kind == 'para':
        return R.plain(sv, (w, h), 9, 'left')
    if kind == 'para2':
        return R.plain(sv, (w, h), 9, 'right')
    if kind == 'end':
        return R.word(sv, (w, h), 14, 39, WHITE, outline=(20, 20, 40), r=0.01, shadow=(0, 0), font=R.NUNITO % 900, jitter=0, fit=True, glow=5)
    if kind == 'end2':
        return R.word(sv, (w, h), 16, 32, WHITE, outline=(20, 20, 40), r=0.01, shadow=(0, 0), font=R.NUNITO % 800, jitter=0, fit=True, glow=5, margin=16)
    if kind == 'gtitle':     # I4: white, no edge
        return R.word(sv, (w, h), 3, h - 4, [(255, 255, 255)], outline=(0, 0, 0), r=0.01, shadow=(0, 0), fit=True, margin=1, jitter=0.6)
    if kind == 'place':      # black, a white edge, mixed case
        lines = sv.split('\n')
        im = Image.new('RGBA', (w * R.K, h * R.K), (0, 0, 0, 0))
        lh = h // len(lines)
        for i, l in enumerate(lines):
            p = R.word(l, (w, lh), 3, lh - 5, [(20, 20, 20)], outline=(255, 255, 255), r=1.6, shadow=(0, 0),
                       font=FREDOKA % 600, fit=True, margin=1, jitter=0)
            im.alpha_composite(p, (0, i * lh * R.K))
        return im
    if kind == 'sign':       # a yellow sign with its name
        from PIL import ImageDraw
        k = R.K
        im = Image.new('RGBA', (w * k, h * k), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
        d.rounded_rectangle([0, 0, w * k - 1, h * k - 1], radius=3 * k, fill=(40, 30, 10, 255))
        d.rounded_rectangle([k, k, w * k - 1 - k, h * k - 1 - k], radius=2 * k, fill=(250, 215, 30, 255))
        p = R.word(sv, (w - 4, h - 4), 2, h - 8, [(20, 20, 20)], outline=(0, 0, 0), r=0.01, shadow=(0, 0),
                   font=FREDOKA % 600, fit=True, margin=0, jitter=0)
        im.alpha_composite(p, (2 * k, 2 * k))
        return im
    if kind == 'banner':
        return banner(o, sv)
    stops, t, b = R.profile(o)
    if kind == 'title':
        if sv == ' ':          # past the word's end: an empty picture
            return Image.new('RGBA', (w * R.K, h * R.K), (0, 0, 0, 0))
        return R.title_letter(sv, o)
    if kind == 'arch':
        return R.word(sv, (w, h), 7, 19, [(255, 255, 255)], outline=(0, 0, 0), r=0.01, shadow=(0, 0), arch=5, fit=True, margin=1)
    if kind == 'rainbow':
        cols = [(0, 160, 230), (0, 210, 0), (230, 0, 0), (230, 100, 230), (230, 220, 0), (0, 200, 60)]
        return R.word(sv, (w, h), t, b, None, outline=(20, 20, 20), r=2, shadow=(1, 2),
                      per_letter=[letter_stops(cols[i % len(cols)]) for i in range(len(sv))], fit=True)
    if kind == 'hud':
        return R.word(sv, (w, h), t, b, stops, outline=(20, 20, 30), r=2, shadow=(1, 2), fit=True)
    # menu: white, black outline, a deep black edge below
    return R.word(sv, (None if not same else w, h), t, b, [(255, 255, 255), (240, 240, 240)], **MENU_STYLE, fit=same)

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for name, arc, f, fmt, sv, kind, same in JOBS:
        im = draw(name, fmt, sv, kind, same)
        if kind in ('para', 'para2', 'arch'):   # I4: white, intensity = alpha
            pass
        if kind in ('end', 'end2'):  # IA4 like the original: grey glow round white
            pass
        os.makedirs(os.path.join(OUT, os.path.dirname(name)), exist_ok=True)
        im.save(os.path.join(OUT, name + '.png'))

def export(dest):
    """The pack's pictures: dest/<archive>/<file>.svtx (ours, drawn here), and beside
    each the same drawn 4 times as big (.png), for an HD texture pack."""
    for name, arc, f, fmt, sv, kind, same in JOBS:
        im = Image.open(os.path.join(OUT, name + '.png'))
        p = os.path.join(dest, arc.strip('/'), f.strip('/'))[:-4] + '.svtx'
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'wb').write(tex.svtx(im, fmt))
        R.scale(4)
        hd = draw(name, fmt, sv, kind, same)
        R.scale(1)
        if kind in ('para', 'para2', 'arch', 'gtitle'):   # I4: the game shows its intensity as white
            hd = hd.convert('RGBA')
        hd.save(p[:-5] + '.png')
