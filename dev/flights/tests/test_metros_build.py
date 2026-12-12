"""build.build_metros: metro systems from the git-ignored metros.json into data.json. Plain python (runs anywhere):
  python3 dev/flights/tests/test_metros_build.py
Synthetic data in a temp dir; no real metro data is read."""
import json, pathlib, sys, tempfile

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

LINE = {"operator": "Op", "color": "#123456", "osm_name": "x", "termini": [[1, 2], [3, 4]]}
METROS = {"systems": [
    {"id": "zed", "city": "Zed City", "country": "JP", "lines": [
        dict(LINE, id="zed-a", name="A Line", vehicles=["Car 1", "Car 2"]),
        dict(LINE, id="zed-b", name="B Line", vehicles=["Car 2"])]},
    {"id": "alp", "city": "Alpha", "country": "FR", "lines": [dict(LINE, id="alp-1", name="Line 1", vehicles=[])]},
]}
ROUTES = {"metro:zed-a": [[1, 2], [2, 3], [3, 4]], "metro:alp-1": [[5, 5]]}  # alp-1: too short to draw


def keys(o):
    if isinstance(o, dict):
        for k, v in o.items():
            yield k
            yield from keys(v)
    elif isinstance(o, list):
        for v in o:
            yield from keys(v)


def run(files):
    d = pathlib.Path(tempfile.mkdtemp())
    for name, obj in files.items():
        (d / name).write_text(json.dumps(obj))
    old, build.HERE = build.HERE, d
    try:
        paths = {}
        return build.build_metros(paths), paths
    finally:
        build.HERE = old


def test_build_metros():
    ms, paths = run({"metros.json": METROS, "routes.json": ROUTES})
    assert [s["id"] for s in ms] == ["zed", "alp"]  # file order
    a, b = ms[0]["lines"]
    assert a == {"id": "zed-a", "name": "A Line", "operator": "Op", "color": "#123456",
                 "path": "metro:zed-a", "vehicles": ["Car 1", "Car 2"]}
    assert "path" not in b and "path" not in ms[1]["lines"][0]
    assert paths == {"metro:zed-a": ROUTES["metro:zed-a"]}
    assert {"miles", "track_miles", "termini", "osm_name"}.isdisjoint(set(keys(ms)))
    assert ms[0]["city"] == "Zed City" and ms[0]["country"] == "JP"


def test_no_file():
    assert run({}) == ([], {})


if __name__ == "__main__":
    test_build_metros(); test_no_file(); print("ok")
