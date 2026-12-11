"""Pixel (8-bit) mode test for app.js. Run on the PC:  /root/pwenv/bin/python tests/test_pixel_mode.py
Builds the page with build.build_page(), serves it and a FAKE fixture data.json through Playwright routing (no real
flight data). If sprite.js is not inlined yet, a stub window.PlaneSprite is injected before app.js."""
import json, pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

FIX = (HERE / "fixture_data.json").read_text()
STUB = """<script>if(!window.PlaneSprite){window.__stubSprite=1;var c={};window.PlaneSprite={get:function(t,a){var k=t+'|'+a;
if(!c[k]){var cv=document.createElement('canvas');cv.width=24;cv.height=8;var g=cv.getContext('2d');g.fillStyle='#c33';g.fillRect(0,2,24,4);c[k]=cv;}
return Promise.resolve(c[k]);}};}</script>"""
html = build.build_page()
app = (HERE.parent / "app.js").read_text()
assert "<script>" + app in html
spr = HERE.parent / "aircraft" / "sprite.js"
real = ("<script>" + spr.read_text() + "</script>") if spr.exists() and "PlaneSprite" not in html.replace(app, "") else ""
USING = "real sprite.js" if (real or "PlaneSprite" in html.replace(app, "")) else "STUB PlaneSprite"
html = html.replace("<script>" + app, real + STUB + "<script>" + app, 1)
# serve the page and the fake fixture from a temp dir (Playwright request routing stalls on a 2 MB body on this PC)
import tempfile, threading, functools, http.server
SITE = pathlib.Path(tempfile.mkdtemp())
(SITE / "index.html").write_text(html)
(SITE / "data.json").write_text(FIX)
_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(SITE)))
_srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=_srv.serve_forever, daemon=True).start()
URL = "http://127.0.0.1:%d/index.html" % _srv.server_address[1]
fails = []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + str(info) if info else ""))
    if not ok:
        fails.append(name)


def new_page(b, query, w=1280, h=800):
    pg = b.new_page(viewport={"width": w, "height": h})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e) + " | " + (getattr(e, "stack", "") or "")[:400]))
    pg.on("console", lambda m: errs.append(m.text[:200]) if m.type == "error" else None)
    pg.goto(URL + query, timeout=90000)
    pg.wait_for_function("document.querySelector('#totals b')", timeout=60000)
    return pg, errs


def open_first_leg(pg):
    pg.evaluate("location.hash='trips'")
    pg.wait_for_selector("#view-trips .leg")
    pg.click("#view-trips .leg")
    pg.wait_for_function("!document.querySelector('#panel').hidden")


def sprites_loaded(pg, sel, n):
    pg.wait_for_function("([s,n])=>[...document.querySelectorAll(s)].filter(i=>i.src&&i.naturalWidth>0).length===n", arg=[sel, n], timeout=20000)


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    # warm up: the first WebGL context after launch can take ~100 s to create under SwiftShader in WSL
    w = b.new_page(); w.set_default_timeout(240000)
    w.evaluate("!!document.createElement('canvas').getContext('webgl2')"); w.close()
    pg, errs = new_page(b, "?pixel=1")
    check("pixel class on", pg.evaluate("document.body.classList.contains('pixel')"))
    check("WebGL available", pg.evaluate("window.__flightsDebug.programs") > 0)
    # Trips: one sprite-sm per leg row
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
    sprites_loaded(pg, "#view-trips img.sprite-sm", 3)
    check("trips: sprite-sm per leg", pg.locator("#view-trips img.sprite-sm").count() == 3 and pg.locator("#view-trips .leg").count() == 3)
    check("trips: sprite before the route text",
          pg.evaluate("[...document.querySelectorAll('#view-trips .leg')].every(r=>r.children[3].classList.contains('sprite-sm'))"))
    # Stats: Hangar
    # fixture: JAL A350, Republic E175, Fake Air Unknown. Unknown is left out of the lineup and hangar
    pg.evaluate("location.hash='hangar'"); pg.wait_for_selector("#view-hangar .bay")
    check("hangar page: one stand per known pair", pg.locator("#view-hangar .bay").count() == 2)
    check("hangar page: stand label and count", pg.locator("#view-hangar .bay .stand").first.inner_text() in ("A1", "B1", "C1")
          and "×1" in pg.locator("#view-hangar .bay .cnt").first.inner_text())
    check("hangar page: tab is current", pg.locator(".tabs a[data-view=hangar]").get_attribute("aria-current") == "page")
    check("no rides: Rail yard / Bus depot entries hidden", pg.evaluate("['railyard','busdepot'].every(v => document.querySelector('#dd-menu a[data-view=' + v + ']').hidden)"))
    sprites_loaded(pg, "#view-hangar img.sprite", 2)
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .lineup figure")
    check("stats: no hangar section, links to it", pg.locator("#view-stats .bay").count() == 0 and pg.locator("#view-stats a[href='#hangar']").count() == 1)
    check("lineup: runway under every plane", pg.locator(".lineup figure .rw").count() == 2)
    check("lineup: one plane per known type", pg.locator(".lineup figure").count() == 2)
    check("lineup: biggest first", "A350" in pg.locator(".lineup figcaption").first.inner_text())
    check("by type: Unknown row last, no sprite", pg.locator(".srow.unk").count() == 1 and pg.locator(".srow.unk img").count() == 0
          and "Unknown" in pg.locator(".srow:not(.al)").last.inner_text())
    check("by airline: one row per airline", pg.locator(".srow.al").count() == 3)
    check("tiles: 3 airlines", "3airlines" in pg.locator(".tiles").inner_text().replace("\n", "").replace(" ", "").lower())
    pg.click(".stat-sort button[data-v=miles]")
    check("sort by miles: JAL (longest leg) first", "Japan Airlines" in pg.locator(".srow.al .nm").first.inner_text()
          and pg.locator(".stat-sort button[data-v=miles]").get_attribute("aria-pressed") == "true")
    # Panel
    open_first_leg(pg)
    pg.wait_for_selector(".p-sprite img.sprite")
    sprites_loaded(pg, ".p-sprite img.sprite", 1)
    check("panel: sprite shown, no 3D model", pg.locator(".p-sprite .sky").count() == 1 and not pg.evaluate("window.__flightsDebug.model"))
    pg.wait_for_function("(() => { const i = document.querySelector('.p-sprite img.sprite'); return i && i.complete && i.style.getPropertyValue('--sprite-scale'); })()", timeout=20000)
    fit = pg.evaluate("(() => { const p = document.querySelector('.p-sprite'), i = p.querySelector('img.sprite'); return [parseFloat(i.style.getPropertyValue('--sprite-scale')), i.getBoundingClientRect().width, p.clientWidth]; })()")
    check("panel: sprite scaled >= 1 and fits the panel", fit[0] >= 1 and fit[1] <= fit[2], fit)
    pg.wait_for_function("window.__flightsDebug.sprites===1", timeout=10000)
    check("globe: one sprite flyer", True)
    # toggle off: 3D comes back
    pg.click("#z-pixel")
    check("off: no .p-sprite", pg.locator(".p-sprite").count() == 0)
    check("off: 3D model back", pg.evaluate("window.__flightsDebug.model"))
    check("off: no sprite flyer", pg.evaluate("window.__flightsDebug.sprites") == 0)
    pg.wait_for_function("window.__flightsDebug.flyer", timeout=10000)
    check("off: 3D flyer", True)
    pg.click("#z-pixel")
    pg.wait_for_selector(".p-sprite img.sprite")
    check("on again: sprite", pg.locator(".p-sprite img.sprite").count() == 1 and not pg.evaluate("window.__flightsDebug.model"))
    # leak check
    for _ in range(2):
        pg.click("#z-pixel"); pg.click("#z-pixel")
    pg.wait_for_timeout(500)
    base = pg.evaluate("[window.__flightsDebug.programs, window.__flightsDebug.textures]")
    for _ in range(10):
        pg.click("#z-pixel"); pg.wait_for_timeout(120)
    pg.wait_for_timeout(500)
    after = pg.evaluate("[window.__flightsDebug.programs, window.__flightsDebug.textures]")
    check("10 toggles: programs stable", after[0] == base[0], (base, after))
    check("10 toggles: textures stable", after[1] <= base[1] + 1, (base, after))
    pg.wait_for_timeout(400)
    check("no duplicate flyers", pg.evaluate("window.__flightsDebug.sprites") <= 1)
    check("no page errors", not errs, errs[:3])
    pg.close()

    # 3D mode unchanged
    pg, errs = new_page(b, "?pixel=0")
    check("3D: pixel class off", not pg.evaluate("document.body.classList.contains('pixel')"))
    open_first_leg(pg)
    pg.wait_for_function("window.__flightsDebug.model && window.__flightsDebug.flyer", timeout=15000)
    check("3D: model and flyer, no sprites", pg.locator(".p-sprite").count() == 0 and pg.evaluate("window.__flightsDebug.sprites") == 0)
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
    check("3D: no trips sprites", pg.locator("#view-trips img").count() == 0)
    pg.evaluate("location.hash='stats'"); pg.wait_for_selector("#view-stats .tile")
    check("3D: stats has the lineup", pg.locator(".lineup figure").count() == 2)
    pg.evaluate("location.hash='hangar'"); pg.wait_for_selector("#view-hangar .bay")
    check("3D: hangar page has 2 stands", pg.locator("#view-hangar .bay").count() == 2)
    check("3D: no page errors", not errs, errs[:3])
    pg.close()

    # phone: no horizontal scroll in pixel mode (needs Task 3 css to be meaningful)
    pg, errs = new_page(b, "?pixel=1", 390, 844)
    for h in ("trips", "stats", "hangar"):
        pg.evaluate(f"location.hash='{h}'"); pg.wait_for_timeout(600)
        check(f"phone {h}: no horizontal scroll", pg.evaluate(f"document.documentElement.scrollWidth<=innerWidth && document.querySelector('#view-{h}').scrollWidth<=innerWidth"))
    pg.close()
    b.close()

print("sprites:", USING)
sys.exit(1 if fails else 0)
