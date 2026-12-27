"""Super Mario Eclipse's pictures for the languages whose Sunshine packs are downloads (fr de es it,
Nintendo's own, and pt-br's community pack): the pictures and lines Eclipse shares with Sunshine
are listed in sunshine.json (the build reads them from that pack), and Eclipse's own pictures are
drawn here in the language's words.
python3 pal_eclipse.py <code> <pack.zip> <dest pictures folder> [lines.json]"""
import os, sys, zipfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault('PACK_LANG', 'sv')     # make.JOBS' names and formats are the same in every language
import render as R, tex, make, make_eclipse as E
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts', 'translation-kit'))
from make_language_packs import Rarc, yaz0_decode

WORDS = {
    'fr': dict(new='NOUVEAU', options='OPTIONS', exit='SORTIR DE LA ZONE', restart='RECOMMENCER',
               players='Choisis un joueur', press_start='APPUIE SUR START',
               ecl=dict(erto='ROCHER ERTO', lacrima='HÔTEL LACRIMA', lancia='PICS LANCIA FREDDA', lighthouse='ÎLE DU PHARE',
                        lily='CITÉ DES LYS ROUGES', mario_d='RÊVE DE MARIO', monte_pit='FOSSE PIANTA', peach_b='PLAGE PEACH',
                        spettro='CASINO SPETTRO', starglow='ROUTE ÉTOILÉE', warship='ÎLE DU CUIRASSÉ',
                        waterpark='PARC AQUATIQUE', yoshi_v='VILLAGE YOSHI')),
    'de': dict(new='NEU', options='OPTIONEN', exit='KURS VERLASSEN', restart='NEUSTART',
               players='Spieler wählen', press_start='DRÜCKE START',
               ecl=dict(erto='ERTO-FELSEN', lacrima='HOTEL LACRIMA', lancia='LANCIA-FREDDA-GIPFEL', lighthouse='LEUCHTTURMINSEL',
                        lily='ROTE-LILIEN-STADT', mario_d='MARIOS TRAUM', monte_pit='PALMA-GRUBE', peach_b='PEACH-STRAND',
                        spettro='SPETTRO-KASINO', starglow='STERNENGLANZ-WEG', warship='KRIEGSSCHIFFINSEL',
                        waterpark='WASSERPARK', yoshi_v='YOSHI-DORF')),
    'es': dict(new='NUEVO', options='OPCIONES', exit='ABANDONAR', restart='REINICIAR',
               players='Elige jugador', press_start='PULSA START',
               ecl=dict(erto='ROCA ERTO', lacrima='HOTEL LACRIMA', lancia='PICOS LANCIA FREDDA', lighthouse='ISLA DEL FARO',
                        lily='CIUDAD LIRIO ROJO', mario_d='EL SUEÑO DE MARIO', monte_pit='FOSA FORESTANA', peach_b='PLAYA PEACH',
                        spettro='CASINO SPETTRO', starglow='CAMINO ESTELAR', warship='ISLA DEL BUQUE',
                        waterpark='PARQUE ACUÁTICO', yoshi_v='ALDEA YOSHI')),
    'it': dict(new='NUOVO', options='OPZIONI', exit='ABBANDONA', restart='RICOMINCIA',
               players='Scegli il giocatore', press_start='PREMI START',
               ecl=dict(erto='ROCCA ERTO', lacrima='HOTEL LACRIMA', lancia='PICCHI LANCIA FREDDA', lighthouse='ISOLA DEL FARO',
                        lily='CITTÀ DEI GIGLI ROSSI', mario_d='IL SOGNO DI MARIO', monte_pit='FOSSA DEI PALMENSI',
                        peach_b='SPIAGGIA PEACH', spettro='CASINÒ SPETTRO', starglow='STRADA STELLARE',
                        warship='ISOLA DELLA CORAZZATA', waterpark='PARCO ACQUATICO', yoshi_v='VILLAGGIO YOSHI')),
    'pt-br': dict(new='NOVO', options='OPÇÕES', exit='SAIR', restart='REINICIAR',
                  players='Escolha o jogador', press_start='APERTE START',
                  ecl=dict(erto='ROCHA ERTO', lacrima='HOTEL LACRIMA', lancia='PICOS LANCIA FREDDA', lighthouse='ILHA DO FAROL',
                           lily='CIDADE LÍRIO VERMELHO', mario_d='O SONHO DE MARIO', monte_pit='FOSSO DOS PIANTAS',
                           peach_b='PRAIA PEACH', spettro='CASSINO SPETTRO', starglow='ESTRADA ESTELAR',
                           warship='ILHA DO NAVIO DE GUERRA', waterpark='PARQUE AQUÁTICO', yoshi_v='VILA YOSHI')),
    'pl': dict(new='NOWY', options='OPCJE', exit='WYJDŹ Z POZIOMU', restart='OD NOWA',
               players='Wybierz gracza', press_start='NACIŚNIJ START',
               ecl=dict(erto='SKAŁA ERTO', lacrima='HOTEL LACRIMA', lancia='SZCZYTY LANCIA FREDDA', lighthouse='WYSPA LATARNI',
                        lily='MIASTO CZERWONYCH LILII', mario_d='SEN MARIO', monte_pit='JAMA PIANT', peach_b='PLAŻA PEACH',
                        spettro='KASYNO SPETTRO', starglow='GWIEZDNA DROGA', warship='WYSPA OKRĘTU',
                        waterpark='PARK WODNY', yoshi_v='WIOSKA YOSHI')),
}


def pal_pictures(zpath):
    """The pictures Eclipse keeps as Sunshine's that the pack has its own of: listed, not
    copied (the build takes them from the pack the launcher downloads)."""
    z = zipfile.ZipFile(zpath)
    files = {n.split('/files/', 1)[1]: n for n in z.namelist() if '/files/' in n}
    arcs, out = {}, []
    for name, arc, f, fmt, *_ in make.JOBS:
        a = arc.strip('/')
        if name in E.SKIP or a not in files:
            continue
        if a not in arcs:
            arcs[a] = Rarc(yaz0_decode(z.read(files[a])))
        if arcs[a].has(f):
            out.append(a + f)
    return out


def own_pictures(code, dest):
    w = WORDS[code]
    E.W = dict(make.W, exit=w['exit'], restart=w['restart'], players=w['players'], press_start=w['press_start'],
               menu=dict(make.W['menu'], new=w['new'], options=w['options']))
    new = [x for x in E.NEW if 'sc_map_' not in x[0]]
    for n, word in w['ecl'].items():
        p = 'data/select.szs/timg/sc_map_%s.bti' % n
        new.append((p, (lambda p, word: lambda: make.banner(E.orig(p)[0], word))(p, word), None))
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'out-eclipse-' + code)
    os.makedirs(out, exist_ok=True)
    for path, draw, x0 in new:
        o, fmt = E.orig(path)
        im = draw()
        assert im.size == o.size, (path, im.size, o.size)
        R.scale(4); hd = draw(); R.scale(1)
        im.save(os.path.join(out, os.path.basename(path)[:-4] + '.png'))
        p = os.path.join(dest, path[:-4] + '.svtx')
        os.makedirs(os.path.dirname(p), exist_ok=True)
        open(p, 'wb').write(tex.svtx(im, fmt))
        hd.save(p[:-5] + '.png')
    return len(new)


if __name__ == '__main__':
    import json
    code, zpath, dest = sys.argv[1:4]
    lines = sys.argv[4] if len(sys.argv) > 4 else None    # the lines the pack has (eclang's sunshine.json)
    pics = pal_pictures(zpath)
    folder = os.path.dirname(dest.rstrip('/'))
    json.dump({'lines': json.load(open(lines)) if lines else {}, 'pictures': pics},
              open(os.path.join(folder, 'sunshine.json'), 'w'), ensure_ascii=False, indent=0)
    print(code, len(pics), 'pictures from the pack,', own_pictures(code, dest), 'drawn')
