"""Merge seats/parts/*.json into seats/seatmaps.json (configs + use), checking ids are unique and every use names a config."""
import json, pathlib, sys
here = pathlib.Path(__file__).parent
out = {"_about": "Cabin layouts per airline and aircraft type: published facts (rows, letters, cabins, pitch, monuments). "
                  "Format: seats/FORMAT.md. Drawn by seats/seatmap.js.", "configs": {}, "use": {}}
for p in sorted((here / "parts").glob("*.json")):
    d = json.loads(p.read_text())
    for k, v in d.get("configs", {}).items():
        if k in out["configs"]:
            sys.exit(f"{p.name}: duplicate config id {k}")
        out["configs"][k] = v
    for k, v in d.get("use", {}).items():
        out["use"].setdefault(k, []).extend(v)
# seat upholstery colours per config (seats/colors.json: {config id: {"Y": "#hex", ...}, "_source": ...})
cp = here / "colors.json"
if cp.exists():
    for k, v in json.loads(cp.read_text()).items():
        if k in out["configs"] and isinstance(v, dict):
            out["configs"][k]["colors"] = {c: v[c] for c in "FJWY" if c in v}
cb = here / "cabins.json"
if cb.exists():
    out["cabins"] = {k: {"cabin_m": v.get("cabin_m"), "upper_cabin_m": v.get("upper_cabin_m")}
                     for k, v in json.loads(cb.read_text()).items() if isinstance(v, dict) and (v.get("cabin_m") or v.get("upper_cabin_m"))}
bad = [(k, u["config"]) for k, us in out["use"].items() for u in us if u["config"] not in out["configs"]]
if bad:
    sys.exit(f"use entries naming no config: {bad}")
# public repo: no personal travel details in the layout data (flight numbers, user seats, single-day use windows)
import re
FLT = re.compile(r"\b(UA|DL|JL|NH|KE|CI|BR|CX|BA|B6|AA|ZG|MM|GK|HA|AS|WN|JQ)[0-9]{2,4}\b|\b20[0-9]{2}-[01][0-9]-[0-3][0-9]\b|\buser\b|boarding|booking", re.I)
txt = [(k, f, str(c.get(f, ""))) for k, c in out["configs"].items() for f in ("name", "note", "source")]
leaks = [t for t in txt if FLT.search(t[2])] + [(k, "use", u) for k, us in out["use"].items() for u in us
                                               if "note" in u or (u.get("from") and u.get("from") == u.get("to"))]
if leaks:
    sys.exit(f"personal-looking text in layout data: {leaks[:5]}")
(here / "seatmaps.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
print(f"seatmaps.json: {len(out['configs'])} configs, {len(out['use'])} airline|type keys")
