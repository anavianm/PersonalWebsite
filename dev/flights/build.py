#!/usr/bin/env python3
"""Build the private flights page.

  python3 dev/flights/build.py

Writes:
  flights/index.html  page code + vendored libraries, no personal data (committed)
  flights/data.json   legs and trips from flights.csv + trips.json (git-ignored; upload with scp)
"""
import base64, csv, json, math, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
OUT = HERE.parent.parent / "flights"

# airports used by the data: {"IATA": [lat, lon, city, country]}. The list itself shows where the user has
# flown, so it lives in a git-ignored airports.json next to flights.csv (public repo).
_AP = json.loads((HERE / "airports.json").read_text()) if (HERE / "airports.json").exists() else {}
AIRPORTS = {k: tuple(v[:3]) for k, v in _AP.items()}
COUNTRY = {k: v[3] for k, v in _AP.items()}


def gc_miles(a, b):
    la1, lo1, _ = AIRPORTS[a]; la2, lo2, _ = AIRPORTS[b]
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
    return {"legs": legs, "trips": trips, "airports": airports}


def font_face():
    """8-bit mode font (Press Start 2P, SIL OFL, see vendor/OFL-PressStart2P.txt), inlined as base64: no network request."""
    f = HERE / "vendor" / "PressStart2P-Regular.woff2"
    if not f.exists():
        return ""
    return ('@font-face{font-family:"Press Start 2P";font-style:normal;font-weight:400;font-display:swap;'
            'src:url(data:font/woff2;base64,' + base64.b64encode(f.read_bytes()).decode() + ') format("woff2")}\n')


def build_page():
    v = HERE / "vendor"
    parts = {
        "/*__CSS__*/": font_face() + (HERE / "app.css").read_text(),
        "/*__THREE__*/": (v / "three.min.js").read_text(),
        "/*__TOPOJSON__*/": (v / "topojson-client.min.js").read_text(),
        "/*__WORLD__*/": "window.WORLD=" + (v / "countries-50m.json").read_text() + ";",
        "/*__AIRCRAFT__*/": ("window.AIRCRAFT=" + (HERE / "aircraft" / "aircraft.json").read_text() + ";"
                             if (HERE / "aircraft" / "aircraft.json").exists() else ""),
        # liveries.json holds SVG markup; escape "</" so nothing in it can close the script tag
        "/*__LIVERIES__*/": ("window.LIVERIES=" + (HERE / "aircraft" / "liveries.json").read_text().replace("</", "<\\/") + ";"
                             if (HERE / "aircraft" / "liveries.json").exists() else ""),
        "/*__PLANE__*/": (HERE / "aircraft" / "plane.js").read_text() if (HERE / "aircraft" / "plane.js").exists() else "",
        "/*__SPRITE__*/": (HERE / "aircraft" / "sprite.js").read_text() if (HERE / "aircraft" / "sprite.js").exists() else "",
        "/*__APP__*/": (HERE / "app.js").read_text(),
    }
    html = (HERE / "template.html").read_text()
    for k, val in parts.items():
        assert "</script" not in val.lower() or k == "/*__CSS__*/", f"{k} contains </script"
        html = html.replace(k, val)
    return html


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    (OUT / "index.html").write_text(build_page())
    if (HERE / "flights.csv").exists():
        data = build_data()
        (OUT / "data.json").write_text(json.dumps(data, separators=(",", ":")))
        print(f"data.json: {len(data['legs'])} legs, {len(data['trips'])} trips")
    print(f"index.html: {(OUT / 'index.html').stat().st_size / 1e6:.2f} MB")
