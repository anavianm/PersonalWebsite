"""--public shell must carry nothing from private files. Plain python, no browser:  python3 tests/test_public_shell.py
Works on a COPY of dev/flights with SYNTHETIC private files, so a leak is visible even where the real ones are absent."""
import json, pathlib, re, shutil, subprocess, sys, tempfile

SRC = pathlib.Path(__file__).resolve().parent.parent
PRIV_KEY, FAKE_SPRITE = "Test Private Air", "Fake Type|Test Private Air"


def run(tree, *args):
    return subprocess.run([sys.executable, str(tree / "build.py"), *args], capture_output=True, text=True)


with tempfile.TemporaryDirectory() as td:
    td = pathlib.Path(td)
    tree = td / "flights_src"
    shutil.copytree(SRC, tree, ignore=shutil.ignore_patterns("__pycache__", "tests", "tools"))
    sys.path.insert(0, str(tree))
    import importlib; build = importlib.import_module("build")
    (tree / "aircraft" / "liveries.private.json").write_text(json.dumps({PRIV_KEY: {"svg": "<g/>"}}))
    (tree / "sprites.json").write_text(json.dumps({"hash": build.sprite_hash(), "sprites": {FAKE_SPRITE: "data:fake"}}))
    # would crash build_data / be read if --public touched them
    (tree / "flights.csv").write_text("garbage,not,a,real,header\n1,2\n")
    (tree / "trips.json").write_text("{not json")
    (tree / "airports.json").write_text("{not json")

    # the test can see a leak: the normal build includes both private items
    normal = build.build_page()
    assert PRIV_KEY in normal and FAKE_SPRITE in normal, "normal build should include the synthetic private data"

    out = td / "out" / "shell.html"
    out.parent.mkdir()
    r = run(tree, "--public", str(out))
    assert r.returncode == 0, r.stderr
    html = out.read_text()
    assert html.count("<!--TT_HEADER-->") == 1, "TT_HEADER count"
    assert re.search(r"<body[^>]*>\s*<!--TT_HEADER-->", html), "TT_HEADER not right after <body>"
    assert "window.SPRITE_CACHE={};" in html, "SPRITE_CACHE not empty"
    assert PRIV_KEY not in html, "private livery leaked"
    assert FAKE_SPRITE not in html and "data:fake" not in html, "baked sprite leaked"
    assert not (tree.parent.parent / "flights").exists() and not (tree / "flights").exists()
    assert not (tree.parent / "flights").exists(), "--public wrote flights/"
    assert "window.LIVERIES=" in html and "ANA" in html  # public liveries still there

# parity guard: the Rust build_data port must match build.py's build_data() on the committed fixture.
# Regenerate expected.json from Python and diff against the committed copy.
TT = SRC.parent.parent / "tomotravel"
if TT.is_dir():
    exp = TT / "tests" / "fixtures" / "expected.json"
    before = exp.read_text()
    try:
        r = subprocess.run([sys.executable, str(TT / "tools" / "expected_from_python.py")], capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        assert exp.read_text() == before, "tomotravel parity: build_data() output changed; regenerated tests/fixtures/expected.json differs (update the Rust port, then commit the new fixture)"
    finally:
        exp.write_text(before)
print("test_public_shell: OK")
