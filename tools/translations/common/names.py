"""Level names in Swedish: in the translation's text, as
English names left in it, with the genitive s and in capitals too."""
import re
NAMES = [  # English, Swedish, Swedish genitive
    ("Delfino Airstrip", "Delfino flygfält", "Delfino flygfälts"),
    ("Delfino Plaza", "Delfinotorget", "Delfinotorgets"),
    ("Bianco Hills", "Bianco-kullarna", "Bianco-kullarnas"),
    ("Ricco Harbor", "Ricco hamn", "Ricco hamns"),
    ("Gelato Beach", "Gelatostranden", "Gelatostrandens"),
    ("Pinna Park", "Pinnaparken", "Pinnaparkens"),
    ("Sirena Beach", "Sirenastranden", "Sirenastrandens"),
    ("Noki Bay", "Nokiviken", "Nokivikens"),
    ("Pianta Village", "Piantabyn", "Piantabyns"),
    ("Corona Mountain", "Coronaberget", "Coronabergets"),
    ("Erto Rock", "Ertoklippan", "Ertoklippans"),
    ("Lighthouse Island", "Fyrön", "Fyröns"),
    ("Warship Island", "Krigsskeppsön", "Krigsskeppsöns"),
    ("Hotel Lacrima", "Hotell Lacrima", "Hotell Lacrimas"),
    ("Pianta Pit", "Piantagropen", "Piantagropens"),
    ("Daisy Cruiser", "Daisykryssaren", "Daisykryssarens"),
    ("Mario's Dream", "Marios dröm", "Marios dröms"),
    ("Lancia Fredda Peaks", "Lancia Fredda-topparna", "Lancia Fredda-topparnas"),
    ("Yoshi Village", "Yoshibyn", "Yoshibyns"),
    ("Red Lily City", "Röda liljestaden", "Röda liljestadens"),
    ("Peach Beach", "Peachstranden", "Peachstrandens"),
    ("Spettro Casino", "Spettro kasino", "Spettro kasinos"),
    ("Peach's Castle", "Peachs slott", "Peachs slotts"),
    ("Starglow Road", "Stjärnglansvägen", "Stjärnglansvägens"),
    ("Water Park", "Vattenparken", "Vattenparkens"),
]

def first_cap(s):
    return s[0].upper() + s[1:]

def swedish(text):
    for en, sv, gen in NAMES:
        # capitals: a title (ERTO ROCK)
        # a name may be broken over two lines
        pat = lambda n: r'\s+'.join(re.escape(w) for w in n.split(' '))
        text = re.sub(r'\b' + pat(en.upper()) + r'(S\b)?', lambda m: (gen if m.group(1) else sv).upper(), text)
        text = re.sub(r'\b' + pat(en) + r"(s\b)?", lambda m: gen if m.group(1) else sv, text)
    # a sentence starting with a name keeps its capital (Delfino flygfält is one already)
    return text
