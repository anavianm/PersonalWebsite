"""Leg text from data.json must never run as HTML (tomotravel: friends' legs are shown to other friends).
Run on the PC:  /root/pwenv/bin/python tests/test_xss.py
Serves the normal shell + a data.json whose free-text fields (airline, flight, aircraft, livery, trip name) and
city are an <img onerror> payload (as if server-side validation were bypassed), visits every tab, opens the leg
panel, hovers every Stats chart bar (data-tip tooltips) and the globe/flat-map routes, and asserts the payload
never executed and no <img src=x> was ever inserted.
Two more scenarios (served as rides.html / keys.html with their own data files):
  rides: trains and buses whose date/from/to/status/operator/vehicle/train/service are the payload (a ride whose date is
         the payload must be dropped);
  keys:  airline/aircraft/operator/vehicle/livery/service named "__proto__", "constructor", "toString", plus legs and rides
         that reference a missing airport / station (dropped).
For those: no payload ran, no page error, every tab (Globe, Trips, Stats, Hangar, Rail yard, Bus depot) rendered, the leg
and ride panels open, and Object.prototype gained no keys."""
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

STATIONS = {
    "AAA": {"lat": 48.84, "lon": 2.37, "name": "Alpha Central", "country": "FR"},
    "BBB": {"lat": 45.76, "lon": 4.86, "name": "Bravo Junction", "country": "FR"},
    "CCC": {"lat": 43.30, "lon": 5.38, "name": "Charlie Coach Bay", "country": "FR"},
}
RIDE = {"date": "2024-05-01", "train": "Test Express 1", "operator": "Rail A", "service": "high_speed", "vehicle": "Shinkansen N700",
        "from": "AAA", "to": "BBB", "status": "taken", "miles": 243}
BUS = {"date": "2025-02-03", "train": "Coach 9", "operator": "Bus Co", "service": "bus", "vehicle": "Coach bus",
       "from": "BBB", "to": "CCC", "status": "upcoming", "miles": 172}
# every ride field is the payload; P is also a station code (with the payload as its name)
DATA_RIDES = {
    "legs": DATA["legs"][1:], "trips": [], "airports": DATA["airports"],
    "stations": dict(STATIONS, **{P: {"lat": 44.0, "lon": 3.0, "name": P, "country": P}}),
    "rides": [RIDE, BUS,
              dict(RIDE, date=P, train="Dropped ride", miles=999),  # not a date: dropped
              dict(RIDE, date="2025-07-07", train=P, operator=P, vehicle=P, service=P, status=P, **{"from": P, "to": "AAA"}),
              dict(BUS, date="2025-08-08", train=P, operator=P, vehicle=P + " coach", service="bus", status=P, **{"from": "CCC", "to": P}),
              dict(RIDE, date="2026-01-01", train="Long " + P, miles=5000)],  # the longest train ride tile
    "paths": {},
}
RIDES_KEPT = 5
KEYS = ["__proto__", "constructor", "toString"]
LEG = DATA["legs"][1]
DATA_KEYS = {
    "legs": [dict(LEG, flight="OK1")]
    + [dict(LEG, flight="K%d" % i, airline=KEYS[i], aircraft=KEYS[(i + 1) % 3], livery=KEYS[(i + 2) % 3]) for i in range(3)]
    + [dict(LEG, flight="K3", airline="Fake Air", aircraft="Unknown", livery=KEYS[0])]
    + [dict(LEG, flight="MISS1", **{"to": "ZZZ"}), dict(LEG, flight="MISS2", **{"from": "constructor"}),
       dict(LEG, flight="MISS3", **{"to": "__proto__"}), dict(LEG, flight="BADDATE", date="2025-13-01"),
       dict(LEG, flight="BADDATE2", date="20250301")],
    "trips": [{"name": "Key trip", "legs": [0, 1, 2, 3, 4, 5, 6, 99, -1, "__proto__", "constructor"]},
              {"name": "Only dropped", "legs": [5, 6]}, {"name": "No legs"}],
    "airports": DATA["airports"],
    "stations": STATIONS,
    "rides": [RIDE, BUS]
    + [dict(RIDE, train="R%d" % i, operator=KEYS[i], vehicle=KEYS[(i + 1) % 3], service=KEYS[(i + 2) % 3]) for i in range(3)]
    + [dict(BUS, train="B%d" % i, operator=KEYS[i], vehicle=KEYS[(i + 2) % 3] + " coach", path=KEYS[i]) for i in range(3)]
    + [dict(RIDE, train="MISSR1", **{"to": "ZZZ"}), dict(RIDE, train="MISSR2", **{"from": "toString"}),
       dict(RIDE, train="MISSR3", **{"from": "__proto__"})],
    "paths": {},
}
LEGS_KEPT, KEY_RIDES_KEPT = 5, 8

SITE = pathlib.Path(tempfile.mkdtemp())
(SITE / "index.html").write_text(build.build_page())
(SITE / "data.json").write_text(json.dumps(DATA))
for name, d in (("rides", DATA_RIDES), ("keys", DATA_KEYS)):
    (SITE / name).mkdir()
    (SITE / name / "index.html").write_text(build.build_page())
    (SITE / name / "data.json").write_text(json.dumps(d))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
ROOT = "http://127.0.0.1:%d/" % srv.server_address[1]
BASE = ROOT + "index.html"

# record any <img src=x> ever inserted (the onerror fires async, so a quick remove would hide it from a final check)
WATCH = """
window.__imgx = 0;
new MutationObserver(function (ms) {
  ms.forEach(function (m) { m.addedNodes.forEach(function (n) {
    if (n.nodeType === 1 && ((n.matches && n.matches('img[src="x"]')) || (n.querySelector && n.querySelector('img[src="x"]')))) window.__imgx++;
  }); });
}).observe(document, { childList: true, subtree: true });
window.__protoBase = Object.getOwnPropertyNames(Object.prototype).sort().join();
"""

# Object.prototype must be unchanged: no new keys, and the names the page writes per group are not inherited
PROTO = """() => ({ added: Object.getOwnPropertyNames(Object.prototype).sort().join() !== window.__protoBase,
  inherited: ['n', 'op', 'bus', 'key', 'legs', 'mi', 'primary'].filter(function (k) { return ({})[k] !== undefined; }) })"""

fails = []



def pick_count(pg):
    """legs in the panel's picker: buttons (up to 4) or dropdown options"""
    return pg.locator("#p-legs button").count() or pg.locator("#p-legs option").count()


def pick(pg, j):
    if pg.locator("#p-legs select").count():
        pg.select_option("#p-legs select", index=j, timeout=10000)
    else:
        pg.locator("#p-legs button").nth(j).click(timeout=10000)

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
            for j in range(pick_count(pg)):
                pick(pg, j)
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

    def scenario(name, legs_n, rides_n):
        pg = b.new_page(viewport={"width": 1400, "height": 900})
        perr = []
        pg.on("pageerror", lambda e: perr.append(str(e)[:300]))
        # a failed start() is logged here (404s of the payload's <img src=x> are counted by check() instead)
        pg.on("console", lambda m: m.type == "error" and not m.text.startswith("Failed to load resource") and perr.append("console: " + m.text[:300]))
        pg.add_init_script(WATCH)
        pg.goto(ROOT + name + "/index.html", timeout=180000)
        try:
            pg.wait_for_function("document.querySelector('#totals b')", timeout=60000)
        except Exception:
            fails.append("%s: the globe never rendered (#totals empty); errors %s" % (name, perr))
            pg.close()
            return
        pg.wait_for_timeout(1500)
        check(pg, name + ": globe")
        tot = pg.inner_text("#totals small")
        print(name, "totals:", tot)
        if "%d flights" % legs_n not in tot or "%d rides" % rides_n not in tot:
            fails.append("%s: totals %r, expected %d flights and %d rides" % (name, tot, legs_n, rides_n))
        pg.click("#z-flat")
        pg.wait_for_timeout(500)
        for y in range(120, 860, 40):
            for x in range(20, 1400, 40):
                pg.mouse.move(x, y)
        pg.click("#z-flat")
        for pix in (False, True):
            if pix:
                pg.click("#z-pixel")
            for v in ["trips", "stats", "hangar", "railyard", "busdepot", "globe"]:
                pg.evaluate("v => { location.hash = v; }", v)
                pg.wait_for_timeout(900)
                r = pg.evaluate("""v => { var e = document.querySelector('#view-' + v);
                    return v === 'globe' ? !!document.querySelector('#totals b') && document.body.classList.contains('view-page') === false
                                         : !!e && !e.hidden && e.children.length > 0 && e.textContent.trim().length > 0; }""", v)
                if not r:
                    fails.append("%s: tab %s did not render (pixel=%s)" % (name, v, pix))
                check(pg, "%s: tab %s%s" % (name, v, " (pixel)" if pix else ""))
                if v == "trips":
                    for sel in ("#view-trips button.leg", "#view-trips button.ride"):
                        n = pg.locator(sel).count()
                        for i in range(n):
                            pg.evaluate("location.hash = 'trips'")
                            pg.wait_for_timeout(300)
                            pg.locator(sel).nth(i).click(timeout=10000)
                            pg.wait_for_timeout(500)
                            for j in range(pick_count(pg)):  # the panel re-renders on each pick
                                pick(pg, j)
                                pg.wait_for_timeout(150)
                        check(pg, "%s: panels %s x%d" % (name, sel, n))
        pg.wait_for_timeout(1000)
        check(pg, name + ": end")
        pr = pg.evaluate(PROTO)
        print(name, "Object.prototype:", pr)
        if pr["added"] or pr["inherited"]:
            fails.append("%s: Object.prototype polluted %s" % (name, pr))
        fatal = pg.evaluate("!document.querySelector('#fatal').hidden")
        if fatal:
            fails.append("%s: fatal shown: %s" % (name, pg.inner_text("#fatal")))
        print(name, "page errors:", len(perr), perr[:3])
        if perr:
            fails.append("%s: %d page errors, first: %s" % (name, len(perr), perr[:3]))
        pg.close()

    scenario("rides", len(DATA_RIDES["legs"]), RIDES_KEPT)
    scenario("keys", LEGS_KEPT, KEY_RIDES_KEPT)
    b.close()

print("page errors:", errs)
if fails:
    print("FAIL:", *fails, sep="\n  ")
    sys.exit(1)
print("test_xss: OK")
