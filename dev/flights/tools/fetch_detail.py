#!/usr/bin/env python3
"""Finer map detail around the train and bus rides, for the close-up globe and flat map: detail.json (git-ignored).

  python3 dev/flights/tools/fetch_detail.py [--cache DIR]

The bundled world map (vendor/countries-50m.json) is Natural Earth 1:50m: fine for the whole globe, but its coast
is a few km off when you zoom in on a 14-mile airport train. This takes Natural Earth 1:10m land, country borders
and state/province lines, clips them to boxes round the rides (each ride's path or its two stations, plus MARGIN
degrees; overlapping boxes are merged), simplifies them (Douglas-Peucker, TOL degrees) and writes
{"regions": [{"box": [s, w, n, e], "land": [ring, ...], "b0": [line, ...], "b1": [line, ...]}]} with rings and
lines as flat [lon, lat, lon, lat, ...] lists rounded to 4 decimals. build.py puts it into data.json.
The boxes show where the rides are, so the file stays git-ignored like routes.json.

Natural Earth is public domain (naturalearthdata.com). Three downloads, cached in --cache (default
~/.cache/flights-detail, a private 0700 directory: no fixed names in a shared /tmp).
"""
import json, os, pathlib, sys, tempfile, urllib.request

HERE = pathlib.Path(__file__).resolve().parent.parent
OUT = HERE / "detail.json"
BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
FILES = {"land": "ne_10m_land.geojson", "b0": "ne_10m_admin_0_boundary_lines_land.geojson",
         "b1": "ne_10m_admin_1_states_provinces_lines.geojson"}
UA = {"User-Agent": "travel-dashboard-map-detail/1.0"}
MARGIN, TOL = 0.6, 0.0006


DEFAULT_CACHE = pathlib.Path.home() / ".cache" / "flights-detail"


def cache_dir(arg=None):
    """The download cache: --cache DIR, else DEFAULT_CACHE (created 0700, and made 0700 if it already exists)."""
    d = pathlib.Path(arg) if arg else DEFAULT_CACHE
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not arg:
        os.chmod(d, 0o700)
    return d


def fetch(name, cache):
    p = cache / name
    if not p.exists():
        print("download", name)
        with urllib.request.urlopen(urllib.request.Request(BASE + name, headers=UA), timeout=300) as r:
            fd, tmp = tempfile.mkstemp(dir=cache, prefix="." + name + ".")  # complete files only, then rename
            with os.fdopen(fd, "wb") as f:
                f.write(r.read())
            os.replace(tmp, p)
    return json.loads(p.read_text())


def boxes():
    st = json.loads((HERE / "stations.json").read_text())
    routes = json.loads((HERE / "routes.json").read_text()) if (HERE / "routes.json").exists() else {}
    import csv
    bx = []
    for r in csv.DictReader(open(HERE / "ground.csv", newline="")):
        a, b = sorted((r["from"], r["to"]))
        pts = routes.get(f"{a}-{b}|{r['operator']}") or [st[a][:2], st[b][:2]]
        la = [p[0] for p in pts]; lo = [p[1] for p in pts]
        bx.append([min(la) - MARGIN, min(lo) - MARGIN, max(la) + MARGIN, max(lo) + MARGIN])
    merged = True
    while merged:  # merge overlapping boxes until none overlap
        merged = False
        for i in range(len(bx)):
            for j in range(i + 1, len(bx)):
                p, q = bx[i], bx[j]
                if p[0] <= q[2] and q[0] <= p[2] and p[1] <= q[3] and q[1] <= p[3]:
                    bx[i] = [min(p[0], q[0]), min(p[1], q[1]), max(p[2], q[2]), max(p[3], q[3])]
                    del bx[j]; merged = True
                    break
            if merged:
                break
    return [[round(v, 3) for v in b] for b in bx]


def clip_ring(ring, box):
    """Sutherland-Hodgman: a closed ring [[lon, lat], ...] clipped to box [s, w, n, e]."""
    s, w, n, e = box
    edges = [(lambda p: p[0] >= w, lambda p, q: ix(p, q, 0, w)), (lambda p: p[0] <= e, lambda p, q: ix(p, q, 0, e)),
             (lambda p: p[1] >= s, lambda p, q: ix(p, q, 1, s)), (lambda p: p[1] <= n, lambda p, q: ix(p, q, 1, n))]
    out = ring
    for inside, cut in edges:
        src, out = out, []
        for i, p in enumerate(src):
            q = src[i - 1]
            if inside(p):
                if not inside(q):
                    out.append(cut(q, p))
                out.append(p)
            elif inside(q):
                out.append(cut(q, p))
        if not out:
            return []
    return out


def ix(p, q, k, v):
    t = (v - p[k]) / ((q[k] - p[k]) or 1e-12)
    r = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]
    r[k] = v
    return r


def clip_line(line, box):
    """Pieces of a polyline inside box (segments crossing the edge are cut at it)."""
    s, w, n, e = box
    inb = lambda p: w <= p[0] <= e and s <= p[1] <= n
    pieces, cur = [], []
    for i, p in enumerate(line):
        if inb(p):
            if not cur and i:
                cur.append(edge_point(line[i - 1], p, box))
            cur.append(p)
        elif cur:
            cur.append(edge_point(p, cur[-1], box)); pieces.append(cur); cur = []
    if len(cur) > 1:
        pieces.append(cur)
    return [c for c in pieces if len(c) > 1]


def edge_point(out_p, in_p, box):
    s, w, n, e = box
    t = 1.0
    for k, lo, hi in ((0, w, e), (1, s, n)):
        d = out_p[k] - in_p[k]
        if out_p[k] > hi:
            t = min(t, (hi - in_p[k]) / d)
        elif out_p[k] < lo:
            t = min(t, (lo - in_p[k]) / d)
    return [in_p[0] + t * (out_p[0] - in_p[0]), in_p[1] + t * (out_p[1] - in_p[1])]


def simplify(pts, tol, closed=False):
    if len(pts) < 3:
        return pts
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = pts[i], pts[j]
        dx, dy = x2 - x1, y2 - y1; L = (dx * dx + dy * dy) or 1e-18
        best, bi = -1, None
        for k in range(i + 1, j):
            x, y = pts[k]
            t = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / L))
            d = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2
            if d > best:
                best, bi = d, k
        if bi is not None and best > tol * tol:
            keep.add(bi); stack += [(i, bi), (bi, j)]
    return [pts[k] for k in sorted(keep)]


def flat(pts):
    return [round(v, 4) for p in pts for v in p]


def geoms(fc, kind):
    for f in fc["features"]:
        g = f["geometry"]
        if not g:
            continue
        if kind == "land":
            for poly in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]):
                yield from poly
        else:
            yield from ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"])


def bb(pts):
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    return min(ys), min(xs), max(ys), max(xs)


def main():
    cache = cache_dir(sys.argv[sys.argv.index("--cache") + 1] if "--cache" in sys.argv else None)
    data = {k: list(geoms(fetch(f, cache), k)) for k, f in FILES.items()}
    bbs = {k: [bb(g) for g in v] for k, v in data.items()}
    regions = []
    for box in boxes():
        s, w, n, e = box
        reg = {"box": box, "land": [], "b0": [], "b1": []}
        for k in FILES:
            for g, (gs, gw, gn, ge) in zip(data[k], bbs[k]):
                if gn < s or gs > n or ge < w or gw > e:
                    continue
                if k == "land":
                    c = clip_ring(g[:-1] if g[0] == g[-1] else g, box)
                    c = simplify(c + [c[0]], TOL)[:-1] if len(c) > 2 else []
                    if len(c) > 2:
                        reg["land"].append(flat(c))
                else:
                    for piece in clip_line(g, box):
                        reg[k].append(flat(simplify(piece, TOL)))
        regions.append(reg)
        print(f"box {box}: {len(reg['land'])} land rings, {len(reg['b0'])} border / {len(reg['b1'])} state lines, "
              f"{sum(len(r) for k in FILES for r in reg[k]) // 2} points")
    OUT.write_text(json.dumps({"regions": regions}, separators=(",", ":")))
    print(f"detail.json: {len(regions)} regions, {OUT.stat().st_size / 1e3:.0f} kB")


if __name__ == "__main__":
    main()
