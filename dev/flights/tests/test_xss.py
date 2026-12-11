"""Leg text from data.json must never run as HTML (tomotravel: friends' legs are shown to other friends).
Run on the PC:  /root/pwenv/bin/python tests/test_xss.py
Serves the normal shell + a data.json whose free-text fields (airline, flight, aircraft, livery, trip name) and
city are an <img onerror> payload (as if server-side validation were bypassed), visits every tab, opens the leg
panel, hovers every Stats chart bar (data-tip tooltips) and the globe/flat-map routes, and asserts the payload
never executed and no <img src=x> was ever inserted."""
import functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

P = '<img src=x onerror="window.__pwned=1">'
DATA = {
    "legs": [
        {"date": "2024-05-01", "flight": P, "airline": P, "from": "JFK", "to": "HND", "aircraft": P, "status": "flown",
         "miles": 6758, "livery": P},
        {"date": "2025-03-02", "flight": "XX200", "airline": "Fake Air", "from": "BOS", "to": "JFK",
         "aircraft": "Unknown", "status": "upcoming", "miles": 187},
    ],
    "trips": [{"name": P, "legs": [0, 1]}],
    "airports": {
        "JFK": {"lat": 40.6413, "lon": -73.7781, "city": P, "country": "US"},
        "HND": {"lat": 35.5494, "lon": 139.7798, "city": "Tokyo Haneda", "country": "JP"},
        "BOS": {"lat": 42.3656, "lon": -71.0096, "city": "Boston", "country": "US"},
    },
    "rides": [], "stations": {}, "paths": {},
}

SITE = pathlib.Path(tempfile.mkdtemp())
(SITE / "index.html").write_text(build.build_page())
(SITE / "data.json").write_text(json.dumps(DATA))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html" % srv.server_address[1]

# record any <img src=x> ever inserted (the onerror fires async, so a quick remove would hide it from a final check)
WATCH = """
window.__imgx = 0;
new MutationObserver(function (ms) {
  ms.forEach(function (m) { m.addedNodes.forEach(function (n) {
    if (n.nodeType === 1 && ((n.matches && n.matches('img[src="x"]')) || (n.querySelector && n.querySelector('img[src="x"]')))) window.__imgx++;
  }); });
}).observe(document, { childList: true, subtree: true });
"""

fails = []


def check(pg, where):
    r = pg.evaluate("""() => ({ pwned: typeof window.__pwned !== 'undefined', imgx: window.__imgx,
                               now: document.querySelectorAll('img[src="x"]').length })""")
    if r["pwned"] or r["imgx"] or r["now"]:
        fails.append("%s: %s" % (where, r))
    print(where, r)


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    b.new_page().goto(BASE, timeout=180000)  # warm-up: the first frame in WSL Chromium is slow
    pg = b.new_page(viewport={"width": 1400, "height": 900})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:300]))
    pg.add_init_script(WATCH)
    pg.goto(BASE, timeout=180000)
    pg.wait_for_function("document.querySelector('#totals b')", timeout=120000)
    pg.wait_for_timeout(1500)
    check(pg, "globe")

    # flat map: sweep the mouse across it so route tooltips (routeTip) show
    pg.click("#z-flat")
    pg.wait_for_timeout(800)
    for y in range(120, 860, 20):
        for x in range(20, 1400, 20):
            pg.mouse.move(x, y)
    check(pg, "flat map hover")
    pg.click("#z-flat")

    for v in ["trips", "stats", "hangar", "globe"]:
        pg.evaluate("v => { location.hash = v; }", v)
        pg.wait_for_timeout(1200)
        check(pg, "tab " + v)
        if v == "stats":
            bars = pg.query_selector_all("#view-stats [data-tip]")
            assert bars, "no Stats chart bars to hover"
            shown = []
            for bar in bars:
                bar.hover(force=True)
                pg.wait_for_timeout(150)
                tip = pg.evaluate("document.querySelector('#tip').innerHTML")
                if "<img" in tip:
                    fails.append("tooltip holds a live <img>: " + tip)
                shown.append(tip)
            if not any("&lt;img" in t for t in shown):
                fails.append("no tooltip showed the payload as text: %s" % shown)
            pg.wait_for_timeout(500)
            check(pg, "stats tooltips (%d bars)" % len(bars))
        if v == "trips":
            pg.click("#view-trips button.leg")  # opens the leg panel on the globe
            pg.wait_for_timeout(1500)
            check(pg, "leg panel")
            for btn in pg.query_selector_all("#p-legs button"):
                btn.click()
                pg.wait_for_timeout(300)
            check(pg, "leg panel, both legs")

    # pixel mode re-renders the panel / hangar with sprites
    pg.click("#z-pixel")
    pg.evaluate("location.hash = 'hangar'")
    pg.wait_for_timeout(1000)
    check(pg, "pixel hangar")
    pg.evaluate("location.hash = 'trips'")
    pg.wait_for_timeout(1000)
    check(pg, "pixel trips")
    b.close()

print("page errors:", errs)
if fails:
    print("FAIL:", *fails, sep="\n  ")
    sys.exit(1)
print("test_xss: OK")
