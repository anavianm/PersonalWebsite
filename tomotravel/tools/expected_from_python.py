#!/usr/bin/env python3
"""Write tests/fixtures/expected.json by running dev/flights/build.py's own build_data() on tests/fixtures/legs.csv.

  python3 tomotravel/tools/expected_from_python.py

build.py reads flights.csv + trips.json from build.HERE and coordinates from build.AIRPORTS/COUNTRY. We point
HERE at a temp dir holding the fixture as flights.csv and a trips.json derived from its trip column (build.py's
format: [{"name", "legs": ["DATE FLIGHT", ...]}], trips in first-appearance order over the sorted legs), and the
airport tables at the committed airports.tsv. So any change to build_data()'s output fails the Rust parity test.
"""
import csv, json, pathlib, shutil, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT.parent / "dev" / "flights"))
import build  # noqa: E402

AP = {}
for line in (ROOT / "data" / "airports.tsv").read_text(encoding="utf-8").splitlines():
    iata, lat, lon, city, country = line.split("\t")[:5]
    AP[iata] = (float(lat), float(lon), city, country)

FIXTURE = ROOT / "tests" / "fixtures" / "legs.csv"
rows = sorted(csv.DictReader(open(FIXTURE, newline="", encoding="utf-8")), key=lambda r: (r["date"], r["flight"]))
keys = [f'{r["date"]} {r["flight"]}' for r in rows]
assert len(set(keys)) == len(keys), "fixture: date+flight must be unique (build.py's trips.json keys legs by it)"
trips = []
for r, k in zip(rows, keys):
    if r["trip"]:
        t = next((t for t in trips if t["name"] == r["trip"]), None)
        if t is None:
            trips.append(t := {"name": r["trip"], "legs": []})
        t["legs"].append(k)

tmp = pathlib.Path(tempfile.mkdtemp())
try:
    shutil.copyfile(FIXTURE, tmp / "flights.csv")
    (tmp / "trips.json").write_text(json.dumps(trips, ensure_ascii=False), encoding="utf-8")
    build.HERE = tmp
    build.AIRPORTS = {k: v[:3] for k, v in AP.items()}
    build.COUNTRY = {k: v[3] for k, v in AP.items()}
    data = build.build_data()
finally:
    shutil.rmtree(tmp)

# tomotravel has no ground travel: build_data must emit the empty ground keys as-is (no stripping needed)
assert (data["rides"], data["stations"], data["paths"]) == ([], {}, {}), "unexpected ground data"
(ROOT / "tests/fixtures/expected.json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
