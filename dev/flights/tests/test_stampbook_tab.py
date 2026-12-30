"""Stamp book tab. Run on the PC:  /root/pwenv/bin/python tests/test_stampbook_tab.py <built index.html> <data.json> [out folder]
The stamp book itself is a separate page; here it is a stand-in."""
import http.server, os, pathlib, sys, threading
for v in ("DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"):
    os.environ.pop(v, None)
from playwright.sync_api import sync_playwright

HTML, DATA = (pathlib.Path(a).read_bytes() for a in sys.argv[1:3])
BOOK = pathlib.Path(sys.argv[4]) if len(sys.argv) > 4 else None
hits, fails = [], []


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        p, k = self.path.split("?")[0], "text/html; charset=utf-8"
        if p.startswith("/stampbook/"):
            hits.append(p); f = BOOK and BOOK / (p[11:] or "index.html")
            b = f.read_bytes() if f and f.is_file() else b"<p>book</p>"
            k = {"js": "text/javascript", "json": "application/json", "webp": "image/webp", "png": "image/png"}.get(p.split(".")[-1], k)
        elif p.endswith("data.json"): b, k = DATA, "application/json"
        elif p in ("/", "/s/tok/"): b = HTML
        else: self.send_error(404); return
        self.send_response(200); self.send_header("Content-Type", k); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)


def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  {info}"))
    if not ok: fails.append(name)


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
U = f"http://127.0.0.1:{srv.server_address[1]}/"
with sync_playwright() as p:
    b = p.chromium.launch()
    # the stamp book is private: no tab, and no way in by its address, in a browser that has not been in it
    q = b.new_page(); q.goto(U + "#stampbook"); q.wait_for_timeout(2000); check("a visitor has no stamp book tab", not q.is_visible("#tab-stampbook") and not q.is_visible("#view-stampbook") and hits == [], hits); q.close()
    OWN = "localStorage.getItem('stampbook-trips')||localStorage.setItem('stampbook-trips','[]')"
    for nm, w, h in (("m", 390, 780), ("d", 1280, 800)):
        q = b.new_page(viewport={"width": w, "height": h}); q.add_init_script(OWN); q.on("pageerror", lambda e: check("no page errors", False, e)); hits.clear()
        q.goto(U); q.wait_for_timeout(2500); check(f"{nm}: the book is not loaded before its tab is opened", hits == [], hits)
        q.click("#tab-stampbook"); q.wait_for_timeout(2500); check(f"{nm}: then it is", "/stampbook/" in hits)
        r = q.evaluate("()=>{const f=document.querySelector('#view-stampbook iframe').getBoundingClientRect(),bar=document.querySelector('header.bar').getBoundingClientRect(),t=document.querySelector('.tabs').getBoundingClientRect();return[f.top-bar.bottom,innerWidth<900?t.top-f.bottom:0,f.width,innerWidth,document.querySelector('.tabs').scrollWidth<=innerWidth]}")
        check(f"{nm}: it fills the room between the bars", -2 <= r[0] <= 2 and -2 <= r[1] <= 2 and r[2] == r[3] and r[4], r)
        if len(sys.argv) > 3: q.screenshot(path=f"{sys.argv[3]}/tab-{nm}.png")
        q.evaluate("document.querySelector('#view-stampbook iframe').contentWindow.mark=1"); q.click('.tabs a[data-view="trips"]'); q.wait_for_timeout(300); check(f"{nm}: other tabs hide it", not q.is_visible("#view-stampbook")); q.click("#tab-stampbook"); q.wait_for_timeout(300)
        check(f"{nm}: and it is as it was on coming back", q.evaluate("document.querySelector('#view-stampbook iframe').contentWindow.mark") == 1); q.close()
    # a flight shows the stamp of the city it went to, which opens the passport there; a trip with a stamp book links to it
    for nm, w, h in (("m", 390, 780), ("d", 1280, 800)):
        c = b.new_context(viewport={"width": w, "height": h}); q = c.new_page(); q.set_default_timeout(20000); q.on("pageerror", lambda e: check("no page errors", False, e)); q.goto(U + "#trips"); q.wait_for_selector(".trip .leg")
        check(f"{nm}: no links without stamp books", q.locator(".book-link").count() == 0); name = q.inner_text(".trip:has(.leg) h3")
        q.evaluate("n=>localStorage.setItem('stampbook-trips',JSON.stringify([n,'<b>not a trip']))", name); q.reload(); q.wait_for_selector(".trip .leg"); check(f"{nm}: only the trip with a book has a link", q.locator(".book-link").count() == 1)
        q.click(".trip .leg >> nth=0"); q.wait_for_selector(".p-stamp"); city = q.inner_text(".p-stamp b"); box = q.locator(".p-stamp").bounding_box(); check(f"{nm}: the flight has its stamp and its trip's book", bool(city) and box["height"] >= 44 and q.locator(".panel .book-link").count() == 1, (city, box))
        if len(sys.argv) > 3: q.locator(".p-stamp").scroll_into_view_if_needed(); q.wait_for_timeout(400); q.screenshot(path=f"{sys.argv[3]}/panel-{nm}.png")
        svg = q.evaluate("document.querySelector('.p-stamp svg').outerHTML"); q.click(".p-stamp"); q.wait_for_timeout(500); check(f"{nm}: the stamp opens the passport at that city", q.evaluate("location.hash") == "#passport" and q.locator(".pp-book .pp-stamp.mark").get_attribute("data-city") == city and q.evaluate("document.activeElement.dataset.city") == city)
        check(f"{nm}: and it is the same stamp", q.evaluate("document.querySelector('.pp-book .pp-stamp.mark svg').outerHTML") == svg)
        if len(sys.argv) > 3: q.screenshot(path=f"{sys.argv[3]}/passport-{nm}.png")
        q.click('.tabs a[data-view="trips"]'); q.wait_for_selector(".trip .book-link")
        if len(sys.argv) > 3: q.screenshot(path=f"{sys.argv[3]}/trips-{nm}.png")
        q.click(".trip .book-link"); q.wait_for_timeout(1500); F = "decodeURIComponent(document.querySelector('#view-stampbook iframe').contentWindow.location.hash)"
        check(f"{nm}: the trip opens its book", q.is_visible("#view-stampbook") and (BOOK or q.evaluate(F) == "#trip=" + name), q.evaluate(F))
        q.evaluate("document.querySelector('#view-stampbook iframe').contentWindow.mark=1;document.querySelector('#view-stampbook iframe').contentWindow.location.replace('/stampbook/#')"); q.click('.tabs a[data-view="trips"]'); q.click(".trip .book-link"); q.wait_for_timeout(500)
        check(f"{nm}: also when the stamp book was open already, without loading it again", q.evaluate("document.querySelector('#view-stampbook iframe').contentWindow.mark") == 1 and (BOOK or q.evaluate(F) == "#trip=" + name)); c.close()
    # full page: the site's own bars go away with it, and come back on leaving the tab
    q = b.new_page(viewport={"width": 390, "height": 780}); q.add_init_script(OWN); q.goto(U + "#stampbook"); q.wait_for_selector("#view-stampbook iframe"); q.wait_for_timeout(800); q.evaluate("document.querySelector('#view-stampbook iframe').contentWindow.parent.document.body.classList.toggle('book-full',true)")
    r = q.evaluate("(()=>{const r=document.querySelector('#view-stampbook iframe').getBoundingClientRect();return[r.x,r.y,r.width,r.height]})()"); check("full page covers the whole screen", r == [0, 0, 390, 780] and not q.is_visible("header.bar") and not q.is_visible(".tabs"), r)
    q.evaluate("location.hash='trips'"); q.wait_for_timeout(400); check("leaving the tab brings the bars back", q.is_visible(".tabs")); q.close()
    hits.clear(); q = b.new_page(); q.add_init_script(OWN); q.goto(U + "s/tok/#stampbook"); q.wait_for_timeout(2000); check("a shared link has no stamp book", not q.is_visible("#tab-stampbook") and hits == [], hits); b.close()
sys.exit(bool(fails))
