"""Level names in Danish and Norwegian (as sv-common/names.py does Swedish): English names left in
the translation's text replaced, with the genitive s and in capitals too."""
import re
NAMES = {
 'da': [
    ("Delfino Airstrip", "Delfino flyveplads", "Delfino flyveplads'"),
    ("Delfino Plaza", "Delfinotorvet", "Delfinotorvets"),
    ("Bianco Hills", "Bianco-bakkerne", "Bianco-bakkernes"),
    ("Ricco Harbor", "Ricco havn", "Ricco havns"),
    ("Gelato Beach", "Gelatostranden", "Gelatostrandens"),
    ("Pinna Park", "Pinnaparken", "Pinnaparkens"),
    ("Sirena Beach", "Sirenastranden", "Sirenastrandens"),
    ("Noki Bay", "Nokibugten", "Nokibugtens"),
    ("Pianta Village", "Piantalandsbyen", "Piantalandsbyens"),
    ("Corona Mountain", "Coronabjerget", "Coronabjergets"),
    ("Erto Rock", "Ertoklippen", "Ertoklippens"),
    ("Lighthouse Island", "Fyrøen", "Fyrøens"),
    ("Warship Island", "Krigsskibsøen", "Krigsskibsøens"),
    ("Hotel Lacrima", "Hotel Lacrima", "Hotel Lacrimas"),
    ("Pianta Pit", "Piantagraven", "Piantagravens"),
    ("Daisy Cruiser", "Daisykrydseren", "Daisykrydserens"),
    ("Mario's Dream", "Marios drøm", "Marios drøms"),
    ("Lancia Fredda Peaks", "Lancia Fredda-tinderne", "Lancia Fredda-tindernes"),
    ("Yoshi Village", "Yoshilandsbyen", "Yoshilandsbyens"),
    ("Red Lily City", "Røde liljeby", "Røde liljebys"),
    ("Peach Beach", "Peachstranden", "Peachstrandens"),
    ("Spettro Casino", "Spettro kasino", "Spettro kasinos"),
    ("Peach's Castle", "Peachs slot", "Peachs slots"),
    ("Starglow Road", "Stjerneglansvejen", "Stjerneglansvejens"),
    ("Water Park", "Vandparken", "Vandparkens"),
 ],
 'nb': [
    ("Delfino Airstrip", "Delfino flyplass", "Delfino flyplass'"),
    ("Delfino Plaza", "Delfinotorget", "Delfinotorgets"),
    ("Bianco Hills", "Bianco-haugene", "Bianco-haugenes"),
    ("Ricco Harbor", "Ricco havn", "Ricco havns"),
    ("Gelato Beach", "Gelatostranden", "Gelatostrandens"),
    ("Pinna Park", "Pinnaparken", "Pinnaparkens"),
    ("Sirena Beach", "Sirenastranden", "Sirenastrandens"),
    ("Noki Bay", "Nokibukta", "Nokibuktas"),
    ("Pianta Village", "Piantalandsbyen", "Piantalandsbyens"),
    ("Corona Mountain", "Coronafjellet", "Coronafjellets"),
    ("Erto Rock", "Ertoklippen", "Ertoklippens"),
    ("Lighthouse Island", "Fyrøya", "Fyrøyas"),
    ("Warship Island", "Krigsskipsøya", "Krigsskipsøyas"),
    ("Hotel Lacrima", "Hotell Lacrima", "Hotell Lacrimas"),
    ("Pianta Pit", "Piantagropa", "Piantagropas"),
    ("Daisy Cruiser", "Daisykrysseren", "Daisykrysserens"),
    ("Mario's Dream", "Marios drøm", "Marios drøms"),
    ("Lancia Fredda Peaks", "Lancia Fredda-toppene", "Lancia Fredda-toppenes"),
    ("Yoshi Village", "Yoshilandsbyen", "Yoshilandsbyens"),
    ("Red Lily City", "Røde liljeby", "Røde liljebys"),
    ("Peach Beach", "Peachstranden", "Peachstrandens"),
    ("Spettro Casino", "Spettro kasino", "Spettro kasinos"),
    ("Peach's Castle", "Peachs slott", "Peachs slotts"),
    ("Starglow Road", "Stjerneglansveien", "Stjerneglansveiens"),
    ("Water Park", "Vannparken", "Vannparkens"),
 ],
}

def localize(text, lang):
    for en, loc, gen in NAMES[lang]:
        pat = lambda n: r'\s+'.join(re.escape(w) for w in n.split(' '))
        text = re.sub(r'\b' + pat(en.upper()) + r'(S\b)?', lambda m: (gen if m.group(1) else loc).upper(), text)
        text = re.sub(r'\b' + pat(en) + r"(s\b)?", lambda m: gen if m.group(1) else loc, text)
    return text
