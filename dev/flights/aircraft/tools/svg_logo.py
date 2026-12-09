"""Normalise downloaded logo SVGs: strip scripts, event handlers, external refs and editor metadata;
set an explicit viewBox; optionally crop (fractions of the viewBox) and recolour everything to one colour."""
import re
def _num(v):
    m = re.match(r'\s*([\d.]+)', v or ''); return float(m.group(1)) if m else None
def clean(src):
    s = re.sub(r'<\?xml.*?\?>|<!DOCTYPE.*?>|<!--.*?-->', '', src, flags=re.S)
    s = re.sub(r'<(script|metadata|sodipodi:namedview|foreignObject)\b.*?</\1>|<(script|metadata|sodipodi:namedview)\b[^>]*/>', '', s, flags=re.S | re.I)
    s = re.sub(r'\s+on\w+\s*=\s*("[^"]*"|\'[^\']*\')', '', s, flags=re.I)
    s = re.sub(r'(xlink:)?href\s*=\s*"(?!#|data:)[^"]*"', '', s, flags=re.I)
    s = re.sub(r'\s+(sodipodi|inkscape):[\w-]+\s*=\s*"[^"]*"', '', s)
    return s.strip()
def root(s):
    m = re.search(r'<svg\b[^>]*>', s, flags=re.S); return m
def viewbox(s):
    tag = root(s).group(0)
    vb = re.search(r'viewBox\s*=\s*"([^"]+)"', tag)
    if vb: return [float(x) for x in re.split(r'[\s,]+', vb.group(1).strip())]
    w = _num((re.search(r'\bwidth\s*=\s*"([^"]+)"', tag) or [None, None])[1]); h = _num((re.search(r'\bheight\s*=\s*"([^"]+)"', tag) or [None, None])[1])
    return [0, 0, w, h]
def make(src, crop=None, color=None, pad=0.0):
    s = clean(src); x, y, w, h = viewbox(s)
    if crop:
        x, y, w, h = x + crop[0] * w, y + crop[1] * h, (crop[2] - crop[0]) * w, (crop[3] - crop[1]) * h
    x, y, w, h = x - pad * w, y - pad * h, w * (1 + 2 * pad), h * (1 + 2 * pad)
    tag = root(s).group(0)
    nt = re.sub(r'\s(viewBox|width|height|preserveAspectRatio)\s*=\s*"[^"]*"', '', tag)
    nt = nt[:-1].rstrip('/') + ' viewBox="%g %g %g %g" width="%g" height="%g" preserveAspectRatio="xMidYMid meet">' % (x, y, w, h, w, h)
    s = s.replace(tag, nt, 1)
    if color:
        s = s.replace(nt, nt + '<style>*{fill:%s !important;stroke:none !important}</style>' % color, 1)
    return re.sub(r'\s+', ' ', s)
