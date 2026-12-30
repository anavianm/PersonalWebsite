#!/usr/bin/env python3
"""Build the private flights page.

  python3 dev/flights/build.py

Writes:
  flights/index.html  page code + vendored libraries, no personal data (committed)
  --public OUT.html   shell only (no sprites, no private liveries) for the tomotravel server
  flights/data.json   legs and trips from flights.csv + trips.json (git-ignored; upload with scp). The site is PUBLIC:
                      upcoming travel and trips still under way are left out (past_only), so nobody can read when the user is away
"""
import base64, csv, datetime, hashlib, json, math, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent.parent / "flights"

# airports used by the data: {"IATA": [lat, lon, city, country]}. The list itself shows where the user has
# flown, so it lives in a git-ignored airports.json next to flights.csv (public repo).
# (--public builds only the shell and never reads private files, airports.json included)
_AP = {} if "--public" in sys.argv else (
    json.loads((HERE / "airports.json").read_text()) if (HERE / "airports.json").exists() else {})
AIRPORTS = {k: tuple(v[:3]) for k, v in _AP.items()}
COUNTRY = {k: v[3] for k, v in _AP.items()}


def gc_miles(a, b, table=None):
    t = AIRPORTS if table is None else table
    la1, lo1 = t[a][:2]; la2, lo2 = t[b][:2]
    p1, p2 = math.radians(la1), math.radians(la2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lo2 - lo1) / 2) ** 2
    return round(2 * 3958.8 * math.asin(math.sqrt(h)))


if {"BOS", "JFK", "HND"} <= AIRPORTS.keys():  # self-check
    assert abs(gc_miles("BOS", "JFK") - 187) <= 2, gc_miles("BOS", "JFK")
    assert abs(gc_miles("JFK", "HND") - 6758) <= 15, gc_miles("JFK", "HND")


def build_data():
    rows = sorted(csv.DictReader(open(HERE / "flights.csv", newline="")), key=lambda r: (r["date"], r["flight"]))
    missing = {c for r in rows for c in (r["from"], r["to"]) if c not in AIRPORTS}
    if missing:
        sys.exit(f"add coordinates for: {sorted(missing)}")
    legs = [{
        "date": r["date"], "flight": r["flight"], "airline": r["airline"], "from": r["from"], "to": r["to"],
        "aircraft": r["aircraft"] or "Unknown", "status": r["status"], "miles": gc_miles(r["from"], r["to"]),
        **({"est": True} if r.get("est") else {}), **({"livery": r["livery"]} if r.get("livery") else {}),
        # seat flown (private like the rest of the leg): row+letter, cabin F/J/W/Y, confirmed|assigned|estimated
        **({"seat": r["seat"].lstrip("0"), "seat_conf": r.get("seat_conf") or "assigned", **({"cabin": r["cabin"]} if r.get("cabin") else {})}
           if r.get("seat") else {}),
    } for r in rows]
    key = {f'{l["date"]} {l["flight"]}': i for i, l in enumerate(legs)}
    trips = []
    tp = HERE / "trips.json"
    if tp.exists():
        for t in json.load(open(tp)):
            idx = [key[k] for k in t["legs"] if k in key]
            if idx:
                trips.append({"name": t["name"], "legs": idx})
    used = {c for l in legs for c in (l["from"], l["to"])}
    airports = {c: {"lat": AIRPORTS[c][0], "lon": AIRPORTS[c][1], "city": AIRPORTS[c][2], "country": COUNTRY.get(c, "US")}
                for c in sorted(used)}
    rides, stations, paths = build_ground()
    out = {"legs": legs, "trips": trips, "airports": airports, "rides": rides, "stations": stations, "paths": paths}
    metros = build_metros(paths)
    if metros:
        out["metros"] = metros
    # finer coast and border lines round the rides (tools/fetch_detail.py; git-ignored: the boxes show where they are)
    if rides and (HERE / "detail.json").exists():
        out["detail"] = json.loads((HERE / "detail.json").read_text())["regions"]
    return out


def past_only(data, today=None):
    """data without any travel still marked upcoming or dated after today, nor the trips, airports, stations and paths
    only that travel uses. A leg stays hidden until its status is changed in the CSV, even once its date has passed.
    A trip with any hidden leg is hidden whole: an outbound flight without its return says "away right now"."""
    today = today or datetime.date.today().isoformat()
    ok = lambda x: x["status"].strip().lower() != "upcoming" and x["date"] <= today
    under_way = {i for t in data["trips"] if not all(ok(data["legs"][i]) for i in t["legs"]) for i in t["legs"]}
    keep = [i for i, l in enumerate(data["legs"]) if ok(l) and i not in under_way]
    new = {old: i for i, old in enumerate(keep)}
    trips = [{**t, "legs": [new[i] for i in t["legs"] if i in new]} for t in data["trips"]]
    out = {**data, "legs": [data["legs"][i] for i in keep], "trips": [t for t in trips if t["legs"]],
           "rides": [r for r in data["rides"] if ok(r)]}
    for table, rows in (("airports", out["legs"]), ("stations", out["rides"])):
        used = {c for r in rows for c in (r["from"], r["to"])}
        out[table] = {c: v for c, v in data[table].items() if c in used}
    used = {r.get("path") for r in out["rides"]} | {ln.get("path") for s in data.get("metros", []) for ln in s["lines"]}
    out["paths"] = {k: v for k, v in data["paths"].items() if k in used}
    return out


def build_ground():
    """Trains and buses from the git-ignored ground.csv + stations.json (both optional)."""
    gp, sp = HERE / "ground.csv", HERE / "stations.json"
    if not gp.exists():
        return [], {}, {}
    st = json.load(open(sp)) if sp.exists() else {}
    rows = sorted(csv.DictReader(open(gp, newline="")), key=lambda r: (r["date"], r["train"]))
    missing = {c for r in rows for c in (r["from"], r["to"]) if c not in st}
    if missing:
        sys.exit(f"add station coordinates for: {sorted(missing)}")
    rides = [{
        "date": r["date"], "train": r["train"], "operator": r["operator"], "service": r["service"],
        "vehicle": r["vehicle"], "from": r["from"], "to": r["to"], "status": r["status"],
        "miles": gc_miles(r["from"], r["to"], st),
    } for r in rows]
    # real track / road paths from tools/fetch_routes.py (git-ignored routes.json), keyed "A-B|operator" with A < B.
    # Each path is stored once in "paths"; a ride names it in "path" (and runs it backwards when it goes B -> A)
    rp = HERE / "routes.json"
    allp = json.loads(rp.read_text()) if rp.exists() else {}
    paths = {}
    for r in rides:
        a, b = sorted((r["from"], r["to"]))
        k = f"{a}-{b}|{r['operator']}"
        if len(allp.get(k) or []) >= 2:
            paths[k] = allp[k]
            r["path"] = k
            r["track_miles"] = round(sum(_hav_mi(p, q) for p, q in zip(allp[k], allp[k][1:])))
    used = {c for r in rides for c in (r["from"], r["to"])}
    stations = {c: {"lat": st[c][0], "lon": st[c][1], "name": st[c][2], "country": st[c][3],
                    **({"city": st[c][4]} if len(st[c]) > 4 else {})} for c in sorted(used)}  # city: its passport stamp
    return rides, stations, paths


def build_metros(paths):
    """Metro systems from the git-ignored metros.json: per city, the lines and trains ridden (no dates, no miles).
    A line's whole track (tools/fetch_routes.py --metros, routes.json key "metro:<line id>") goes into paths."""
    mp = HERE / "metros.json"
    if not mp.exists():
        return []
    rp = HERE / "routes.json"
    allp = json.loads(rp.read_text()) if rp.exists() else {}
    out = []
    for s in json.loads(mp.read_text())["systems"]:
        lines = []
        for ln in s["lines"]:
            x = {k: ln.get(k) for k in ("id", "name", "operator", "color")}  # no colour: the page falls back to grey
            k = f"metro:{ln['id']}"
            if len(allp.get(k) or []) >= 2:
                paths[k] = allp[k]
                x["path"] = k
            x["vehicles"] = list(ln["vehicles"])
            lines.append(x)
        out.append({"id": s["id"], "city": s["city"], "country": s["country"], "lines": lines})
    return out


def _hav_mi(p, q):
    """Great-circle miles between two [lat, lon] points, unrounded."""
    p1, p2 = math.radians(p[0]), math.radians(q[0])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(q[1] - p[1]) / 2) ** 2
    return 2 * 3958.8 * math.asin(math.sqrt(min(1, h)))


def font_face():
    """8-bit mode font (Press Start 2P, SIL OFL, see vendor/OFL-PressStart2P.txt), inlined as base64: no network request."""
    f = HERE / "vendor" / "PressStart2P-Regular.woff2"
    if not f.exists():
        return ""
    return ('@font-face{font-family:"Press Start 2P";font-style:normal;font-weight:400;font-display:swap;'
            'src:url(data:font/woff2;base64,' + base64.b64encode(f.read_bytes()).decode() + ') format("woff2")}\n')


# pre-rendered sprites (tools/bake_sprites.py). The pair list shows what the user flew, so sprites.json is git-ignored.
# The cache is only used while the files that draw sprites are unchanged.
SPRITE_SOURCES = ("aircraft/plane.js", "aircraft/sprite.js", "aircraft/aircraft.json", "aircraft/liveries.json",
                  "aircraft/liveries.private.json")


def liveries(private=True):
    """Public liveries.json, with records from the git-ignored liveries.private.json replacing those of the same key."""
    out = json.loads((HERE / "aircraft" / "liveries.json").read_text())
    priv = HERE / "aircraft" / "liveries.private.json"
    if private and priv.exists():
        out.update({k: v for k, v in json.loads(priv.read_text()).items() if not k.startswith("_")})
    return out


def sprite_hash():
    h = hashlib.sha1()
    for f in SPRITE_SOURCES:
        h.update((HERE / f).read_bytes() if (HERE / f).exists() else b"")
    return h.hexdigest()[:12]


def sprite_cache():
    f = HERE / "sprites.json"
    if not f.exists():
        return {}
    d = json.loads(f.read_text())
    return d.get("sprites", {}) if d.get("hash") == sprite_hash() else {}


def paint_key(leg, livs, alias):
    """What a leg is painted in, as app.js paintKey(): its named livery, else a record whose "of" is the leg's airline
    and whose "from"/"until" dates cover the leg's date (an older or newer scheme), else the airline."""
    if leg.get("livery") and alias.get(leg["livery"].strip().lower()):
        return leg["livery"]
    a = alias.get(leg["airline"].strip().lower())
    for k, r in livs.items():
        if a and isinstance(r, dict) and r.get("of") and alias.get(r["of"].strip().lower()) == a \
                and (not r.get("from") or leg["date"] >= r["from"]) and (not r.get("until") or leg["date"] <= r["until"]):
            return k
    return leg["airline"]


def sprite_pairs(data):
    """Every type|paint key the page can ask for (Unknown types draw a generic narrow-body)."""
    livs = {k: v for k, v in liveries().items() if not k.startswith("_")}
    alias = {}
    for k, v in livs.items():
        alias[k.lower()] = k
        for a in v.get("aliases", []):
            alias[a.lower()] = k
    return sorted({l["aircraft"] + "|" + paint_key(l, livs, alias) for l in data["legs"]})


def js_json(obj, **kw):
    """JSON for an inline <script>: every "<" (so no value can close the tag or open a comment) and U+2028/2029 are
    written as \\u escapes. Same value once parsed."""
    return (json.dumps(obj, ensure_ascii=False, **kw)
            .replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def _read_json(f):
    return json.loads(f.read_text())


def build_page(baked=True, private_liveries=True, pairs=None):
    """pairs: bake in only these sprites (the cache may also hold types only upcoming flights use)."""
    cache = {k: v for k, v in sprite_cache().items() if pairs is None or k in pairs} if baked else {}
    v = HERE / "vendor"
    css = font_face() + (HERE / "app.css").read_text()
    assert "</style" not in css.lower(), "CSS contains </style"
    parts = {
        "/*__CSS__*/": css,
        "/*__THREE__*/": (v / "three.min.js").read_text(),
        "/*__TOPOJSON__*/": (v / "topojson-client.min.js").read_text(),
        # inlined JSON goes through js_json (liveries.json holds SVG markup)
        "/*__WORLD__*/": "window.WORLD=" + js_json(_read_json(v / "countries-50m.json"), separators=(",", ":")) + ";",
        "/*__AIRCRAFT__*/": ("window.AIRCRAFT=" + js_json(_read_json(HERE / "aircraft" / "aircraft.json")) + ";"
                             if (HERE / "aircraft" / "aircraft.json").exists() else ""),
        "/*__LIVERIES__*/": ("window.LIVERIES=" + js_json(liveries(private_liveries)) + ";"
                             if (HERE / "aircraft" / "liveries.json").exists() else ""),
        "/*__PLANE__*/": (HERE / "aircraft" / "plane.js").read_text() if (HERE / "aircraft" / "plane.js").exists() else "",
        "/*__SPRITE__*/": (HERE / "aircraft" / "sprite.js").read_text() if (HERE / "aircraft" / "sprite.js").exists() else "",
        "/*__SPRITES__*/": "window.SPRITE_CACHE=" + js_json(cache, separators=(",", ":")) + ";",
        # trains/buses sprites (window.TrainSprite); optional, and not part of the baked plane cache or its hash
        "/*__TRAINSPRITE__*/": (HERE / "trains" / "trainsprite.js").read_text() if (HERE / "trains" / "trainsprite.js").exists() else "",
        # public specs per train / bus type (trains/vehicles.json), shown in the ride panel and Stats
        "/*__VEHICLES__*/": ("window.VEHICLES=" + js_json(_read_json(HERE / "trains" / "vehicles.json"), separators=(",", ":")) + ";"
                             if (HERE / "trains" / "vehicles.json").exists() else ""),
        # cabin layouts per airline x type (public facts) and their pixel renderer (window.SEATMAPS, window.SeatMap)
        "/*__SEATMAPS__*/": ("window.SEATMAPS=" + js_json(_read_json(HERE / "seats" / "seatmaps.json"), separators=(",", ":")) + ";"
                             if (HERE / "seats" / "seatmaps.json").exists() else ""),
        "/*__SEATMAP__*/": (HERE / "seats" / "seatmap.js").read_text() if (HERE / "seats" / "seatmap.js").exists() else "",
        "/*__APP__*/": (HERE / "app.js").read_text(),
    }
    html = (HERE / "template.html").read_text()
    for k, val in parts.items():
        assert "</script" not in val.lower() or k == "/*__CSS__*/", f"{k} contains </script"
        html = html.replace(k, val)
    return html


if __name__ == "__main__":
    if sys.argv[1:] == ["--missing-sprites"]:  # keys tools/bake_sprites.py must render (all of them when the hash changed)
        have = sprite_cache()
        print(json.dumps({"hash": sprite_hash(), "keys": [k for k in sprite_pairs(past_only(build_data())) if k not in have]}))
        sys.exit(0)
    if sys.argv[1:2] == ["--merge-sprites"]:  # merge a bake result into sprites.json
        new = json.loads(pathlib.Path(sys.argv[2]).read_text())
        assert new["hash"] == sprite_hash(), "sprite sources changed since the bake started"
        merged = {**sprite_cache(), **new["sprites"]}
        (HERE / "sprites.json").write_text(json.dumps({"hash": new["hash"], "sprites": merged}, separators=(",", ":")))
        print(f"sprites.json: {len(merged)} sprites")
        sys.exit(0)
    if sys.argv[1:2] == ["--public"]:  # shell for tomotravel: no sprites, public liveries only, reads/writes nothing else
        html = build_page(baked=False, private_liveries=False)
        # tomotravel's header has a same-origin logout form; under no-referrer Chrome sends "Origin: null" and the
        # server's origin check refuses it. same-origin still sends no Referer to other sites.
        meta = '<meta name="referrer" content="no-referrer">'
        assert html.count(meta) == 1, "template referrer meta"
        html = html.replace(meta, '<meta name="referrer" content="same-origin">')
        # the friends' site is called tomotravel (the title links home to the globe either way)
        for a, b in [('<title>Flights</title>', '<title>tomotravel</title>'),
                     ('<h1><a href="#globe" id="home">Flights</a></h1>', '<h1 class="keep-case"><a href="#globe" id="home">tomotravel</a></h1>')]:
            assert html.count(a) == 1, a
            html = html.replace(a, b)
        pathlib.Path(sys.argv[2]).write_text(html)
        sys.exit(0)
    OUT.mkdir(exist_ok=True)
    data = past_only(build_data()) if (HERE / "flights.csv").exists() else None
    (OUT / "index.html").write_text(build_page(pairs=set(sprite_pairs(data)) if data else None))
    if data:
        (OUT / "data.json").write_text(json.dumps(data, separators=(",", ":")))
        print(f"data.json: {len(data['legs'])} legs, {len(data['trips'])} trips, {len(data['rides'])} rides")
        have = sprite_cache()
        miss = [k for k in sprite_pairs(data) if k not in have]
        print(f"sprites: {len(have)} baked" + (f", {len(miss)} not baked (they render in the browser)" if miss else ""))
    print(f"index.html: {(OUT / 'index.html').stat().st_size / 1e6:.2f} MB")
