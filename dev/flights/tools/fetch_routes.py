#!/usr/bin/env python3
"""Fetch the real paths of the train and bus rides into routes.json (git-ignored).

  python3 dev/flights/tools/fetch_routes.py [--force] [--only KEY] [--check] [--resimplify] [--metros]

--metros fetches the metro lines in metros.json instead (git-ignored): each line's whole track, terminus to terminus,
from the OSM route relations named like its osm_name, stored as "metro:<line id>" (same graph path and checks as rail).

--check only re-validates the stored paths (no network) and exits 1 if any fails.
--resimplify re-simplifies the unsimplified copies kept in routes.raw.json (git-ignored; no network).

Reads ground.csv + stations.json, and for each distinct (station pair, operator):
  rail: OpenStreetMap route relations (Overpass API) whose name matches the line used; the member ways become a graph
        and the shortest path between the two stations' nearest track nodes is the ride's path (this stitches the
        relation's ways in order and trims it to the two stations)
  bus:  a driving route from the public OSRM server
then simplifies it (Douglas-Peucker at 1/3000 of its length, 40-300 m, coarser past MAX_PTS points) and stores
{"FROM-TO|operator": [[lat, lon], ...]} with FROM-TO in sorted order (the path runs from the first code to the second;
the reverse ride reuses it). Existing keys are kept unless --force.

Data (c) OpenStreetMap contributors, ODbL. Routing by OSRM (project-osrm.org demo server: light use only).
"""
import csv, heapq, json, math, pathlib, sys, time, urllib.parse, urllib.request

HERE = pathlib.Path(__file__).resolve().parent.parent
OUT = HERE / "routes.json"
OVERPASS = "https://overpass-api.de/api/interpreter"
OSRM = "https://router.project-osrm.org/route/v1/driving/"
UA = {"User-Agent": "travel-dashboard-route-fetch/1.0"}
# simplification tolerance: finer for short rides (they are seen close up), 40-300 m; at most MAX_PTS points a path
TOL_MIN, TOL_MAX, MAX_PTS = 40, 300, 700
RAW = HERE / "routes.raw.json"  # unsimplified paths (git-ignored), so the tolerance can change without refetching
# a path is refused unless: both ends snap within SNAP_M of the stations, no hop in the unsimplified path that is not
# one mapped track segment is longer than GAP_M (a stitch across disconnected pieces), it is at most MAX_RATIO x the straight line, and it never comes back
# near a spot it passed more than 3 km earlier (loops, wrong-way pieces; station throats are exempt)
SNAP_M, GAP_M = 1000, 5000
MAX_RATIO = {"rail": 1.5, "bus": 1.6, "metro": 8}  # rail: Tokyo-Iiyama via Nagano is a real 1.41;
# metro: whole lines can be U-shaped (NYC M: Forest Hills-Middle Village via Manhattan is a real 7.65)

# which OSM route relations carry each rail ride: matched on the ride's train name (first match wins), else operator
RAIL_LINES = [
    ("train", r"^Nozomi", "東海道新幹線|山陽新幹線|Tokaido Shinkansen|Sanyo Shinkansen"),
    ("train", r"^Toki", "上越新幹線|Joetsu Shinkansen"),
    ("train", r"^Hakutaka", "北陸新幹線|Hokuriku Shinkansen"),
    ("operator", r"^Amtrak$", "Northeast Regional|Northeast Corridor"),
    ("operator", r"^LIRR$", "Port Washington"),
    ("operator", r"^NJ Transit$", "Northeast Corridor"),
    ("operator", r"^Heathrow Express$", "Heathrow Express"),
]


def hav(a, b):
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b[1] - a[1]) / 2) ** 2
    return 2 * 6371008.8 * math.asin(math.sqrt(min(1, h)))


def get_json(url, data=None, tries=3):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=UA)
            with urllib.request.urlopen(req, timeout=240) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001  network errors are reported, then retried
            print(f"  {url.split('?')[0]}: {e}", file=sys.stderr)
            if i == tries - 1:
                raise
            time.sleep(10 * (i + 1))


def overpass_ways(name_re, a, b):
    s, w = min(a[0], b[0]) - 0.3, min(a[1], b[1]) - 0.3
    n, e = max(a[0], b[0]) + 0.3, max(a[1], b[1]) + 0.3
    q = f"""[out:json][timeout:240];
relation["route"~"^(train|railway|high_speed|subway|light_rail)$"]["name"~"{name_re}"]({s},{w},{n},{e});
way(r)["railway"~"^(rail|light_rail|subway)$"];
out geom;"""
    d = get_json(OVERPASS, urllib.parse.urlencode({"data": q}).encode())
    return [el for el in d["elements"] if el["type"] == "way" and el.get("geometry")]


def rail_path(ways, a, b):
    """Shortest path over the ways' track graph between the nodes nearest a and b."""
    pos, adj, mapped = {}, {}, set()
    def link(u, v):
        d = hav(pos[u], pos[v]); adj.setdefault(u, []).append((v, d)); adj.setdefault(v, []).append((u, d))
    ends = []
    for w in ways:
        ids, g = w["nodes"], w["geometry"]
        for i, g_ in zip(ids, g):
            pos[i] = (g_["lat"], g_["lon"])
        for u, v in zip(ids, ids[1:]):
            link(u, v); mapped.add(frozenset((u, v)))
        ends += [ids[0], ids[-1]]
    # bridge small gaps between ways that do not share a node (mapping gaps, station areas)
    for i, u in enumerate(ends):
        for v in ends[i + 1:]:
            if u != v and hav(pos[u], pos[v]) < 60:
                link(u, v)
    na = min(pos, key=lambda k: hav(pos[k], a)); nb = min(pos, key=lambda k: hav(pos[k], b))
    snap = (hav(pos[na], a), hav(pos[nb], b))
    dist, prev, pq = {na: 0}, {}, [(0, na)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == nb:
            break
        if d > dist.get(u, 1e18):
            continue
        for v, w in adj.get(u, ()):
            if d + w < dist.get(v, 1e18):
                dist[v] = d + w; prev[v] = u; heapq.heappush(pq, (d + w, v))
    if nb not in dist:
        raise RuntimeError("stations are not connected on these lines")
    out, u = [nb], nb
    while u != na:
        u = prev[u]; out.append(u)
    nodes = list(reversed(out))
    # which hops are one mapped track segment (a long straight tunnel or bridge can be a single 8 km segment);
    # the others are the <60 m links this function added between ways
    seg = [frozenset((u, v)) in mapped for u, v in zip(nodes, nodes[1:])]
    return [list(a)] + [list(pos[u]) for u in nodes] + [list(b)], snap, seg


def bus_path(a, b):
    url = f"{OSRM}{a[1]},{a[0]};{b[1]},{b[0]}?overview=full&geometries=geojson"
    d = get_json(url)
    if d.get("code") != "Ok":
        raise RuntimeError(d.get("code"))
    return [list(a)] + [[c[1], c[0]] for c in d["routes"][0]["geometry"]["coordinates"]] + [list(b)]


def simplify(pts, tol):
    """Douglas-Peucker in a local equirectangular projection (metres)."""
    lat0 = math.radians(sum(p[0] for p in pts) / len(pts))
    xy = [(math.radians(p[1]) * math.cos(lat0) * 6371008.8, math.radians(p[0]) * 6371008.8) for p in pts]
    keep, stack = {0, len(pts) - 1}, [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (x1, y1), (x2, y2) = xy[i], xy[j]
        dx, dy = x2 - x1, y2 - y1; L = math.hypot(dx, dy) or 1e-9
        best, bi = -1, None
        for k in range(i + 1, j):
            x, y = xy[k]
            t = max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / (L * L)))
            dd = math.hypot(x - x1 - t * dx, y - y1 - t * dy)
            if dd > best:
                best, bi = dd, k
        if bi is not None and best > tol:
            keep.add(bi); stack += [(i, bi), (bi, j)]
    return [[round(pts[k][0], 4), round(pts[k][1], 4)] for k in sorted(keep)]


def problems(raw, A, B, kind, seg=None):
    """Why a path is wrong (empty list = fine). raw runs station A, track/road points..., station B.
    seg[i]: the hop raw[i+1] -> raw[i+2] is a single mapped segment (exempt from the jump check: long tunnels)."""
    bad = []
    if hav(raw[0], raw[1]) > SNAP_M or hav(raw[-2], raw[-1]) > SNAP_M:
        bad.append(f"ends {hav(raw[0], raw[1]):.0f} m / {hav(raw[-2], raw[-1]):.0f} m from the stations")
    hops = [0 if seg and i < len(seg) and seg[i] else hav(u, v) for i, (u, v) in enumerate(zip(raw[1:-2], raw[2:-1]))]
    if hops and max(hops) > GAP_M:
        i = hops.index(max(hops)) + 1
        bad.append(f"{max(hops) / 1000:.1f} km jump at {raw[i]} -> {raw[i + 1]}")
    ratio = sum(hav(u, v) for u, v in zip(raw, raw[1:])) / max(1, hav(A, B))
    if ratio > MAX_RATIO[kind]:
        bad.append(f"{ratio:.2f}x the straight line")
    # retracing: the path comes back within ~250 m of where it was more than 3 km earlier (loops, wrong-way pieces)
    seen, s_, prev = {}, 0.0, None
    for q in raw[1:-1]:
        if prev is not None:
            s_ += hav(prev, q)
        prev = q
        if hav(q, A) < SNAP_M * 2 or hav(q, B) < SNAP_M * 2:
            continue  # station throats and snapping may turn back a little
        cy, cx = round(q[0] / 0.0025), round(q[1] / (0.0025 / max(0.2, math.cos(math.radians(q[0])))))
        near = [seen[c] for c in ((cy + i, cx + j) for i in (-1, 0, 1) for j in (-1, 0, 1)) if c in seen]
        if near and min(near) < s_ - 3000:
            bad.append(f"comes back on itself at {list(q)}")
            break
        seen.setdefault((cy, cx), s_)
    return bad


def metro_lines():
    """{"metro:<line id>": line} from metros.json (git-ignored; empty without it)."""
    mp = HERE / "metros.json"
    if not mp.exists():
        return {}
    return {f"metro:{ln['id']}": ln for s in json.loads(mp.read_text())["systems"] for ln in s["lines"]}


def check_stored(have, st, todo):
    """Re-check stored (simplified) paths: ends at the stations, length ratio, no doubling back."""
    n, metros = 0, metro_lines()
    for key, p in have.items():
        if key.startswith("metro:"):
            if key not in metros:
                continue  # a line since removed from metros.json: not shown, nothing to check
            a, b = "A", "B"
            pts = {"A": metros[key]["termini"][0], "B": metros[key]["termini"][1]}
        else:
            a, b = key.split("|")[0].split("-")
            pts = st
        kind = "metro" if key.startswith("metro:") else "bus" if key in todo and todo[key]["service"] == "bus" else "rail"
        dense = [p[0]]
        for u, v in zip(p, p[1:]):
            n_ = max(1, int(hav(u, v) // 100))
            dense += [(u[0] + (v[0] - u[0]) * k / n_, u[1] + (v[1] - u[1]) * k / n_) for k in range(1, n_ + 1)]
        bad = [x for x in problems([p[0]] + dense + [p[-1]], tuple(pts[a][:2]), tuple(pts[b][:2]), kind) if "jump" not in x]
        if hav(p[0], pts[a][:2]) > SNAP_M or hav(p[-1], pts[b][:2]) > SNAP_M:
            bad.append("does not end at the stations")
        print(("BAD  " if bad else "ok   ") + key + (": " + "; ".join(bad) if bad else ""))
        n += bool(bad)
    return n


def simplify_path(raw):
    """Douglas-Peucker at a tolerance that grows with the path's length (1/3000 of it, 40-300 m), coarser if needed."""
    L = sum(hav(u, v) for u, v in zip(raw, raw[1:]))
    tol = max(TOL_MIN, min(TOL_MAX, L / 3000)); p = simplify(raw, tol)
    while len(p) > MAX_PTS:
        tol *= 1.3; p = simplify(raw, tol)
    return p, tol


def length_mi(p):
    return sum(hav(u, v) for u, v in zip(p, p[1:])) / 1609.344


def main():
    force, only = "--force" in sys.argv, sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None
    st = json.loads((HERE / "stations.json").read_text())
    rides = list(csv.DictReader(open(HERE / "ground.csv", newline="")))
    have = json.loads(OUT.read_text()) if OUT.exists() else {}
    todo = {}
    for r in rides:
        a, b = sorted((r["from"], r["to"]))
        todo.setdefault(f"{a}-{b}|{r['operator']}", r)
    raws = json.loads(RAW.read_text()) if RAW.exists() else {}
    if "--resimplify" in sys.argv:  # re-simplify the stored raw paths with the current tolerance (no network)
        for key, raw in raws.items():
            have[key], tol = simplify_path(raw)
            print(f"{key}: {len(raw)} -> {len(have[key])} pts (tol {tol:.0f} m)")
        OUT.write_text(json.dumps(have, separators=(",", ":"), ensure_ascii=False))
        print(f"routes.json: {len(have)} paths, {OUT.stat().st_size / 1e3:.0f} kB"); return
    if "--check" in sys.argv:
        sys.exit(1 if check_stored(have, st, todo) else 0)
    import re
    if "--metros" in sys.argv:
        for key, ln in metro_lines().items():
            if (key in have and not force) or (only and key != only):
                continue
            A, B = tuple(ln["termini"][0]), tuple(ln["termini"][1])
            try:
                raw, snap, seg = rail_path(overpass_ways(ln["osm_name"], A, B), A, B)
                time.sleep(2)
            except Exception as e:  # noqa: BLE001
                print(f"FAIL {key}: {e}"); continue
            bad = problems(raw, A, B, "metro", seg)
            if bad:
                print(f"REFUSED {key}: " + "; ".join(bad)); continue
            raws[key] = [[round(q[0], 6), round(q[1], 6)] for q in raw]
            RAW.write_text(json.dumps(raws, separators=(",", ":")))
            have[key], tol = simplify_path(raw)
            print(f"{key}: {len(raw)} -> {len(have[key])} pts (tol {tol:.0f} m), snap {snap[0]:.0f} m / {snap[1]:.0f} m")
            OUT.write_text(json.dumps(have, separators=(",", ":"), ensure_ascii=False))
        return
    for key, r in todo.items():
        if (key in have and not force) or (only and key != only):
            continue
        a, b = key.split("|")[0].split("-")
        A, B = tuple(st[a][:2]), tuple(st[b][:2])
        try:
            if r["service"] == "bus":
                raw = bus_path(A, B); src = "osrm"; seg = None
            else:
                line = next((rx for f, m, rx in RAIL_LINES if re.search(m, r["train"] if f == "train" else r["operator"])), None)
                if not line:
                    print(f"skip {key}: no rail line configured"); continue
                raw, snap, seg = rail_path(overpass_ways(line, A, B), A, B); src = f"osm (snap {snap[0]:.0f} m / {snap[1]:.0f} m)"
                time.sleep(2)  # be gentle with the public Overpass server
        except Exception as e:  # noqa: BLE001
            print(f"FAIL {key}: {e}"); continue
        bad = problems(raw, A, B, "bus" if r["service"] == "bus" else "rail", seg)
        if bad:
            print(f"REFUSED {key}: " + "; ".join(bad)); continue
        raws[key] = [[round(q[0], 6), round(q[1], 6)] for q in raw]
        RAW.write_text(json.dumps(raws, separators=(",", ":")))
        p, tol = simplify_path(raw)
        have[key] = p
        print(f"{key}: {len(raw)} -> {len(p)} pts (tol {tol:.0f} m), {length_mi(p):.0f} mi vs {hav(A, B) / 1609.344:.0f} mi direct, {src}")
        OUT.write_text(json.dumps(have, separators=(",", ":"), ensure_ascii=False))
    print(f"routes.json: {len(have)} paths, {OUT.stat().st_size / 1e3:.0f} kB" if OUT.exists() else "no routes")


if __name__ == "__main__":
    main()
