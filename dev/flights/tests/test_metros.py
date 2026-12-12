"""Metros (city metro / urban rail systems) test for app.js. Run on the PC:  /root/pwenv/bin/python tests/test_metros.py [--shots DIR]
Data: the flight fixture (tests/fixture_data.json) plus SYNTHETIC rides, stations and one made-up metro system
(no real data). Pages served:
  index.html   with metros: 1 system, 2 lines (one with a path, one without), a vehicle shared by both lines
  nometro/     the same data without a "metros" key (the friends' site / old data)
  xss/         metro names, city and colour are an <img onerror> / CSS payload
If trains/trainsprite.js is not inlined yet, a stub window.TrainSprite is injected before app.js."""
import argparse, functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--shots")
args = ap.parse_args()

BASE_DATA = json.loads((HERE / "fixture_data.json").read_text())
BASE_DATA["stations"] = {
    "AAA": {"lat": 48.84, "lon": 2.37, "name": "Alpha Central", "country": "FR"},
    "BBB": {"lat": 45.76, "lon": 4.86, "name": "Bravo Junction", "country": "FR"},
    "CCC": {"lat": 43.30, "lon": 5.38, "name": "Charlie Coach Bay", "country": "FR"},
}
BASE_DATA["rides"] = [
    {"date": "2024-05-01", "train": "Test Express 1", "operator": "Rail A", "service": "high_speed", "vehicle": "Test HSR", "from": "AAA", "to": "BBB", "status": "taken", "miles": 243},
    {"date": "2025-04-09", "train": "Local 3", "operator": "Rail B", "service": "commuter", "vehicle": "Test EMU", "from": "BBB", "to": "CCC", "status": "taken", "miles": 172},
]
BASE_DATA["paths"] = {}
RIDE_VEH = sorted({r["vehicle"] for r in BASE_DATA["rides"]})
# made-up metro system: "Red Loop" has a path, "Blue Spur" has none; "Shared 300 series" runs on both
RED_PATH = [[41.90, 13.95], [41.92, 14.00], [41.95, 14.04], [41.97, 14.10], [41.96, 14.16]]
METROS = [{"id": "testville", "city": "Testville", "country": "IT", "lines": [
    {"id": "tv-red", "name": "Red Loop", "operator": "Testville Transit", "color": "#e0301e", "path": "metro:tv-red",
     "vehicles": ["Testville 100 series", "Shared 300 series"]},
    {"id": "tv-blue", "name": "Blue Spur", "operator": "Spur Railway", "color": "#1e5ae0",
     "vehicles": ["Shared 300 series", "Blue 9 series"]},
]}]
METRO_VEH = ["Testville 100 series", "Shared 300 series", "Blue 9 series"]
DATA = {**BASE_DATA, "metros": METROS, "paths": {"metro:tv-red": RED_PATH}}
NOMETRO = {**BASE_DATA, "paths": {"metro:tv-red": RED_PATH}}  # path present but no metros key: nothing drawn
P = '<img src=x onerror="window.__pwned=1">'
# five-line system (the panel's line picker turns into a dropdown past 4); only the first line has a path
MANY = {**BASE_DATA, "paths": {"metro:ml-0": RED_PATH}, "metros": [{"id": "manyville", "city": "Manyville", "country": "IT", "lines": [
    {"id": f"ml-{i}", "name": f"Line {i}", "operator": "Many Transit", "color": "#3a7d44", "vehicles": [f"Many {i}00 series"],
     **({"path": "metro:ml-0"} if i == 0 else {})} for i in range(5)]}]}
XSS = {**BASE_DATA, "paths": {"metro:x": RED_PATH}, "metros": [
    {"id": P, "city": P, "country": P, "lines": [
        {"id": P, "name": P, "operator": P, "color": "red;background:url(https://example.invalid/x)", "path": "metro:x", "vehicles": [P, "__proto__", 7]},
        "not a line", {"name": "No vehicles"}]},
    "not a system", {"city": "Empty"}, None]}

STUB = """<script>if(!window.TrainSprite){window.__stubTrain=1;var tc={};window.TrainSprite={
kind:function(v){return /coach|bus/i.test(v)?'bus':'train';},
colors:function(v){return {primary:/coach|bus/i.test(v)?'#2a9d3a':'#c8102e',secondary:'#f2f2f2'};},
url:function(v){if(!tc[v]){var c=document.createElement('canvas');c.width=48;c.height=12;var g=c.getContext('2d');
g.fillStyle=this.colors(v).primary;g.fillRect(0,2,48,8);g.fillStyle='#222';g.fillRect(4,10,4,2);g.fillRect(40,10,4,2);tc[v]=c.toDataURL();}return tc[v];},
list:function(){return Object.keys(tc);}};}</script>"""
html = build.build_page()
app = (HERE.parent / "app.js").read_text()
assert "<script>" + app in html
html = html.replace("<script>" + app, STUB + "<script>" + app, 1)

SITE = pathlib.Path(tempfile.mkdtemp())
for sub, data in (("", DATA), ("nometro", NOMETRO), ("xss", XSS), ("many", MANY)):
    (SITE / sub).mkdir(exist_ok=True)
    (SITE / sub / "index.html").write_text(html)
    (SITE / sub / "data.json").write_text(json.dumps(data))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=_srv.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/" % _srv.server_address[1]
fails = []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + str(info) if info else ""))
    if not ok:
        fails.append(name)


def new_page(b, sub="", mode=None, w=1280, h=800):
    ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1)
    if mode:
        ctx.add_init_script("localStorage.setItem('flights-mode', %s)" % json.dumps(mode))
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:300]))
    pg.on("console", lambda m: errs.append(m.text[:200]) if m.type == "error" else None)
    pg.goto(BASE + sub + ("/" if sub else "") + "index.html", timeout=120000)
    pg.wait_for_function("document.querySelector('#totals b')", timeout=60000)
    return pg, errs


def shot(pg, name):
    if args.shots:
        pathlib.Path(args.shots).mkdir(parents=True, exist_ok=True)
        pg.wait_for_timeout(500)
        pg.screenshot(path=str(pathlib.Path(args.shots) / name))


def go(pg, h, sel):
    pg.evaluate(f"location.hash='{h}'"); pg.wait_for_selector(sel)


def yard_state(pg):
    go(pg, "railyard", "#view-railyard .yard")
    return pg.evaluate("""({ roads: [...document.querySelectorAll('#view-railyard figure.road')].map(f => [f.dataset.vehicle, f.hasAttribute('data-metro'), f.querySelector('figcaption').innerText]),
        head: document.querySelector('#view-railyard .hgr-head p').innerText })""")


def stats_state(pg):
    go(pg, "stats", "#view-stats .ground-stats")
    return pg.evaluate("[...document.querySelectorAll('.ground-stats .tiles .tile b')].map(b => b.innerText)")


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    w = b.new_page(); w.goto(BASE + "nometro/index.html", timeout=180000); w.close()  # warm-up: first WebGL frame in WSL is slow

    # ---- (a) no metros key: nothing changes ----
    pg, errs = new_page(b, "nometro", mode="trains")
    check("nometro: WebGL available", pg.evaluate("window.__flightsDebug.programs") > 0)
    check("nometro: no metro lines drawn", pg.evaluate("window.__metroLinesDrawn") == 0)
    y0 = yard_state(pg)
    check("nometro: one road per ride vehicle", sorted(r[0] for r in y0["roads"]) == RIDE_VEH, y0["roads"])
    go(pg, "trips", "#view-trips .rides-sec")
    check("nometro: no Metros section in Trips", pg.locator("#view-trips .metros-sec").count() == 0)
    s0 = stats_state(pg)
    check("nometro: no Metros block in Stats", pg.locator("#view-stats .metro-stats").count() == 0)
    check("nometro: no errors", not errs, errs[:3])
    pg.close()

    # ---- (b) one system, two lines ----
    pg, errs = new_page(b, mode="trains")
    check("trains: 1 metro line drawn (the one with a path)", pg.evaluate("window.__metroLinesDrawn") == 1, pg.evaluate("window.__metroLinesDrawn"))
    check("trains: ride lines unchanged", pg.evaluate("__flightsDebug.rides") == 2, pg.evaluate("__flightsDebug.rides"))
    check("trains: totals miles unchanged by metros", pg.locator("#totals b").inner_text() == f"{sum(r['miles'] for r in BASE_DATA['rides'])} mi", pg.locator("#totals b").inner_text())
    pg.click("#f-mode button[data-v=flights]"); pg.wait_for_timeout(300)
    check("flights: no metro lines", pg.evaluate("window.__metroLinesDrawn") == 0)
    pg.click("#f-mode button[data-v=both]"); pg.wait_for_timeout(300)
    check("both: metro line drawn", pg.evaluate("window.__metroLinesDrawn") == 1)
    pg.click("#f-mode button[data-v=trains]"); pg.wait_for_timeout(300)

    # hover + click on the globe
    pg.evaluate("__flightsDebug.fly(41.94, 14.05, 1.004)"); pg.wait_for_timeout(1800)
    pg.evaluate("__flightsDebug.fly(41.94, 14.05, 1.004)"); pg.wait_for_timeout(1800)
    pts = pg.evaluate("__flightsDebug.routeScreen('metro:tv-red')")
    on = [q for q in pts if q[2] and 0 < q[0] < 1280 and 60 < q[1] < 800]
    xy = None
    for q in on[len(on) // 4::max(1, len(on) // 12)]:
        pg.mouse.move(q[0], q[1]); pg.wait_for_timeout(250)
        if pg.evaluate("document.querySelector('#tip').classList.contains('on')") and "Red Loop" in pg.locator("#tip").inner_text():
            xy = q
            break
    check("globe hover: metro tip", xy is not None, f"{len(on)} pts on screen")
    if xy:
        tip = pg.locator("#tip").inner_text()
        check("globe tip: operator and trains", "Testville Transit" in tip and "Testville 100 series" in tip and "Shared 300 series" in tip, tip)
        check("globe tip: no miles", " mi" not in tip, tip)
        shot(pg, "metro-globe-hover.png")
        pg.mouse.click(xy[0], xy[1]); pg.wait_for_timeout(300)
        if pg.is_visible("#chooser"):
            pg.locator("#chooser .ch-row[data-metro]").first.click()
        pg.wait_for_function("!document.querySelector('#panel').hidden", timeout=5000)
        body = pg.locator("#p-body").text_content()
        check("globe click: metro panel lists both lines", "Red Loop" in body and "Blue Spur" in body, body[:200])
        check("metro panel: title is the city", "Testville" in pg.locator("#p-title").inner_text())
        check("metro panel: sprite per line vehicle", pg.locator("#p-body .m-fleet img.sprite").count() == 4)
        check("metro panel: platform sprite", pg.locator("#slot .p-train img.sprite").count() == 1)
        check("metro panel: no miles", " mi" not in body)
        pg.wait_for_timeout(1400); shot(pg, "metro-panel.png")
        pg.click("#p-close")

    # flat map
    pg.click("#z-flat"); pg.wait_for_timeout(300)
    check("flat trains: metro drawn", pg.evaluate("__flightsDebug.flatMetros") == 1 and pg.evaluate("__flightsDebug.flatRoutes") == 3, pg.evaluate("[__flightsDebug.flatMetros, __flightsDebug.flatRoutes]"))
    fp = pg.evaluate("__flightsDebug.flatScreen('metro:tv-red')")
    shot(pg, "metro-flat.png")
    pg.click("#f-mode button[data-v=flights]"); pg.wait_for_timeout(200)
    check("flat flights: no metro", pg.evaluate("__flightsDebug.flatMetros") == 0)
    pg.click("#f-mode button[data-v=trains]"); pg.wait_for_timeout(200)
    pg.click("#z-flat")

    # ---- Rail yard ----
    y1 = yard_state(pg)
    vs = [r[0] for r in y1["roads"]]
    check("yard: one road per distinct vehicle incl. metro", sorted(vs) == sorted(RIDE_VEH + METRO_VEH) and len(vs) == len(set(vs)), vs)
    check("yard: metro roads after ride roads", [r[1] for r in y1["roads"]] == [False] * len(RIDE_VEH) + [True] * len(METRO_VEH))
    sh = [r for r in y1["roads"] if r[0] == "Shared 300 series"][0]
    check("yard: shared vehicle captioned with both lines", "Red Loop" in sh[2] and "Blue Spur" in sh[2], sh[2])
    check("yard: metro captions have no miles / ×n", all(" mi" not in r[2] and "×" not in r[2] for r in y1["roads"] if r[1]))
    check("yard: ride roads unchanged", [r for r in y1["roads"] if not r[1]] == y0["roads"])
    check("yard: header ride totals unchanged", y1["head"].startswith(y0["head"].split(" · every")[0]), [y0["head"], y1["head"]])
    pg.wait_for_function("[...document.querySelectorAll('#view-railyard img.sprite')].every(i => i.complete && i.naturalWidth > 0)")
    pg.evaluate("document.querySelector('#view-railyard figure.road[data-metro]').scrollIntoView()"); shot(pg, "metro-railyard.png")

    # ---- Trips ----
    go(pg, "trips", "#view-trips .metros-sec")
    check("trips: Metros after Trains & buses", pg.evaluate("!!(document.querySelector('#view-trips .rides-sec').compareDocumentPosition(document.querySelector('#view-trips .metros-sec')) & 4)"))
    check("trips: one card per city", pg.locator("#view-trips .metros-sec .metro-city").count() == 1)
    ct = pg.locator("#view-trips .metro-city").inner_text()
    check("trips: city card lists both lines", "Testville" in ct and "Red Loop" in ct and "Blue Spur" in ct, ct)
    check("trips: no miles in metro card", " mi" not in ct)
    pg.evaluate("document.querySelector('#view-trips .metros-sec').scrollIntoView()"); shot(pg, "metro-trips.png")
    pg.locator("#view-trips .metro-line", has_text="Blue Spur").click()
    pg.wait_for_function("!document.querySelector('#panel').hidden", timeout=5000)
    check("trips: line row opens the system panel", "Red Loop" in pg.locator("#p-body").text_content() and pg.evaluate("location.hash") in ("#globe", ""))
    pg.click("#p-close")

    # ---- Stats ----
    s1 = stats_state(pg)
    check("stats: Trains & buses tiles identical with metros", s1 == s0, [s0, s1])
    pg.wait_for_selector("#view-stats .metro-stats")
    tl = lambda c: pg.locator(f".metro-stats .{c} b").inner_text()
    check("stats: metro tiles", [tl("t-msys"), tl("t-mlines"), tl("t-mtypes")] == ["1", "2", "3"], [tl("t-msys"), tl("t-mlines"), tl("t-mtypes")])
    mt = pg.locator(".metro-stats").inner_text()
    check("stats: city lists both lines", "Testville" in mt and "Red Loop" in mt and "Blue Spur" in mt)
    check("stats: metros after trains", pg.evaluate("!!(document.querySelector('.ground-stats').compareDocumentPosition(document.querySelector('.metro-stats')) & 4)"))
    check("stats: no distances in metros", " mi" not in mt and " km" not in mt, mt[:200])
    pg.wait_for_function("[...document.querySelectorAll('.metro-stats img.sprite')].every(i => i.complete && i.naturalWidth > 0)")
    pg.evaluate("document.querySelector('.metro-stats').scrollIntoView()"); shot(pg, "metro-stats.png")

    # filters do not apply to metros
    pg.click("#f-status button[data-v=upcoming]"); pg.wait_for_timeout(200)
    go(pg, "trips", "#view-trips .wrap")
    check("status filter: metros still listed", pg.locator("#view-trips .metro-city").count() == 1)
    pg.click("#f-status button[data-v=all]")
    check("no page errors", not errs, errs[:3])
    pg.close()

    # ---- phone ----
    pg, errs = new_page(b, mode="trains", w=390, h=844)
    for h, sel in (("trips", ".metros-sec"), ("stats", ".metro-stats"), ("railyard", "figure.road[data-metro]")):
        go(pg, h, "#view-" + h + " " + sel)
        check(f"phone {h}: no horizontal scroll", pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector(".metros-sec")
    pg.evaluate("document.querySelector('.metros-sec').scrollIntoView()"); shot(pg, "metro-trips-phone.png")
    check("phone: no page errors", not errs, errs[:3])
    pg.close()

    # ---- five lines: the picker is a dropdown of lines, not trips; unmapped lines get their own key ----
    pg, errs = new_page(b, "many", mode="trains")
    go(pg, "trips", ".metro-line")
    pg.locator(".metro-line", has_text="Line 3").click(); pg.wait_for_function("!document.querySelector('#panel').hidden", timeout=5000)
    lab, n = pg.get_attribute("#p-legs select", "aria-label") or "", pg.locator("#p-legs .p-legs-n").inner_text()
    check("5 lines: picker says lines, not trips", n == "5 lines" and "line" in lab and "trip" not in lab.lower() and "trip" not in n, [lab, n])
    check("5 lines: dropdown has every line, current selected", pg.evaluate("[...document.querySelectorAll('#p-legs option')].map(o => o.textContent)") == [f"Line {i}" for i in range(5)]
          and pg.evaluate("document.querySelector('#p-legs select').selectedOptions[0].textContent") == "Line 3")
    check("unmapped line: own key", pg.evaluate("__flightsDebug.selKey") == "metro:ml-3", pg.evaluate("__flightsDebug.selKey"))
    pg.select_option("#p-legs select", label="Line 1"); pg.wait_for_timeout(200)
    check("5 lines: picking another line puts it on the platform", pg.locator("#slot .stn-sign").inner_text() == "Line 1")
    check("5 lines: no page errors", not errs, errs[:3])
    pg.close()

    # ---- xss / malformed ----
    pg, errs = new_page(b, "xss", mode="trains")
    for h in ("trips", "stats", "railyard"):
        pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(400)
    pg.evaluate("location.hash='globe'"); pg.wait_for_timeout(300)
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector(".metro-line")
    pg.locator(".metro-line").first.click(); pg.wait_for_function("!document.querySelector('#panel').hidden", timeout=5000)
    pg.click("#z-flat"); pg.wait_for_timeout(300)
    fp = pg.evaluate("__flightsDebug.flatScreen('metro:' + " + json.dumps(P) + ")")
    check("xss: payload never ran", not pg.evaluate("window.__pwned"))
    check("xss: no injected img", pg.evaluate("![...document.querySelectorAll('img')].some(i => i.getAttribute('src') === 'x')"))
    check("xss: bad colour not used", pg.evaluate("!document.documentElement.innerHTML.includes('example.invalid')"))
    check("xss: no page errors", not errs, errs[:3])
    check("xss: no prototype pollution", pg.evaluate("Object.keys(Object.prototype).length") == 0)
    pg.close()
    b.close()

print("\n%d failed" % len(fails) if fails else "\nall passed")
sys.exit(1 if fails else 0)
