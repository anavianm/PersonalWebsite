"""--public shell must carry nothing from private files. Plain python, no browser:  python3 tests/test_public_shell.py
Works on a COPY of dev/flights with SYNTHETIC private files, so a leak is visible even where the real ones are absent."""
import json, pathlib, re, shutil, subprocess, sys, tempfile

SRC = pathlib.Path(__file__).resolve().parent.parent
PRIV_KEY, FAKE_SPRITE = "Test Private Air", "Fake Type|Test Private Air"
BREAK = "</script><script>window.__pwned=1</script><!-- \u2028 \u2029"


def run(tree, *args):
    return subprocess.run([sys.executable, str(tree / "build.py"), *args], capture_output=True, text=True)


with tempfile.TemporaryDirectory() as td:
    td = pathlib.Path(td)
    tree = td / "flights_src"
    shutil.copytree(SRC, tree, ignore=shutil.ignore_patterns("__pycache__", "tests", "tools"))
    sys.path.insert(0, str(tree))
    import importlib; build = importlib.import_module("build")
    # the private livery also carries a script-tag breakout and U+2028 (inlined JSON must escape both)
    (tree / "aircraft" / "liveries.private.json").write_text(json.dumps({PRIV_KEY: {"svg": "<g/>", "note": BREAK}}))
    (tree / "sprites.json").write_text(json.dumps({"hash": build.sprite_hash(), "sprites": {FAKE_SPRITE: "data:fake"}}))
    # would crash build_data / be read if --public touched them
    (tree / "flights.csv").write_text("garbage,not,a,real,header\n1,2\n")
    (tree / "trips.json").write_text("{not json")
    (tree / "airports.json").write_text("{not json")

    # the test can see a leak: the normal build includes both private items
    normal = build.build_page()
    assert PRIV_KEY in normal and FAKE_SPRITE in normal, "normal build should include the synthetic private data"
    # js_json: no "<" from inlined JSON, no raw U+2028/2029, and the value is unchanged once parsed
    assert "__pwned" in normal and "</script><script>window.__pwned" not in normal
    assert "\u2028" not in normal and "\u2029" not in normal, "raw U+2028/2029 in the page"
    liv = re.search(r"window\.LIVERIES=(.*?);</script>", normal).group(1)
    assert "<" not in liv and json.loads(liv)[PRIV_KEY]["note"] == BREAK, "LIVERIES not escaped / not the same value"
    for name in ("WORLD", "AIRCRAFT", "VEHICLES", "SPRITE_CACHE"):
        m = re.search(r"window\." + name + r"=(.*?);</script>", normal)
        assert m and "<" not in m.group(1), name + " inlined with a raw <"
        json.loads(m.group(1))
    # CSS can not close the style element
    css = (tree / "app.css").read_text()
    (tree / "app.css").write_text(css + "\n/* </style><script>x()</script> */\n")
    try:
        build.build_page()
        raise SystemExit("FAIL: build_page accepted CSS with </style")
    except AssertionError as e:
        assert "</style" in str(e), e
    (tree / "app.css").write_text(css)

    out = td / "out" / "shell.html"
    out.parent.mkdir()
    r = run(tree, "--public", str(out))
    assert r.returncode == 0, r.stderr
    html = out.read_text()
    assert html.count("<!--TT_HEADER-->") == 1, "TT_HEADER count"
    assert re.search(r"<body[^>]*>\s*<!--TT_HEADER-->", html), "TT_HEADER not right after <body>"
    assert "window.SPRITE_CACHE={};" in html, "SPRITE_CACHE not empty"
    assert "<title>tomotravel</title>" in html and 'id="home">tomotravel</a>' in html, "tomotravel title"
    assert 'id="home">tomotravel' not in normal and 'id="home">Flights</a>' in normal, "Max's page keeps Flights"
    assert PRIV_KEY not in html, "private livery leaked"
    assert FAKE_SPRITE not in html and "data:fake" not in html, "baked sprite leaked"
    assert not (tree.parent.parent / "flights").exists() and not (tree / "flights").exists()
    assert not (tree.parent / "flights").exists(), "--public wrote flights/"
    assert "window.LIVERIES=" in html and "ANA" in html  # public liveries still there
    # the tomotravel header's logout form POSTs same-origin: with no-referrer Chrome sends "Origin: null" (-> 404)
    assert '<meta name="referrer" content="same-origin">' in html and "no-referrer" not in html, "public shell referrer policy"
    assert '<meta name="referrer" content="no-referrer">' in normal, "normal build keeps no-referrer"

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
