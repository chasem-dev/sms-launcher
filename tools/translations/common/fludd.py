"""FLUDD's speech bubble (balloon.bmg) is narrow and doesn't scroll: about 13
letters a line, 6 lines. The game breaks a too-long line in the middle of a word."""
import re
TAG = re.compile(r'(\{[^}]*\})')
NARROW = set("il.,'!:;|jtfr ")
LIMIT, LINES = 12.5, 6

def units(line):
    n = 0.0
    for p in TAG.split(line):
        if not p:
            continue
        if p.startswith('{'):
            n += 2 if re.match(r'\{(A|B|X|Y|Z|L|R)\}', p) else 0
            continue
        for ch in p:
            n += 0.5 if ch in "il.,'!:;| j" else 0.75 if ch in 'tfr' else 1.25 if ch in 'mwMW' else 1
    return n

# people's speech bubbles scroll, but are as wide as about 19.5 of these units
# (the game's own lines never pass it); a longer line is broken mid-word
SPEECH = 19.5


def wrap_speech(text):
    """Each paragraph with a line too wide for a speech bubble wrapped again."""
    lead = len(text) - len(text.lstrip('\n')); trail = len(text) - len(text.rstrip('\n'))
    out = []
    for par in text.strip('\n').split('\n\n'):
        lines = par.split('\n')
        if max(units(l) for l in lines) > SPEECH:
            # the answers stay at the end of the first line, as the game's own have them
            choice = ''.join(re.findall(r'\{choice\d:[^}]*\}', par))
            par = wrap(re.sub(r'\{choice\d:[^}]*\}', '', par), SPEECH).strip('\n')
            if choice:
                first, _, rest = par.partition('\n')
                par = first + choice + ('\n' + rest if rest else '')
        out.append(par)
    return '\n' * lead + '\n\n'.join(out) + '\n' * trail


def wrap(text, limit=None):
    """Text as FLUDD's lines, keeping its blank lines (pages)."""
    limit = limit or LIMIT
    lead = len(text) - len(text.lstrip('\n')); trail = len(text) - len(text.rstrip('\n'))
    out = []
    for par in text.strip('\n').split('\n\n'):
        words = par.replace('\n', ' ').split(' '); cur = ''; lines = []
        for w in words:
            if not w:
                continue
            t = cur + ' ' + w if cur else w
            if units(t) <= limit or not cur:
                cur = t
            else:
                lines.append(cur); cur = w
        if cur:
            lines.append(cur)
        out.append('\n'.join(lines))
    return '\n' * lead + '\n\n'.join(out) + '\n' * trail

def fits(text):
    lines = text.strip('\n').split('\n')
    return len(lines) <= LINES and all(units(l) <= LIMIT + 0.01 for l in lines)


PAGE = 3


def layout_pages(text):
    """People's speech bubbles show 3 lines a page; the game's own text ends a page
    early with blank lines. Each paragraph (a run of blank lines between them in
    the translation, as in the English) wrapped to the bubble's width and padded
    with blank lines to the end of its page; the answers of a question stay at
    the end of its first line."""
    lead = len(text) - len(text.lstrip('\n')); trail = len(text) - len(text.rstrip('\n'))
    pars = [p for p in re.split(r'\n{2,}', text.strip('\n'))]
    out = []
    for k, par in enumerate(pars):
        choice = ''.join(re.findall(r'\{choice\d:[^}]*\}', par))
        lines = wrap(re.sub(r'\{choice\d:[^}]*\}', '', par), SPEECH).strip('\n').split('\n')
        if choice:
            lines[0] += choice
        if k < len(pars) - 1:
            lines += [''] * (-len(lines) % PAGE)
        out += lines
    return '\n' * lead + '\n'.join(out) + '\n' * trail


def _pages(par):
    """A paragraph as lines in pages of 3, sentences kept on one page when they fit."""
    sentences = re.findall(r'.+?(?:[.!?]+(?:\{[^}]*\})*["\')]*(?:\{[^}]*\})*(?=\s|$)|$)', par.replace('\n', ' '))
    sentences = [s.strip() for s in sentences if s.strip()]
    lines, cur = [], ''
    for s in sentences:
        both = (cur + ' ' + s) if cur else s
        w = wrap(both, SPEECH).split('\n')
        if len(w) <= PAGE:
            cur = both
            continue
        if cur:
            lines += wrap(cur, SPEECH).split('\n')
            lines += [''] * (-len(lines) % PAGE)
        w = wrap(s, SPEECH).split('\n')
        full = len(w) - (len(w) % PAGE or PAGE)
        lines += w[:full]
        cur = ' '.join(w[full:])
    if cur:
        lines += wrap(cur, SPEECH).split('\n')
    return lines


def layout_pages(text):
    """People's speech bubbles show 3 lines a page; the game's own text ends a page
    early with blank lines. Each paragraph (between runs of blank lines, as in the
    English) laid out in pages of 3 lines, a sentence moved to the next page
    rather than split when it fits there, padded with blank lines to the end of
    its page; the answers of a question stay at the end of its first line."""
    if not text.strip():
        return text
    lead = len(text) - len(text.lstrip('\n')); trail = len(text) - len(text.rstrip('\n'))
    pars = re.split(r'\n{2,}', text.strip('\n'))
    out = []
    for k, par in enumerate(pars):
        choice = ''.join(re.findall(r'\{choice\d:[^}]*\}', par))
        lines = _pages(re.sub(r'\{choice\d:[^}]*\}', '', par))
        if choice:
            lines[0] += choice
        if k < len(pars) - 1:
            lines += [''] * (-len(lines) % PAGE)
        out += lines
    return '\n' * lead + '\n'.join(out) + '\n' * trail
