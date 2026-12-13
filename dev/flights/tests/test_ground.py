"""Trains & buses ("ground rides") test for app.js. Run on the PC:  /root/pwenv/bin/python tests/test_ground.py [--real DATA.json] [--shots DIR]
Default: the flight fixture (tests/fixture_data.json) plus SYNTHETIC rides and stations defined below (no real trip data).
--real: use a real data.json instead; every expected count is derived from that file at runtime.
--shots: save screenshots (deviceScaleFactor 1) to DIR.
If trains/trainsprite.js is not inlined yet, a stub window.TrainSprite is injected before app.js."""
import argparse, functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("--real")
ap.add_argument("--shots")
args = ap.parse_args()

if args.real:
    DATA = json.loads(pathlib.Path(args.real).read_text())
else:
    DATA = json.loads((HERE / "fixture_data.json").read_text())
    # synthetic stations and rides (made-up codes and names)
    DATA["stations"] = {
        "AAA": {"lat": 48.84, "lon": 2.37, "name": "Alpha Central", "country": "FR"},
        "BBB": {"lat": 45.76, "lon": 4.86, "name": "Bravo Junction", "country": "FR"},
        "CCC": {"lat": 43.30, "lon": 5.38, "name": "Charlie Coach Bay", "country": "FR"},
        "DDD": {"lat": 40.41, "lon": -3.69, "name": "Delta Terminus", "country": "ES"},
        "EEE": {"lat": 39.86, "lon": -4.03, "name": "Echo Halt", "country": "ES"},
    }
    DATA["rides"] = [
        {"date": "2024-05-01", "train": "Test Express 1", "operator": "Rail A", "service": "high_speed", "vehicle": "Test HSR", "from": "AAA", "to": "BBB", "status": "taken", "miles": 243},
        {"date": "2025-02-03", "train": "Test Express 2", "operator": "Rail A", "service": "high_speed", "vehicle": "Test HSR", "from": "BBB", "to": "AAA", "status": "taken", "miles": 243},
        {"date": "2025-04-09", "train": "Local 3", "operator": "Rail B", "service": "commuter", "vehicle": "Test EMU", "from": "DDD", "to": "EEE", "status": "taken", "miles": 42},
        {"date": "2026-01-20", "train": "Coach 9", "operator": "Bus Co", "service": "bus", "vehicle": "Test Coach", "from": "BBB", "to": "CCC", "status": "upcoming", "miles": 172},
    ]
    # synthetic estimated legs and a special-livery leg (est: reconstructed; livery: paint only)
    DATA["airports"]["CTS"] = {"lat": 42.7752, "lon": 141.6923, "city": "Sapporo", "country": "JP"}
    DATA["legs"] += [
        {"date": "2009-08-01", "flight": "GK5xx", "airline": "Jetstar Japan", "from": "HND", "to": "CTS", "aircraft": "Airbus A320", "status": "flown", "miles": 510, "est": True},
        {"date": "2010-07-20", "flight": "NH55", "airline": "ANA", "from": "HND", "to": "CTS", "aircraft": "Boeing 747-400", "status": "flown", "miles": 510, "est": True, "livery": "ANA Pokémon Jet"},
        {"date": "2010-07-25", "flight": "NH60", "airline": "ANA", "from": "CTS", "to": "HND", "aircraft": "Boeing 747-400", "status": "flown", "miles": 510},
    ]
    # a real-path (multi-point, detouring west of the straight line) for the Rail A rides; Local 3 and the bus have none
    DATA["paths"] = {"AAA-BBB|Rail A": [[48.84, 2.37], [47.9, 2.2], [47.0, 3.0], [46.3, 4.2], [45.76, 4.86]]}
    _pm = round(sum(build._hav_mi(p, q) for p, q in zip(DATA["paths"]["AAA-BBB|Rail A"], DATA["paths"]["AAA-BBB|Rail A"][1:])))
    for r in DATA["rides"][:2]:
        r["path"], r["track_miles"] = "AAA-BBB|Rail A", _pm
RIDES, STATIONS = DATA.get("rides", []), DATA.get("stations", {})
RMI = lambda r: r.get("track_miles") or r["miles"]
PATHED = [r for r in RIDES if r.get("path")]
UNPATHED = [r for r in RIDES if not r.get("path")]
EST = [l for l in DATA["legs"] if l.get("est")]
LIV = [l for l in DATA["legs"] if l.get("livery")]
# build.py: a livery leg's sprite is baked under type|livery
_pairs = build.sprite_pairs(DATA)
assert all(l["aircraft"] + "|" + l["livery"] in _pairs for l in LIV), "sprite_pairs misses a livery key"
assert RIDES, "no rides in the data"
YEARS = sorted({r["date"][:4] for r in RIDES}, reverse=True)
# expected numbers, derived from the data
N_RIDES, N_VEH, N_OPS = len(RIDES), len({r["vehicle"] for r in RIDES}), len({r["operator"] for r in RIDES})
N_ST = len({c for r in RIDES for c in (r["from"], r["to"])})
N_ROUTES = len({(tuple(sorted((r["from"], r["to"]))), r["operator"], r["service"] == "bus") for r in RIDES})

STUB = """<script>if(!window.TrainSprite){window.__stubTrain=1;var tc={};window.TrainSprite={
kind:function(v){return /coach|bus/i.test(v)?'bus':'train';},
colors:function(v){return {primary:/coach|bus/i.test(v)?'#2a9d3a':'#c8102e',secondary:'#f2f2f2'};},
url:function(v){if(!tc[v]){var c=document.createElement('canvas');c.width=48;c.height=12;var g=c.getContext('2d');
g.fillStyle=this.colors(v).primary;g.fillRect(0,2,48,8);g.fillStyle='#222';g.fillRect(4,10,4,2);g.fillRect(40,10,4,2);tc[v]=c.toDataURL();}return tc[v];},
list:function(){return Object.keys(tc);}};}</script>"""
html = build.build_page()
app = (HERE.parent / "app.js").read_text()
assert "<script>" + app in html
REAL_TS = "TrainSprite" in html.replace(app, "")
USING = "real trainsprite.js" if REAL_TS else "STUB TrainSprite"
html_stub = html.replace("<script>" + app, STUB + "<script>" + app, 1)

SITE = pathlib.Path(tempfile.mkdtemp(dir="/root/pm-lead" if pathlib.Path("/root/pm-lead").is_dir() else None))
(SITE / "index.html").write_text(html_stub)
(SITE / "nosprite.html").write_text(html)  # no stub: TrainSprite undefined unless the real file is inlined
(SITE / "data.json").write_text(json.dumps(DATA))
# a copy with train rides only (Bus depot entry must be hidden)
(SITE / "trainonly").mkdir()
(SITE / "trainonly" / "index.html").write_text(html_stub)
(SITE / "trainonly" / "data.json").write_text(json.dumps({**DATA, "rides": [r for r in RIDES if r["service"] != "bus"]}))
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


def new_page(b, query="", w=1280, h=800, page="index.html", mode=None, dark=False):
    ctx = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=1, color_scheme="dark" if dark else "light")
    if mode:
        ctx.add_init_script("localStorage.setItem('flights-mode', %s)" % json.dumps(mode))
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:300]))
    pg.on("console", lambda m: errs.append(m.text[:200]) if m.type == "error" else None)
    pg.goto(BASE + page + query, timeout=90000)
    pg.wait_for_function("document.querySelector('#totals b')", timeout=60000)
    return pg, errs


def shot(pg, name):
    if args.shots:
        (pathlib.Path(args.shots) / name).parent.mkdir(parents=True, exist_ok=True)
        pg.wait_for_timeout(400)
        pg.screenshot(path=str(pathlib.Path(args.shots) / name))


def no_hscroll(pg, sel):
    return pg.evaluate("s => document.documentElement.scrollWidth <= innerWidth && (!document.querySelector(s) || document.querySelector(s).scrollWidth <= innerWidth)", sel)


def sprites_loaded(pg, sel):
    pg.wait_for_function("s => [...document.querySelectorAll(s)].length > 0 && [...document.querySelectorAll(s)].every(i => i.complete && i.naturalWidth > 0)", arg=sel, timeout=20000)


def settle(pg):
    pg.wait_for_timeout(1400)  # camera fly-to (1.1 s) and the arc rescale after it


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    w = b.new_page(); w.set_default_timeout(240000)
    w.evaluate("!!document.createElement('canvas').getContext('webgl2')"); w.close()

    # ---- globe: mode toggle ----
    pg, errs = new_page(b, mode="both")
    check("WebGL available", pg.evaluate("window.__flightsDebug.programs") > 0)
    check("mode control visible", pg.locator("#f-mode").is_visible())
    check("default mode both: ride lines + arcs", pg.evaluate("[__flightsDebug.mode, __flightsDebug.rides, __flightsDebug.arcs > 0]") == ["both", N_ROUTES, True],
          pg.evaluate("[__flightsDebug.mode, __flightsDebug.rides, __flightsDebug.arcs]"))
    check("body data-mode=both", pg.evaluate("document.body.dataset.mode") == "both")
    check("station labels shown", pg.evaluate("[...document.querySelectorAll('.lbl.st')].filter(e => e.style.display !== 'none').length") > 0)
    check("totals mention rides", "ride" in pg.locator("#totals").inner_text())
    settle(pg); shot(pg, "globe-both.png")
    pg.click("#f-mode button[data-v=trains]"); settle(pg)
    check("trains: rides shown, no arcs", pg.evaluate("[__flightsDebug.rides, __flightsDebug.arcs]") == [N_ROUTES, 0])
    check("trains: no airport labels", pg.evaluate("[...document.querySelectorAll('.lbl.ap:not(.st)')].every(e => e.style.display === 'none')"))
    check("trains: persisted", pg.evaluate("localStorage.getItem('flights-mode')") == "trains")
    check("trains: pressed state", pg.locator("#f-mode button[data-v=trains]").get_attribute("aria-pressed") == "true")
    check("trains: totals have no flights", "flight" not in pg.locator("#totals").inner_text())
    shot(pg, "globe-trains.png")
    pg.click("#f-mode button[data-v=flights]"); pg.wait_for_timeout(300)
    check("flights: no rides, arcs", pg.evaluate("[__flightsDebug.rides, __flightsDebug.arcs > 0]") == [0, True])
    check("flights: no station labels", pg.evaluate("[...document.querySelectorAll('.lbl.st')].every(e => e.style.display === 'none')"))
    pg.click("#f-mode button[data-v=both]")
    check("both again", pg.evaluate("[__flightsDebug.rides, __flightsDebug.arcs > 0]") == [N_ROUTES, True])

    # ---- Trips ----
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .rides-sec")
    check("trips: rides section, one row per ride", pg.locator("#view-trips .rides-sec .ride").count() == N_RIDES)
    check("trips: years newest first", pg.locator("#view-trips .rides-sec .trip h3").all_inner_texts() == YEARS)
    check("trips: flights still listed", pg.locator("#view-trips .leg").count() == len(DATA["legs"]))
    sprites_loaded(pg, "#view-trips .ride img.sprite")
    check("trips: mini sprite per ride", pg.locator("#view-trips .ride img.sprite").count() == N_RIDES)
    shot(pg, "trips.png")
    first = pg.evaluate("""() => { const d = [...document.querySelectorAll('#view-trips .ride')][0]; return d.getAttribute('aria-label'); }""")
    pg.click("#view-trips .ride >> nth=0")
    pg.wait_for_function("!document.querySelector('#panel').hidden")
    # the first row is the newest ride
    newest = sorted(RIDES, key=lambda r: r["date"], reverse=True)[0]
    body = pg.locator("#p-body").inner_text()
    check("ride panel: station names", STATIONS[newest["from"]]["name"] in body and STATIONS[newest["to"]]["name"] in body, first)
    check("ride panel: title is the train", pg.locator("#p-title").inner_text() == newest["train"])
    check("ride panel: operator, vehicle, service", newest["operator"] in pg.locator("#p-sub").inner_text() and newest["vehicle"] in body
          and any(s in body for s in ("High-speed rail", "Intercity rail", "Commuter rail", "Airport express", "Coach bus")))
    sprites_loaded(pg, ".p-train img.sprite")
    check("ride panel: sprite, no 3D model", pg.locator(".p-train img.sprite").count() == 1 and not pg.evaluate("__flightsDebug.model"))
    check("ride panel: sprite fits", pg.evaluate("(() => { const i = document.querySelector('.p-train img.sprite'), p = i.parentElement; return i.getBoundingClientRect().width <= p.clientWidth; })()"))
    check("ride panel: no flyer", not pg.evaluate("__flightsDebug.flyer"))
    settle(pg); shot(pg, "ride-panel.png")
    pg.click("#p-close")
    check("panel closes", pg.evaluate("document.querySelector('#panel').hidden"))

    # ---- click a ride line on the globe ----
    settle(pg)
    # ride lines whose middle is on screen and not under the HUD, bar or controls; a flight arc passing over a ride
    # line is picked first (nearest hit), so try them until the tip shows a ride
    cands = pg.evaluate("""(() => { const out = []; for (let i = 0; i < 500; i++) { const q = __flightsDebug.rideAt(i);
      if (q && q[0] > 0 && q[1] > 0 && q[0] < innerWidth && q[1] < innerHeight && document.elementFromPoint(q[0], q[1]) === document.querySelector('#gl')) out.push(q); } return out; })()""")
    xy = None
    for q in cands:
        pg.mouse.move(q[0], q[1]); pg.wait_for_timeout(250)
        if pg.evaluate("document.querySelector('#tip').classList.contains('on')") and "ride" in pg.locator("#tip").inner_text():
            xy = q
            break
    check("globe hover: ride tip", xy is not None, f"{len(cands)} on screen")
    if xy:
        pg.mouse.click(xy[0], xy[1]); pg.wait_for_timeout(300)
        if pg.is_visible("#chooser"):  # a flight arc passes there too: pick the ride from the overlap chooser
            pg.locator("#chooser .ch-row[data-mode=train], #chooser .ch-row[data-mode=bus]").first.click()
        pg.wait_for_function("!document.querySelector('#panel').hidden", timeout=5000)
        check("globe click: ride panel", pg.locator(".p-train").count() == 1 and any(s["name"] in pg.locator("#p-body").inner_text() for s in STATIONS.values()))
        pg.click("#p-close")

    # ---- Stats ----
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .ground-stats")
    t = lambda c: pg.locator(f".ground-stats .{c} b").inner_text().replace(",", "")
    rail = sum(RMI(r) for r in RIDES if r["service"] != "bus"); bus = sum(RMI(r) for r in RIDES if r["service"] == "bus")
    check("stats: tiles match data", [t("t-rides"), t("t-stations"), t("t-ops")] == [str(N_RIDES), str(N_ST), str(N_OPS)],
          [t("t-rides"), t("t-stations"), t("t-ops")])
    check("stats: rail and bus miles", t("t-rail") == f"{rail} mi" and t("t-bus") == f"{bus} mi", [t("t-rail"), t("t-bus")])
    check("stats: longest ride", t("t-long").replace(",", "") == f"{max(RMI(r) for r in RIDES)} mi")
    check("stats: rail tile says track miles when paths exist", ("along the track" in pg.inner_text(".ground-stats .t-rail span")) == bool(PATHED))
    check("stats: platform, one per vehicle", pg.locator(".platform figure").count() == N_VEH)
    check("stats: platform edge + station sign", pg.locator(".platform figure .edge").count() == N_VEH and "×" in pg.locator(".platform .stn").first.inner_text())
    check("stats: by train type rows", pg.locator(".srow.tr").count() == N_VEH)
    check("stats: by operator rows", pg.locator(".srow.opr").count() == N_OPS)
    check("stats: flight stats kept", pg.locator("#view-stats .lineup").count() == 1 and pg.locator(".srow.al").count() == len({l["airline"] for l in DATA["legs"]}))
    check("stats: trains after flights", pg.evaluate("!!(document.querySelector('#view-stats .charts').compareDocumentPosition(document.querySelector('.ground-stats')) & 4)"))
    pg.evaluate("location.hash='hangar'"); pg.wait_for_selector("#view-hangar .bay")
    check("hangar: planes only", pg.locator("#view-hangar .tsprite").count() == 0)
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .ground-stats")
    sprites_loaded(pg, ".platform img.sprite")
    pg.evaluate("document.querySelector('.ground-stats').scrollIntoView()"); shot(pg, "stats-trains.png")

    # ---- filters: year applies to rides, airline does not ----
    y = YEARS[0]
    pg.select_option("#f-year", y)
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .wrap")
    check("year filter applies to rides", pg.locator("#view-trips .ride").count() == sum(r["date"][:4] == y for r in RIDES))
    pg.select_option("#f-year", "all")
    al = DATA["legs"][0]["airline"]
    pg.select_option("#f-airline", al)
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .rides-sec")
    check("airline filter leaves rides", pg.locator("#view-trips .ride").count() == N_RIDES)
    pg.select_option("#f-airline", "all")
    pg.click("#f-status button[data-v=upcoming]")
    check("status upcoming applies to rides", pg.locator("#view-trips .ride").count() == sum(r["status"] == "upcoming" for r in RIDES))
    check("upcoming ride rows styled", pg.locator("#view-trips .ride.up").count() == pg.locator("#view-trips .ride").count())
    pg.click("#f-status button[data-v=all]")

    # ---- flat map ----
    pg.evaluate("location.hash='globe'"); pg.wait_for_timeout(200)
    pg.click("#z-flat")
    check("flat: ride routes drawn", pg.evaluate("__flightsDebug.flatRoutes") >= N_ROUTES + 1)
    pg.click("#f-mode button[data-v=trains]")
    check("flat trains: only rides", pg.evaluate("__flightsDebug.flatRoutes") == N_ROUTES)
    shot(pg, "flat-trains.png")
    pg.click("#f-mode button[data-v=both]"); pg.click("#z-flat")
    check("no page errors", not errs, errs[:3])
    pg.close()

    # ---- persisted mode on reload ----
    pg, errs = new_page(b, mode="trains")
    check("reload: trains mode kept", pg.evaluate("[__flightsDebug.mode, __flightsDebug.arcs]") == ["trains", 0])
    pg.close()

    # ---- 8-bit mode ----
    pg, errs = new_page(b, "?pixel=1", mode="both")
    check("pixel: ride lines", pg.evaluate("__flightsDebug.rides") == N_ROUTES)
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
    pg.click("#view-trips .ride >> nth=0"); pg.wait_for_function("!document.querySelector('#panel').hidden")
    sprites_loaded(pg, ".p-train img.sprite")
    check("pixel: ride panel sprite", pg.locator(".p-train img.sprite").count() == 1 and pg.evaluate("getComputedStyle(document.querySelector('.p-train img.sprite')).imageRendering") in ("pixelated", "crisp-edges"))
    pg.click("#z-pixel"); pg.wait_for_timeout(300)
    check("pixel off with ride panel open: still a sprite, no model", pg.locator(".p-train img.sprite").count() == 1 and not pg.evaluate("__flightsDebug.model"))
    pg.click("#z-pixel")
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector(".ground-stats")
    settle(pg); pg.evaluate("document.querySelector('.ground-stats').scrollIntoView()"); shot(pg, "stats-pixel.png")
    pg.evaluate("location.hash='globe'"); settle(pg); shot(pg, "globe-pixel.png")
    pg.click("#z-flat"); pg.wait_for_timeout(300); shot(pg, "flat-pixel.png")
    check("pixel: no page errors", not errs, errs[:3])
    pg.close()

    # ---- phone ----
    pg, errs = new_page(b, "", 390, 844, mode="both")
    settle(pg); shot(pg, "phone-globe.png")
    for h in ("trips", "stats"):
        pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(700)
        check(f"phone {h}: no horizontal scroll", no_hscroll(pg, f"#view-{h}"))
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .rides-sec")
    pg.evaluate("document.querySelector('.rides-sec').scrollIntoView()"); shot(pg, "phone-trips.png")
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector(".ground-stats")
    pg.evaluate("document.querySelector('.ground-stats').scrollIntoView()"); shot(pg, "phone-stats.png")
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
    pg.click("#view-trips .ride >> nth=0"); pg.wait_for_function("!document.querySelector('#panel').hidden")
    settle(pg)
    check("phone: ride panel, no horizontal scroll", no_hscroll(pg, "#panel"))
    shot(pg, "phone-ride-panel.png")
    pg.click("#filter-btn"); pg.wait_for_timeout(200)
    check("phone: mode control in filters", pg.locator("#f-mode").is_visible() and no_hscroll(pg, ".bar"))
    shot(pg, "phone-filters.png")
    check("phone: no page errors", not errs, errs[:3])
    pg.close()

    # ---- real paths: tubes follow the path, panel shows track distance, fallback without a path ----
    pg, errs = new_page(b, mode="both")
    def _mid_gc(a, b_):
        import math
        A, B = STATIONS[a], STATIONS[b_]
        v = lambda s: (math.cos(math.radians(s["lat"])) * math.cos(math.radians(s["lon"])), math.cos(math.radians(s["lat"])) * math.sin(math.radians(s["lon"])), math.sin(math.radians(s["lat"])))
        x, y, z = [p + q for p, q in zip(v(A), v(B))]
        return math.degrees(math.atan2(z, math.hypot(x, y))), math.degrees(math.atan2(y, x))
    if PATHED:
        pth = DATA["paths"][PATHED[0]["path"]]
        check("path: tube passes through the path's points", all(pg.evaluate("q => __flightsDebug.rideNear(q[0], q[1])", q) < 3 for q in pth[1:-1][:40]))
        if not args.real:
            m = _mid_gc("AAA", "BBB")
            check("path: tube leaves the straight line", pg.evaluate("q => __flightsDebug.rideNear(q[0], q[1])", list(m)) > 20)
        check("credit: OpenStreetMap shown in Both mode", pg.locator("#osm-credit").is_visible() and "OpenStreetMap" in pg.inner_text("#osm-credit"))
        pg.click("#f-mode button[data-v=flights]")
        check("credit: hidden in Flights mode", pg.locator("#osm-credit").is_hidden())
        pg.click("#f-mode button[data-v=both]")
    if UNPATHED:
        u = UNPATHED[0]; m = _mid_gc(u["from"], u["to"])
        check("fallback: ride without a path follows the great circle", pg.evaluate("q => __flightsDebug.rideNear(q[0], q[1])", list(m)) < 3)
    def open_ride(r):
        pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
        pg.locator("#view-trips .ride", has_text=r["train"]).first.click()
        pg.wait_for_function("!document.querySelector('#panel').hidden")
        return pg.inner_text("#p-body")
    if PATHED:
        r = PATHED[0]; body = open_ride(r)
        want = f"{r['track_miles']:,} mi by {'road' if r['service'] == 'bus' else 'rail'}"
        check("panel: track distance", want in body and "Straight line" in body, want)
        pg.click("#p-close")
    if UNPATHED:
        r = UNPATHED[0]; body = open_ride(r)
        check("panel: no path, straight distance only", " by rail" not in body and " by road" not in body and f"{r['miles']:,} mi" in body)
        pg.click("#p-close")
    pg.evaluate("location.hash='globe'"); pg.click("#z-flat")
    check("flat: rides with paths drawn", pg.evaluate("__flightsDebug.flatRoutes") >= N_ROUTES)
    pg.click("#z-flat")
    check("paths: no page errors", not errs, errs[:3])
    pg.close()

    # ---- path screenshots: the longest ride with a path in each country, zoomed in by opening it ----
    if args.shots and PATHED:
        picks = {}
        for r in PATHED:
            c = STATIONS[r["from"]]["country"]
            if c not in picks or RMI(r) > RMI(picks[c]):
                picks[c] = r
        for q, tag in (("", "normal"), ("?pixel=1", "pixel")):
            pg, errs = new_page(b, q, mode="trains")
            for c, r in sorted(picks.items()):
                pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
                pg.locator("#view-trips .ride", has_text=r["train"]).first.click()
                pg.wait_for_function("!document.querySelector('#panel').hidden")
                settle(pg); pg.click("#p-close"); settle(pg)
                shot(pg, f"paths/{c}-{tag}.png")
            check(f"paths {tag}: no page errors", not errs, errs[:3])
            pg.close()

    # ---- Hangar / Rail yard / Bus depot dropdown ----
    from collections import Counter
    per_vehicle = Counter(r["vehicle"] for r in RIDES)
    KIND_JS = """rides => { const k = {}; for (const r of rides) { let v = null; try { v = window.TrainSprite && TrainSprite.kind(r.vehicle); } catch (e) {}
      k[r.vehicle] = (v === 'bus' || v === 'train') ? v : (r.service === 'bus' ? 'bus' : 'train'); } return k; }"""

    def depot_checks(pg, tag, dirname, slot, kind):
        kinds = pg.evaluate(KIND_JS, RIDES)
        want = {v: n for v, n in per_vehicle.items() if kinds[v] == kind}
        got = pg.evaluate(f"[...document.querySelectorAll('#view-{dirname} figure.{slot}')].map(f => [f.dataset.vehicle, +f.dataset.n])")
        check(f"{tag}: one {slot} per {kind} vehicle, counts match", dict(got) == want and len(got) == len(want), (len(got), len(want)))
        check(f"{tag}: ×N labels", all(f"×{n}" in t for (v, n), t in zip(got, pg.locator(f"#view-{dirname} figure.{slot} .cnt").all_inner_texts())))
        if not want:
            return
        sprites_loaded(pg, f"#view-{dirname} img.sprite")
        sc = pg.evaluate(f"[...document.querySelectorAll('#view-{dirname} img.sprite')].map(i => parseFloat(i.style.getPropertyValue('--sprite-scale')))")
        check(f"{tag}: sprites at whole-number scale", sc and all(x >= 1 and x == int(x) for x in sc), sc)
        check(f"{tag}: sprites fit their slot", pg.evaluate(f"""[...document.querySelectorAll('#view-{dirname} figure.{slot}')].every(f => {{ const i = f.querySelector('img'), p = i.parentElement.getBoundingClientRect(), r = i.getBoundingClientRect();
            return r.left >= p.left - 1 && r.right <= p.right + 1; }})"""))

    def go_dd(pg, label):
        pg.click("#dd-btn")
        pg.wait_for_selector("#dd-menu:not([hidden])")
        pg.click(f"#dd-menu a:has-text('{label}')")
        pg.wait_for_timeout(300)

    pg, errs = new_page(b, mode="both")
    check("dropdown: closed at start", pg.evaluate("document.querySelector('#dd-menu').hidden") and pg.get_attribute("#dd-btn", "aria-expanded") == "false")
    pg.click("#dd-btn")
    check("dropdown: opens, 3 entries", pg.get_attribute("#dd-btn", "aria-expanded") == "true" and pg.locator("#dd-menu a:visible").count() == 3)
    shot(pg, "yard/dropdown-open.png")
    pg.click("#dd-menu a[data-view=railyard]"); pg.wait_for_selector("#view-railyard .yard")
    check("dropdown: routes to #railyard", pg.evaluate("location.hash") == "#railyard" and pg.is_visible("#view-railyard") and pg.is_hidden("#view-hangar"))
    check("dropdown: closes after choosing", pg.evaluate("document.querySelector('#dd-menu').hidden"))
    check("dropdown: label shows Rail yard, marked current", pg.inner_text("#dd-label") == "Rail yard" and pg.get_attribute("#dd-btn", "aria-current") == "page")
    depot_checks(pg, "rail yard", "railyard", "road", "train")
    check("rail yard: no horizontal scroll", no_hscroll(pg, "#view-railyard"))
    shot(pg, "yard/railyard.png")
    go_dd(pg, "Bus depot"); pg.wait_for_selector("#view-busdepot .depot")
    check("dropdown: routes to #busdepot", pg.evaluate("location.hash") == "#busdepot" and pg.inner_text("#dd-label") == "Bus depot")
    depot_checks(pg, "bus depot", "busdepot", "bay2", "bus")
    check("bus depot: no horizontal scroll", no_hscroll(pg, "#view-busdepot"))
    shot(pg, "yard/busdepot.png")
    go_dd(pg, "Hangar"); pg.wait_for_selector("#view-hangar .bay")
    check("dropdown: routes to #hangar (unchanged)", pg.evaluate("location.hash") == "#hangar" and pg.locator("#view-hangar .tsprite").count() == 0
          and pg.get_attribute(".tabs a[data-view=hangar]", "aria-current") == "page")
    pg.evaluate("location.hash='stats'"); pg.wait_for_timeout(200)
    check("dropdown: label back to Hangar, not current", pg.inner_text("#dd-label") == "Hangar" and pg.get_attribute("#dd-btn", "aria-current") is None)
    # keyboard: Enter opens and focuses an entry, arrows move, Enter follows, Escape closes and returns focus
    pg.focus("#dd-btn"); pg.keyboard.press("Enter")
    check("keyboard: Enter opens, focus in menu", pg.evaluate("document.activeElement.closest('#dd-menu') !== null"))
    pg.keyboard.press("ArrowDown")
    check("keyboard: ArrowDown moves to Rail yard", pg.evaluate("document.activeElement.dataset.view") == "railyard")
    pg.keyboard.press("Enter"); pg.wait_for_timeout(300)
    check("keyboard: Enter follows the link", pg.evaluate("location.hash") == "#railyard")
    pg.focus("#dd-btn"); pg.keyboard.press("ArrowDown"); pg.keyboard.press("Escape")
    check("keyboard: Escape closes, focus back on button", pg.evaluate("document.querySelector('#dd-menu').hidden && document.activeElement.id === 'dd-btn'"))
    pg.click("#dd-btn"); pg.mouse.click(640, 500)
    check("dropdown: outside click closes", pg.evaluate("document.querySelector('#dd-menu').hidden"))
    # year filter applies to the yard
    y = YEARS[-1]; pg.select_option("#f-year", y); pg.wait_for_timeout(200)
    n_y = len({r["vehicle"] for r in RIDES if r["date"][:4] == y and pg.evaluate(KIND_JS, RIDES)[r["vehicle"]] == "train"})
    check("rail yard: year filter", pg.locator("#view-railyard figure.road").count() == n_y or (n_y == 0 and pg.locator("#view-railyard .empty").count() == 1))
    pg.select_option("#f-year", "all")
    check("yard/depot: no page errors", not errs, errs[:3])
    pg.close()

    pg, errs = new_page(b, mode="both", dark=True)
    pg.evaluate("location.hash='railyard'"); pg.wait_for_selector("#view-railyard .yard"); sprites_loaded(pg, "#view-railyard img.sprite"); shot(pg, "yard/railyard-dark.png")
    pg.evaluate("location.hash='busdepot'"); pg.wait_for_selector("#view-busdepot .depot"); sprites_loaded(pg, "#view-busdepot img.sprite"); shot(pg, "yard/busdepot-dark.png")
    check("dark: no page errors", not errs, errs[:3])
    pg.close()

    pg, errs = new_page(b, "?pixel=1", mode="both")
    pg.evaluate("location.hash='railyard'"); pg.wait_for_selector("#view-railyard .yard")
    depot_checks(pg, "pixel rail yard", "railyard", "road", "train")
    check("pixel: whole-scale sprites pixelated", pg.evaluate("[...document.querySelectorAll('#view-railyard img.sprite')].every(i => ['pixelated', 'crisp-edges'].includes(getComputedStyle(i).imageRendering))"))
    shot(pg, "yard/railyard-pixel.png")
    pg.evaluate("location.hash='busdepot'"); pg.wait_for_selector("#view-busdepot .depot")
    depot_checks(pg, "pixel bus depot", "busdepot", "bay2", "bus")
    shot(pg, "yard/busdepot-pixel.png")
    pg.click("#dd-btn"); pg.wait_for_timeout(200); shot(pg, "yard/dropdown-pixel.png"); pg.keyboard.press("Escape")
    check("pixel: header fits (no overflow)", pg.evaluate("document.querySelector('.bar').scrollWidth <= innerWidth && document.querySelector('#theme-btn').getBoundingClientRect().right <= innerWidth"))
    check("pixel yard/depot: no page errors", not errs, errs[:3])
    pg.close()

    for q, tag in (("", "phone"), ("?pixel=1", "phone pixel")):
        pg, errs = new_page(b, q, 390, 844, mode="both")
        pg.click("#dd-btn"); pg.wait_for_selector("#dd-menu:not([hidden])")
        check(f"{tag}: menu opens upward inside the screen", pg.evaluate("(() => { const r = document.querySelector('#dd-menu').getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= document.querySelector('.tabs').getBoundingClientRect().top + 1; })()"))
        shot(pg, f"yard/{tag.replace(' ', '-')}-dropdown.png")
        pg.click("#dd-menu a[data-view=railyard]"); pg.wait_for_selector("#view-railyard .yard"); pg.wait_for_timeout(300)
        depot_checks(pg, f"{tag} rail yard", "railyard", "road", "train")
        check(f"{tag} rail yard: no horizontal scroll", no_hscroll(pg, "#view-railyard"))
        check(f"{tag}: tab label fits", pg.evaluate("document.querySelector('#dd-btn').scrollWidth <= document.querySelector('#dd-btn').clientWidth + 1"))
        shot(pg, f"yard/{tag.replace(' ', '-')}-railyard.png")
        go_dd(pg, "Bus depot"); pg.wait_for_selector("#view-busdepot .depot")
        depot_checks(pg, f"{tag} bus depot", "busdepot", "bay2", "bus")
        check(f"{tag} bus depot: no horizontal scroll", no_hscroll(pg, "#view-busdepot"))
        shot(pg, f"yard/{tag.replace(' ', '-')}-busdepot.png")
        check(f"{tag}: no page errors", not errs, errs[:3])
        pg.close()

    # only train rides: Bus depot hidden, #busdepot falls back to the hangar
    pg, errs = new_page(b, page="trainonly/index.html", mode="both")
    pg.click("#dd-btn")
    check("train-only data: Bus depot entry hidden", pg.locator("#dd-menu a[data-view=busdepot]").is_hidden() and pg.locator("#dd-menu a[data-view=railyard]").is_visible())
    pg.keyboard.press("Escape")
    pg.evaluate("location.hash='busdepot'"); pg.wait_for_timeout(300)
    check("train-only data: #busdepot shows the hangar", pg.is_visible("#view-hangar") and pg.is_hidden("#view-busdepot"))
    check("train-only: no page errors", not errs, errs[:3])
    pg.close()

    # ---- overhead wires: only over overhead trains, contact wire touching the pantograph head ----
    def wire_checks(pg, tag, sel):
        rows = pg.evaluate("s => __flightsDebug.wires(s)", sel)
        ov = pg.evaluate("vs => vs.map(v => { try { return !!(window.TrainSprite && TrainSprite.overhead && TrainSprite.overhead(v) && TrainSprite.wireY(v) != null); } catch (e) { return false; } })", [r[0] for r in rows])
        ok_on = all(c is not None and abs(c - h) <= 1 for (v, c, h), o in zip(rows, ov) if o)
        ok_off = all(c is None for (v, c, h), o in zip(rows, ov) if not o)
        check(f"{tag}: wires only over overhead trains, at the pantograph", rows and ok_on and ok_off, [(r, o) for r, o in zip(rows, ov)][:6])
        return sum(ov)
    # ---- fill: one shared whole-number scale, the largest at which the widest sprite still fits its container ----
    FILL_JS = """([imgSel, roomJs]) => { const cw = e => { const c = getComputedStyle(e); return e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight); };
      const ims = [...document.querySelectorAll(imgSel)].filter(i => i.naturalWidth), room = new Function('i', 'cw', roomJs);
      const ks = ims.map(i => parseFloat(i.style.getPropertyValue('--sprite-scale')));
      const tight = ims.map(i => room(i, cw) / i.naturalWidth);
      return { ks: [...new Set(ks)], fits: ims.every(i => i.getBoundingClientRect().width <= room(i, cw) + 1), slack: Math.min(...tight) - ks[0] }; }"""
    def fill_checks(pg, tag, img_sel, room_js):
        r = pg.evaluate(FILL_JS, [img_sel, room_js])
        check(f"{tag}: one shared whole-number scale", len(r["ks"]) == 1 and r["ks"][0] >= 1 and r["ks"][0] == int(r["ks"][0]), r["ks"])
        if "yard" in tag:  # the rail yard sits one size under the largest fit
            check(f"{tag}: widest sprite fits, one step under the largest fit", r["fits"] and (1 <= r["slack"] < 2 or r["ks"][0] == 1 or r["ks"][0] >= 7), r)
        else:
            check(f"{tag}: widest sprite fits, one step bigger would not (fills the width)", r["fits"] and (r["slack"] < 1 or r["ks"][0] >= 8), r)
    YARD_ROOM, PLAT_ROOM = "return cw(i.parentNode)", "return cw(document.querySelector('.platform')) - 20"
    for q, dark, tag in (("", False, "wires"), ("?pixel=1", False, "wires pixel"), ("", True, "wires dark")):
        pg, errs = new_page(b, q, mode="both", dark=dark)
        has_api = pg.evaluate("!!(window.TrainSprite && TrainSprite.overhead && TrainSprite.wireY)")
        pg.evaluate("location.hash='railyard'"); pg.wait_for_selector("#view-railyard .yard"); sprites_loaded(pg, "#view-railyard img.sprite"); pg.wait_for_timeout(300)
        n = wire_checks(pg, f"{tag} rail yard", "#view-railyard")
        fill_checks(pg, f"{tag} rail yard", "#view-railyard img.sprite", YARD_ROOM)
        check(f"{tag} rail yard: no catenary on non-overhead roads", pg.evaluate("[...document.querySelectorAll('#view-railyard .road .line')].every(l => !!l.querySelector('.cat') === l.classList.contains('wired'))"))
        if not has_api:
            check(f"{tag}: no wire API, no wires", pg.locator(".cat").count() == 0)
        shot(pg, f"wires/{tag.replace(' ', '-')}-railyard.png")
        pg.evaluate("location.hash='stats'"); pg.wait_for_selector(".ground-stats .platform"); sprites_loaded(pg, ".platform img.sprite"); pg.wait_for_timeout(300)
        wire_checks(pg, f"{tag} platform", ".platform")
        fill_checks(pg, f"{tag} platform", ".platform img.sprite", PLAT_ROOM)
        check(f"{tag} platform: sprites fit their figure", pg.evaluate("[...document.querySelectorAll('.platform figure')].every(f => { const i = f.querySelector('img'); if (!i) return true; const a = f.getBoundingClientRect(), r = i.getBoundingClientRect(); return r.left >= a.left - 1 && r.right <= a.right + 1; })"))
        pg.evaluate("document.querySelector('.platform').scrollIntoView()"); shot(pg, f"wires/{tag.replace(' ', '-')}-platform.png")
        if n:
            ov_v = pg.evaluate("vs => vs.filter(v => TrainSprite.overhead(v))", list(per_vehicle))
            r_ = next(r for r in RIDES if r["vehicle"] in ov_v)
            pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
            pg.locator("#view-trips .ride", has_text=r_["train"]).first.click(); pg.wait_for_function("!document.querySelector('#panel').hidden")
            sprites_loaded(pg, ".p-train img.sprite"); pg.wait_for_timeout(300)
            wire_checks(pg, f"{tag} panel", "#panel")
            check(f"{tag} panel: sprite fills the panel width", pg.evaluate("(() => { const i = document.querySelector('.p-train img.sprite'), b = i.parentElement; return i.getBoundingClientRect().width >= (b.clientWidth - 24) * 0.97 || i.getBoundingClientRect().height >= b.clientHeight - 100; })()"))
            check(f"{tag} panel: sprite fits", pg.evaluate("(() => { const i = document.querySelector('.p-train img.sprite'), p = i.parentElement.getBoundingClientRect(), r = i.getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; })()"))
            settle(pg); shot(pg, f"wires/{tag.replace(' ', '-')}-panel.png")
        check(f"{tag}: no page errors", not errs, errs[:3])
        pg.close()
    pg, errs = new_page(b, "", 390, 844, mode="both")
    pg.evaluate("location.hash='railyard'"); pg.wait_for_selector("#view-railyard .yard"); sprites_loaded(pg, "#view-railyard img.sprite"); pg.wait_for_timeout(300)
    wire_checks(pg, "phone rail yard", "#view-railyard")
    fill_checks(pg, "phone rail yard", "#view-railyard img.sprite", YARD_ROOM)
    pg.set_viewport_size({"width": 1280, "height": 844}); pg.wait_for_timeout(500)
    fill_checks(pg, "rail yard after resize to desktop", "#view-railyard img.sprite", YARD_ROOM)
    pg.set_viewport_size({"width": 390, "height": 844}); pg.wait_for_timeout(500)
    check("phone rail yard (wires): no horizontal scroll", no_hscroll(pg, "#view-railyard"))
    shot(pg, "wires/phone-railyard.png")
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector(".ground-stats .platform"); sprites_loaded(pg, ".platform img.sprite")
    pg.evaluate("document.querySelector('.platform').scrollIntoView()"); pg.wait_for_timeout(300); shot(pg, "wires/phone-platform.png")
    check("phone stats (wires): no horizontal scroll", no_hscroll(pg, "#view-stats"))
    pg.close()

    # ---- estimated legs and special liveries ----
    if EST or LIV:
        print("PASS sprite_pairs emits type|livery for livery legs")
        for q, tag in (("", "est"), ("?pixel=1", "est pixel")):
            pg, errs = new_page(b, q, mode="flights")
            pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .tile")
            check(f"{tag}: estimated legs still counted in stats", pg.locator("#view-stats .tiles .tile b").first.inner_text().replace(",", "") == str(len(DATA["legs"])))
            pg.evaluate("location.hash='globe'"); pg.wait_for_timeout(300)
            st_ = pg.evaluate("__flightsDebug.arcStyle()")
            check(f"{tag}: estimated-only routes fainter", any(e for e, o in st_) == bool(EST) and all(o == (0.5 if e else 1) for e, o in st_), st_[:6])
            settle(pg); shot(pg, f"est/{tag.replace(' ', '-')}-globe.png")
            pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
            n_est = pg.locator("#view-trips .leg small.est").count()
            check(f"{tag}: trips 'est.' marker per estimated leg", n_est == len(EST), (n_est, len(EST)))
            row = pg.locator("#view-trips .leg", has=pg.locator("small.est")).first
            row.scroll_into_view_if_needed(); shot(pg, f"est/{tag.replace(' ', '-')}-trips.png")
            label = row.get_attribute("aria-label"); row.click()
            pg.wait_for_function("!document.querySelector('#panel').hidden")
            check(f"{tag}: panel Estimated badge + note", pg.locator("#p-sub .badge.est").count() == 1
                  and "Reconstructed from memory and schedules; date and aircraft approximate" in pg.inner_text("#p-body"), label)
            check(f"{tag}: flight number shown as is", pg.inner_text("#p-title").split(" · ")[0] in label)
            settle(pg); shot(pg, f"est/{tag.replace(' ', '-')}-panel.png")
            pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
            pg.locator("#view-trips .leg:not(:has(small.est))").first.click()
            pg.wait_for_function("!document.querySelector('#panel').hidden")
            check(f"{tag}: confirmed leg has no Estimated badge", pg.locator("#p-sub .badge.est").count() == 0 and "Reconstructed" not in pg.inner_text("#p-body"))
            if LIV:
                lv = LIV[0]
                known = pg.evaluate("n => !!(window.Plane && Plane.livery && Plane.livery(n))", lv["livery"])
                pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
                y_, m_, d_ = lv["date"].split("-")
                lab = f'{lv["flight"]} {lv["airline"]}, {lv["from"]} to {lv["to"]}, {int(d_)} {"JanFebMarAprMayJunJulAugSepOctNovDec"[3 * int(m_) - 3:3 * int(m_)]} {y_}'
                pg.locator(f'#view-trips .leg[aria-label^="{lab}"]').first.click()
                pg.wait_for_function("!document.querySelector('#panel').hidden")
                if q:
                    sprites_loaded(pg, ".p-sprite img.sprite")
                else:
                    pg.wait_for_function("window.__flightsDebug.model", timeout=20000)
                check(f"{tag}: livery leg panel builds (livery {'known' if known else 'not in liveries.json yet: airline paint'})",
                      lv["livery"] in pg.inner_text("#p-body"), [lab, pg.inner_text("#p-title"), pg.inner_text("#p-sub")])
                settle(pg); shot(pg, f"est/{tag.replace(' ', '-')}-livery-panel.png")
                pg.evaluate("location.hash='hangar'"); pg.wait_for_selector("#view-hangar .bay")
                # expected stands: airline x type x paint (paint = livery only when liveries.json knows it)
                want = pg.evaluate("""legs => { const s = new Set(); for (const l of legs) if (l.aircraft !== 'Unknown') {
                    const p = l.livery && window.Plane && Plane.livery && Plane.livery(l.livery) ? l.livery : l.airline; s.add(l.airline + '|' + l.aircraft + '|' + p); } return s.size; }""", DATA["legs"])
                check(f"{tag}: hangar stand per airline x type x livery", pg.locator("#view-hangar .bay").count() == want, (pg.locator("#view-hangar .bay").count(), want))
                sp = pg.locator(f"#view-hangar .bay[data-paint='{lv['livery']}']")
                check(f"{tag}: special-livery stand {'labelled with the livery' if known else 'absent until the livery exists'}",
                      (sp.count() == 1 and lv["livery"] in sp.locator(".plaque").inner_text()) if known else sp.count() == 0)
                if known:
                    sp.scroll_into_view_if_needed()
                sprites_loaded(pg, "#view-hangar img.sprite")
                shot(pg, f"est/{tag.replace(' ', '-')}-hangar.png")
            check(f"{tag}: no page errors", not errs, errs[:3])
            pg.close()

    # ================= batch 3 =================
    B3 = "batch3/"
    # ---- 1. full-width Hangar, Rail yard, Bus depot; planes to scale at one shared whole-number scale ----
    def hangar_checks(pg, tag):
        pg.evaluate("location.hash='hangar'"); pg.wait_for_selector("#view-hangar .bay")
        sprites_loaded(pg, "#view-hangar img.sprite"); pg.wait_for_timeout(500)
        r = pg.evaluate("""(() => { const ims = [...document.querySelectorAll('#view-hangar .bay img.sprite')].filter(i => i.naturalWidth);
          const ks = [...new Set(ims.map(i => i.style.getPropertyValue('--sprite-scale')))];
          const k = parseFloat(ks[0]), wide = ims.reduce((a, b) => b.naturalWidth > a.naturalWidth ? b : a);
          const bay = wide.closest('.bay').getBoundingClientRect(), w = wide.getBoundingClientRect().width;
          const ratio = ims.every(i => Math.abs(i.getBoundingClientRect().width - i.naturalWidth * k) <= 1.5);
          return { ks, k, fits: w <= bay.width - 5, fill: w / bay.width, ratio, wrapW: document.querySelector('#view-hangar .wrap').getBoundingClientRect().width, cols: getComputedStyle(document.querySelector('.hgr-floor')).gridTemplateColumns.split(' ').length }; })()""")
        return r
    for q, dark, tag in (("", False, "normal"), ("?pixel=1", False, "8-bit"), ("", True, "dark")):
        pg, errs = new_page(b, q, mode="both", dark=dark)
        r = hangar_checks(pg, tag)
        check(f"b3 hangar {tag}: one shared scale for every plane", len(r["ks"]) == 1, r["ks"])
        check(f"b3 hangar {tag}: whole-number scale on desktop", r["k"] >= 1 and r["k"] == int(r["k"]), r["k"])
        check(f"b3 hangar {tag}: planes to scale (each drawn at natural size x k)", r["ratio"])
        check(f"b3 hangar {tag}: the widest plane fits its bay and fills most of it", r["fits"] and r["fill"] > 0.5, r)
        check(f"b3 hangar {tag}: full width (small side margins)", r["wrapW"] >= 1280 - 40, r["wrapW"])
        check(f"b3 hangar {tag}: no horizontal scroll", no_hscroll(pg, "#view-hangar"))
        shot(pg, B3 + f"hangar-{tag}.png")
        for h in ("railyard", "busdepot"):
            pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(300)
            if pg.locator(f"#view-{h} .wrap").count():
                ww = pg.evaluate(f"document.querySelector('#view-{h} .wrap').getBoundingClientRect().width")
                check(f"b3 {h} {tag}: normal page width (not full width)", ww <= 1000 + 1, ww)
                check(f"b3 {h} {tag}: no horizontal scroll", no_hscroll(pg, f"#view-{h}"))
                if pg.locator(f"#view-{h} img.sprite").count():
                    sprites_loaded(pg, f"#view-{h} img.sprite"); pg.wait_for_timeout(300)
                    ks = pg.evaluate(f"[...new Set([...document.querySelectorAll('#view-{h} img.sprite')].map(i => i.style.getPropertyValue('--sprite-scale')))]")
                    check(f"b3 {h} {tag}: one shared whole-number scale", len(ks) == 1 and float(ks[0]) >= 1 and float(ks[0]) == int(float(ks[0])), ks)
                shot(pg, B3 + f"{h}-{tag}.png")
        check(f"b3 {tag}: no page errors", not errs, errs[:3])
        pg.close()
    # resize: a wider screen gets a bigger shared scale (re-fit on resize); phone: no horizontal scroll
    pg, errs = new_page(b, "", 1280, 800, mode="both")
    k0 = hangar_checks(pg, "resize")["k"]
    pg.set_viewport_size({"width": 2700, "height": 900}); pg.wait_for_timeout(800)
    r = hangar_checks(pg, "resize")
    check("b3 hangar: re-fits on resize (bigger scale on a wider screen, still fits)", r["k"] > k0 and r["fits"] and len(r["ks"]) == 1, (k0, r))
    pg.close()
    pg, errs = new_page(b, "", 390, 844, mode="both")
    r = hangar_checks(pg, "phone")
    check("b3 hangar phone: shared scale, fits, no horizontal scroll", len(r["ks"]) == 1 and r["fits"] and no_hscroll(pg, "#view-hangar"), r)
    shot(pg, B3 + "hangar-phone.png")
    pg.evaluate("location.hash='railyard'"); pg.wait_for_timeout(500)
    check("b3 rail yard phone: no horizontal scroll", no_hscroll(pg, "#view-railyard")); shot(pg, B3 + "railyard-phone.png")
    pg.evaluate("location.hash='busdepot'"); pg.wait_for_timeout(300)
    if pg.locator("#view-busdepot img.sprite").count():
        sprites_loaded(pg, "#view-busdepot img.sprite"); pg.wait_for_timeout(300)
    check("b3 bus depot phone: no horizontal scroll", no_hscroll(pg, "#view-busdepot")); shot(pg, B3 + "busdepot-phone.png")
    check("b3 phone: no page errors", not errs, errs[:3])
    pg.close()

    # ---- 2. close-up map: much closer zoom, sharp detail patch, thin lines, flat-map zoom ----
    shortest = min(PATHED or RIDES, key=lambda r: RMI(r))
    for q, tag in (("", "normal"), ("?pixel=1", "8-bit")):
        pg, errs = new_page(b, q, mode="trains")
        pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
        pg.locator(f'#view-trips .ride[aria-label*="{shortest["train"]}"]').first.click() if pg.locator(f'#view-trips .ride[aria-label*="{shortest["train"]}"]').count() else pg.locator("#view-trips .ride", has_text=shortest["train"]).first.click()
        pg.wait_for_function("!document.querySelector('#panel').hidden")
        pg.wait_for_function("!__flightsDebug.cam.anim", timeout=20000); pg.wait_for_timeout(1500)
        c = pg.evaluate("__flightsDebug.cam"); d = pg.evaluate("__flightsDebug.detail")
        key = pg.evaluate("k => k", "R:" + "-".join(sorted((shortest["from"], shortest["to"])) ) + "|" + shortest["operator"] + ("|bus" if shortest["service"] == "bus" else ""))
        pts = pg.evaluate("k => __flightsDebug.routeScreen(k)", key)
        span = max(p[0] for p in pts) - min(p[0] for p in pts) if pts else 0
        span = max(span, (max(p[1] for p in pts) - min(p[1] for p in pts)) if pts else 0)
        check(f"b3 map {tag}: a short ride flies in close", c["dist"] < 1.2 if RMI(shortest) < 60 else c["dist"] < 2.5, c)
        check(f"b3 map {tag}: the ride fills a good part of the screen", span > 250, (span, RMI(shortest)))
        check(f"b3 map {tag}: sharp detail patch over the view", d is not None and d["on"], d)
        if d:
            tex = d["rad"] * 2 / d["T"]; px = (c["dist"] - 1) * 2 * 0.3153 / 800 * (2 if q else 1)
            check(f"b3 map {tag}: about a texel per screen pixel (not stretched)", tex <= px * 2.2, (tex, px))
        check(f"b3 map {tag}: near plane under the camera", c["near"] < c["dist"] - 1, c)
        check(f"b3 map {tag}: line width follows the zoom", c["arcR"] < 0.0011 * (c["dist"] - 1) * 3 + 1e-6, c)
        settle(pg); shot(pg, B3 + f"map-short-ride-{tag}.png")
        # all the way in: the zoom stops at its minimum, lines stay thin, patch redrawn
        pg.click("#p-close")
        for _ in range(25):
            pg.mouse.move(400, 450); pg.mouse.wheel(0, -600); pg.wait_for_timeout(40)
        pg.wait_for_timeout(1500)
        c2 = pg.evaluate("__flightsDebug.cam"); d2 = pg.evaluate("__flightsDebug.detail")
        check(f"b3 map {tag}: zooms much closer than before (min altitude)", c2["dist"] < 1.006, c2)
        check(f"b3 map {tag}: patch follows the zoom", d2 and d2["on"] and d2["rad"] < 0.01, d2)
        shot(pg, B3 + f"map-max-zoom-{tag}.png")
        # flat map: zoom with the wheel and +, sharp redraw, pick still works
        pg.click("#z-flat"); pg.wait_for_timeout(400)
        check(f"b3 flat {tag}: zoom buttons shown", pg.is_visible("#z-in") and pg.is_visible("#z-out"))
        pts = pg.evaluate("k => __flightsDebug.flatScreen(k)", key)
        mx, my = pts[len(pts) // 2] if pts else (640, 400)
        for _ in range(12):
            pg.mouse.move(mx, my); pg.mouse.wheel(0, -500); pg.wait_for_timeout(60)
            pts = pg.evaluate("k => __flightsDebug.flatScreen(k)", key); mx, my = pts[len(pts) // 2]
        pg.wait_for_timeout(400)
        fv = pg.evaluate("__flightsDebug.flatView")
        check(f"b3 flat {tag}: wheel zooms in", fv["s"] > 50, fv)
        pts = pg.evaluate("k => __flightsDebug.flatScreen(k)", key)
        fspan = max(max(p[0] for p in pts) - min(p[0] for p in pts), max(p[1] for p in pts) - min(p[1] for p in pts))
        check(f"b3 flat {tag}: the ride is large on the zoomed flat map", fspan > 150, fspan)
        check(f"b3 flat {tag}: click on the ride still picks it", key in pg.evaluate("([x, y]) => __flightsDebug.pickAll(x, y)", [mx, my]))
        shot(pg, B3 + f"flat-zoom-{tag}.png")
        pg.click("#z-fit"); pg.wait_for_timeout(300)
        check(f"b3 flat {tag}: Fit resets the zoom", pg.evaluate("__flightsDebug.flatView.s") == 1)
        pg.click("#z-flat")
        check(f"b3 map {tag}: no page errors", not errs, errs[:3])
        pg.close()

    # ---- 3. overlap chooser ----
    # two routes meeting at one station: a click there collects both
    by_st = {}
    for rr in {("R:" + "-".join(sorted((r["from"], r["to"]))) + "|" + r["operator"] + ("|bus" if r["service"] == "bus" else "")): r for r in RIDES}.items():
        for c_ in (rr[1]["from"], rr[1]["to"]):
            by_st.setdefault(c_, set()).add(rr[0])
    hub = max(by_st, key=lambda c_: len(by_st[c_]))
    keys = sorted(by_st[hub])
    if len(keys) >= 2:
        for w_, h_, tag in ((1280, 800, "desktop"), (390, 844, "phone")):
            pg, errs = new_page(b, "", w_, h_, mode="trains")
            # aim the camera at the hub station
            pg.evaluate("([lat, lon]) => __flightsDebug.fly(lat, lon, 1.08)", [STATIONS[hub]["lat"], STATIONS[hub]["lon"]])
            pg.wait_for_function("!__flightsDebug.cam.anim", timeout=20000); pg.wait_for_timeout(800)
            found = None
            for k in keys:
                for p_ in pg.evaluate("k => __flightsDebug.routeScreen(k)", k)[:1] + pg.evaluate("k => __flightsDebug.routeScreen(k)", k)[-1:]:
                    if p_[2] and 0 < p_[0] < w_ and 60 < p_[1] < h_ - 80 and len(pg.evaluate("([x, y]) => __flightsDebug.pickAll(x, y)", [p_[0], p_[1]])) >= 2:
                        found = p_; break
                if found:
                    break
            check(f"b3 chooser {tag}: a point where {len(keys)} routes meet collects several", found is not None, keys)
            if found:
                ks = pg.evaluate("([x, y]) => __flightsDebug.pickAll(x, y)", [found[0], found[1]])
                pg.mouse.click(found[0], found[1]); pg.wait_for_timeout(300)
                check(f"b3 chooser {tag}: popover opens with one row per route", pg.is_visible("#chooser") and pg.locator("#chooser .ch-row").count() == len(ks), (ks, pg.locator("#chooser .ch-row").count()))
                row = pg.locator("#chooser .ch-row").first
                check(f"b3 chooser {tag}: rows have mode icon, swatch, codes, trips", row.locator(".ch-ic svg").count() == 1 and row.locator(".sw").count() == 1
                      and "–" in row.locator("b").inner_text() and any(w in row.inner_text() for w in ("ride", "flight")))
                sprites_loaded(pg, "#chooser img")
                check(f"b3 chooser {tag}: mini sprite per row", pg.locator("#chooser .ch-pic img").count() == len(ks))
                check(f"b3 chooser {tag}: focus on the first row", pg.evaluate("document.activeElement === document.querySelector('#chooser .ch-row')"))
                pg.keyboard.press("ArrowDown")
                check(f"b3 chooser {tag}: arrow keys move", pg.evaluate("document.activeElement === document.querySelectorAll('#chooser .ch-row')[1]"))
                bx = pg.evaluate("(() => { const r = document.querySelector('#chooser').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; })()")
                check(f"b3 chooser {tag}: on screen", bx[0] >= 0 and bx[1] >= 0 and bx[2] <= w_ and bx[3] <= h_, bx)
                if tag == "phone":
                    check("b3 chooser phone: big rows", pg.evaluate("document.querySelector('#chooser .ch-row').getBoundingClientRect().height") >= 44)
                shot(pg, B3 + f"chooser-{tag}.png")
                pg.keyboard.press("Escape")
                check(f"b3 chooser {tag}: Escape closes", pg.is_hidden("#chooser") and pg.evaluate("document.querySelector('#panel').hidden"))
                pg.mouse.click(found[0], found[1]); pg.wait_for_timeout(300)
                want = pg.get_attribute("#chooser .ch-row >> nth=1", "data-key")
                pg.keyboard.press("ArrowDown"); pg.keyboard.press("Enter")
                pg.wait_for_function("!document.querySelector('#panel').hidden")
                check(f"b3 chooser {tag}: Enter on a row opens that route", pg.is_hidden("#chooser") and pg.evaluate("__flightsDebug.selKey") == want, (want, pg.evaluate("__flightsDebug.selKey")))
                pg.click("#p-close")
                # a single route opens straight away
                one = next((p_ for k in keys for p_ in pg.evaluate("k => __flightsDebug.routeScreen(k)", k)[3:-3:7]
                            if p_[2] and 0 < p_[0] < w_ and 60 < p_[1] < h_ - 80 and len(pg.evaluate("([x, y]) => __flightsDebug.pickAll(x, y)", [p_[0], p_[1]])) == 1), None)
                if one:
                    pg.mouse.click(one[0], one[1]); pg.wait_for_timeout(300)
                    check(f"b3 chooser {tag}: one route opens directly, no chooser", pg.is_hidden("#chooser") and not pg.evaluate("document.querySelector('#panel').hidden"))
                    pg.click("#p-close")
                # flat map: same chooser
                pg.click("#z-flat"); pg.wait_for_timeout(400)
                fp = None
                for k in keys:
                    ps = pg.evaluate("k => __flightsDebug.flatScreen(k)", k)
                    for p_ in ps[:1] + ps[-1:]:
                        if len(pg.evaluate("([x, y]) => __flightsDebug.pickAll(x, y)", p_)) >= 2:
                            fp = p_; break
                    if fp:
                        break
                if fp:
                    pg.mouse.click(fp[0], fp[1]); pg.wait_for_timeout(300)
                    check(f"b3 chooser {tag} flat: popover on the flat map", pg.is_visible("#chooser") and pg.locator("#chooser .ch-row").count() >= 2)
                    pg.locator("#chooser .ch-row").first.click()
                    check(f"b3 chooser {tag} flat: picking a row opens the panel", pg.is_hidden("#chooser") and not pg.evaluate("document.querySelector('#panel').hidden"))
                    shot(pg, B3 + f"chooser-flat-picked-{tag}.png")
                    pg.click("#p-close")
                else:
                    check(f"b3 chooser {tag} flat: shared point found", False)
                pg.click("#z-flat")
            check(f"b3 chooser {tag}: no page errors", not errs, errs[:3])
            pg.close()

    # ---- 4. train info and stats ----
    VEH = json.loads((HERE.parent / "trains" / "vehicles.json").read_text())
    pg, errs = new_page(b, "", mode="both")
    lst = pg.evaluate("window.TrainSprite && TrainSprite.list ? TrainSprite.list() : []")
    if REAL_TS:
        check("b3 vehicles.json: an entry for every TrainSprite vehicle", all(v in VEH for v in lst), [v for v in lst if v not in VEH])
    bad = []
    for v, s_ in VEH.items():
        if v.startswith("_") or s_.get("generic"):
            continue
        need = ("model", "builder", "in_service", "max_kmh", "max_mph", "formation", "car_length", "seats", "power", "gauge") if s_["kind"] == "train" else ("model", "maker", "length", "seats", "axles")
        if any(k not in s_ for k in need) or not s_.get("sources") or not all(u.startswith("https://") for u in s_["sources"]):
            bad.append(v)
        if s_["kind"] == "train" and s_["max_kmh"] is not None and s_["max_mph"] is not None and abs(s_["max_kmh"] / 1.609 - s_["max_mph"]) > 2:
            bad.append(v + " (km/h vs mph)")
    check("b3 vehicles.json: every spec has its fields and https sources", not bad, bad)
    # give the synthetic vehicles specs when the data's own vehicles have none (fixture)
    if not any(r["vehicle"] in VEH and not VEH[r["vehicle"]].get("generic") for r in RIDES):
        pg.evaluate("""() => { VEHICLES['Test HSR'] = { kind: 'train', model: 'Test HSR model', builder: 'Test Works', in_service: '2001', max_kmh: 320, max_mph: 199,
          formation: 8, car_length: '25 m', seats: 500, power: '25 kV AC overhead', gauge: '1,435 mm', sources: ['https://example.org/hsr'] };
          VEHICLES['Test Coach'] = { kind: 'bus', model: 'Test Coach model', maker: 'Test Bus Co', length: '12 m', seats: 50, axles: 2, sources: ['https://example.org/coach'] }; }""")
    specd = pg.evaluate("rs => rs.filter(r => VEHICLES[r.vehicle] && !VEHICLES[r.vehicle].generic).map(r => r.vehicle)", RIDES)
    check("b3 specs: some ridden vehicles have specs", bool(specd))
    if specd:
        v = specd[0]; r_ = next(r for r in RIDES if r["vehicle"] == v)
        pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
        pg.locator("#view-trips .ride", has_text=r_["train"]).first.click(); pg.wait_for_function("!document.querySelector('#panel').hidden")
        sp = pg.evaluate("v => VEHICLES[v]", v); body = pg.inner_text("#p-body")
        check("b3 panel: train specs shown (model, speed or length, source link)", sp["model"] in body and ("Max speed" in body or "Length" in body)
              and pg.locator("#p-body .vspec a[href^='https://']").count() >= 1, body[-400:])
        settle(pg); shot(pg, B3 + "panel-specs.png")
        pg.evaluate("document.querySelector('#p-scroll') && (document.querySelector('#p-scroll').scrollTop = 9999)"); shot(pg, B3 + "panel-specs-scrolled.png")
        pg.click("#p-close")
    pg.evaluate("location.hash='hangar'"); pg.wait_for_timeout(200)
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .ground-stats")
    mins = sum(int(RMI(r) / (140 if r["service"] == "high_speed" else 55) * 60 + 10 + 0.5) for r in RIDES if r["service"] != "bus")
    t = lambda c: pg.locator(f".ground-stats .{c} b").inner_text().replace(",", "")
    check("b3 stats: hours on trains tile", t("t-hours") == f"{int(mins / 60 + 0.5)} h", (t("t-hours"), mins))
    fastv = pg.evaluate("rs => { let b = null; for (const r of rs) { const s = VEHICLES[r.vehicle]; if (r.service !== 'bus' && s && !s.generic && s.max_kmh && (!b || s.max_kmh > b)) b = s.max_kmh; } return b; }", RIDES)
    check("b3 stats: fastest train tile", (pg.locator(".ground-stats .t-fast").count() == 1 and t("t-fast") == f"{fastv} km/h") if fastv else pg.locator(".ground-stats .t-fast").count() == 0, fastv)
    ltr = max((r for r in RIDES if r["service"] != "bus"), key=RMI, default=None)
    if ltr:
        check("b3 stats: longest train ride tile", t("t-longride") == f"{RMI(ltr)} mi" and ltr["train"] in pg.inner_text(".ground-stats .t-longride span"))
    rows = pg.locator(".srow.tr").count()
    check("b3 stats: every train type row has your totals (mi, hours, first ride)", pg.locator(".srow.tr .vtot").count() == rows
          and all("h on board" in x and "first" in x for x in pg.locator(".srow.tr .vtot").all_inner_texts()))
    check("b3 stats: rows with specs show key specs", pg.locator(".srow.tr .vspec-k").count() == len(set(specd)), (pg.locator(".srow.tr .vspec-k").count(), set(specd)))
    pg.evaluate("document.querySelector('.ground-stats').scrollIntoView()"); shot(pg, B3 + "stats-tiles.png")
    pg.evaluate("document.querySelector('.srow.tr').scrollIntoView()"); shot(pg, B3 + "stats-by-type.png")
    check("b3 specs: no page errors", not errs, errs[:3])
    pg.close()

    # ---- without TrainSprite: no sprites, no crash ----
    if not REAL_TS:
        pg, errs = new_page(b, "", page="nosprite.html", mode="both")
        pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .ride")
        check("no TrainSprite: rows without sprites", pg.locator("#view-trips .tsprite").count() == 0)
        pg.click("#view-trips .ride >> nth=0"); pg.wait_for_function("!document.querySelector('#panel').hidden")
        pg.evaluate("location.hash='stats'"); pg.wait_for_selector(".ground-stats")
        pg.evaluate("location.hash='railyard'"); pg.wait_for_selector("#view-railyard .yard")
        check("no TrainSprite: yard without sprites", pg.locator("#view-railyard .tsprite").count() == 0 and pg.locator("#view-railyard .road").count() > 0)
        check("no TrainSprite: no page errors", not errs, errs[:3])
        pg.close()
    b.close()

print("sprites:", USING, "| data:", "real" if args.real else "synthetic fixture")
print(f"{len(fails)} failed" if fails else "all passed")
sys.exit(1 if fails else 0)
