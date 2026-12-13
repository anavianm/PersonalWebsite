"""Seat maps test for app.js + seats/seatmap.js. Run on the PC:  /root/pwenv/bin/python tests/test_seats.py
Builds the page, serves it with the FAKE fixture data.json plus made-up seats (no real flight data), and checks the
hangar plane card's seat maps, the leg panel seat strip, and that bad seat values are dropped."""
import json, pathlib, sys, tempfile, threading, functools, http.server
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

fx = json.loads((HERE / "fixture_data.json").read_text())
jal = next(l for l in fx["legs"] if l["airline"] == "Japan Airlines")
rep = next(l for l in fx["legs"] if l["airline"] != "Japan Airlines" and l["aircraft"] != "Unknown")
jal.update(seat="12A", seat_conf="confirmed", cabin="Y")
rep.update(seat='<img src=x onerror="window.__xss=1">', seat_conf="confirmed")  # must be dropped by clean()
SM = json.loads((HERE.parent / "seats" / "seatmaps.json").read_text())
assert f"{jal['airline']}|{jal['aircraft']}" in SM["use"], "seatmaps.json has no JAL A350-900 layout"

SITE = pathlib.Path(tempfile.mkdtemp())
(SITE / "index.html").write_text(build.build_page())
(SITE / "data.json").write_text(json.dumps(fx))
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(SITE))
H.func.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = "http://127.0.0.1:%d/index.html" % srv.server_address[1]
fails = []


def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + str(info) if info else ""))
    if not ok:
        fails.append(name)


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    w = b.new_page(); w.set_default_timeout(240000)  # warm up the first WebGL context (slow under SwiftShader in WSL)
    w.evaluate("!!document.createElement('canvas').getContext('webgl2')"); w.close()
    pg = b.new_page(viewport={"width": 1280, "height": 800})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.on("console", lambda m: errs.append(m.text[:200]) if m.type == "error" else None)
    pg.goto(URL + "#seats", timeout=90000)  # the old Seat maps page now redirects to the hangar
    pg.wait_for_selector("#view-hangar .bay", timeout=60000)
    check("old #seats -> hangar", pg.evaluate("location.hash") in ("#hangar", "#seats") and pg.locator("#view-hangar").is_visible())
    check("no Seat maps dropdown item", pg.locator("#dd-menu a[data-view=seats]").count() == 0)
    # the JAL A350 bay opens a card with its seat map
    bays = pg.locator("#view-hangar .bay.clicky")
    for i in range(bays.count()):
        if "Japan Airlines" in bays.nth(i).inner_text():
            bays.nth(i).click(); break
    pg.wait_for_selector("dialog.card[open] .seat-strip", timeout=10000)
    check("card: one seat map (only JAL A350 has a layout)", pg.locator(".card .seat-strip").count() == 1, pg.locator(".card .seat-strip").count())
    check("card: specs shown", "Wingspan" in pg.locator("dialog.card").inner_text())
    check("card: canvas drawn nose-right", pg.evaluate("[...document.querySelectorAll('.card .seat-strip canvas')].every(c=>c.width>c.height&&c.height>20)"))
    check("card: my seat listed", "12A" in pg.locator(".card .seat-legs").first.inner_text())
    orange = pg.evaluate("""() => { const c = [...document.querySelectorAll('.card .seat-strip canvas')]; let n = 0;
      c.forEach(cv => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
        for (let i = 0; i < d.length; i += 4) if (d[i] === 255 && d[i+1] === 122 && d[i+2] === 26) n++; }); return n; }""")
    check("card: my seat highlighted", orange > 0, orange)
    pg.keyboard.press("Escape")
    check("card: Escape closes", pg.evaluate("!document.querySelector('dialog.card').open"))
    check("bad seat dropped", pg.evaluate("""!window.__xss && !document.querySelector('img[src="x"]') && !(document.querySelector('#view-hangar').innerHTML + document.querySelector('dialog.card').innerHTML).includes('onerror')"""))
    # leg panel: seat section + nose-right strip
    pg.evaluate("location.hash='trips'"); pg.wait_for_selector("#view-trips .leg")
    rows = pg.locator("#view-trips .leg")
    for i in range(rows.count()):
        if jal["flight"] in rows.nth(i).inner_text():
            rows.nth(i).click(); break
    pg.wait_for_function("!document.querySelector('#panel').hidden")
    check("panel: seat shown", "12A" in pg.locator("#p-body").inner_text())
    check("panel: seat strip is nose-right", pg.evaluate("(()=>{const c=document.querySelector('#p-seatmap canvas');return !!c&&c.width>c.height})()"))
    pg.click("#p-seat-link")
    check("panel link opens the plane card", pg.evaluate("document.querySelector('dialog.card').open") and pg.locator(".card .seat-strip").count() == 1)
    check("no page errors", not errs, errs[:3])
    b.close()
srv.shutdown()
print("FAILED: " + ", ".join(fails) if fails else "ALL PASS")
sys.exit(1 if fails else 0)
