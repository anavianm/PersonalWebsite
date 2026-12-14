#!/usr/bin/env python3
"""Write data/suggestions.json (the /data form's <datalist> options) from the public dev/flights aircraft data:
airlines = dev/flights/aircraft/liveries.json keys except dated older schemes (records with "of", which legs get
from their date, e.g. JAL Arc of the Sun), aircraft = dev/flights/aircraft/aircraft.json type names
(keys starting with "_" are notes, not entries). Public files only; liveries.private.json is never read.

  python3 tomotravel/tools/make_suggestions.py        (commit the result; the binary include_str!s it)
"""
import json, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
AC = ROOT.parent / "dev" / "flights" / "aircraft"


def names(path):
    d = json.loads(path.read_text(encoding="utf-8"))
    keys = [k for k in d if not k.startswith("_") and not (isinstance(d[k], dict) and d[k].get("of"))]
    bad = [k for k in keys if set(k) & set('<>"')]
    assert not bad, f"{path.name}: names with < > \" would fail validation: {bad}"
    return sorted(keys, key=lambda k: (k.casefold(), k))


out = {"airlines": names(AC / "liveries.json"), "aircraft": names(AC / "aircraft.json")}
(ROOT / "data" / "suggestions.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
print(f"suggestions.json: {len(out['airlines'])} airlines, {len(out['aircraft'])} aircraft")
