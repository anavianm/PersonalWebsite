#!/usr/bin/env python3
"""Write tests/fixtures/expected.json from tests/fixtures/legs.csv using dev/flights/build.py's gc_miles.

  python3 tomotravel/tools/expected_from_python.py
build.py tolerates a missing airports.json; we feed it the committed airports.tsv instead.
"""
import csv, json, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT.parent / "dev" / "flights"))
import build  # noqa: E402

AP = {}
for line in (ROOT / "data" / "airports.tsv").read_text(encoding="utf-8").splitlines():
    iata, lat, lon, city, country = line.split("\t")[:5]
    AP[iata] = (float(lat), float(lon), city, country)
build.AIRPORTS = {k: v[:3] for k, v in AP.items()}
build.COUNTRY = {k: v[3] for k, v in AP.items()}

rows = sorted(csv.DictReader(open(ROOT / "tests/fixtures/legs.csv", newline="", encoding="utf-8")),
              key=lambda r: (r["date"], r["flight"]))
legs = [{
    "date": r["date"], "flight": r["flight"], "airline": r["airline"], "from": r["from"], "to": r["to"],
    "aircraft": r["aircraft"] or "Unknown", "status": r["status"], "miles": build.gc_miles(r["from"], r["to"]),
} for r in rows]
trips = []
for i, r in enumerate(rows):
    if not r["trip"]:
        continue
    t = next((t for t in trips if t["name"] == r["trip"]), None)
    if t is None:
        t = {"name": r["trip"], "legs": []}
        trips.append(t)
    t["legs"].append(i)
used = {c for l in legs for c in (l["from"], l["to"])}
airports = {c: {"lat": AP[c][0], "lon": AP[c][1], "city": AP[c][2], "country": AP[c][3]} for c in sorted(used)}
data = {"legs": legs, "trips": trips, "airports": airports, "rides": [], "stations": {}, "paths": {}}
(ROOT / "tests/fixtures/expected.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
