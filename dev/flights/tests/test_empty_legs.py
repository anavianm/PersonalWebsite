"""app.js with zero legs (a friend deleted every leg mid-session) must not throw. Run on the PC:  /root/pwenv/bin/python tests/test_empty_legs.py
Serves the normal shell + data.json with empty arrays; fails on any page error / console error / visible #fatal."""
import functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

SITE = pathlib.Path(tempfile.mkdtemp())
(SITE / "index.html").write_text(build.build_page())
(SITE / "data.json").write_text(json.dumps({"legs": [], "trips": [], "airports": {}, "rides": [], "stations": {}, "paths": {}}))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/index.html" % srv.server_address[1]

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    b.new_page().goto(BASE, timeout=180000)  # warm-up: the first frame in WSL Chromium is slow
    pg = b.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)[:300]))
    pg.on("console", lambda m: errs.append(m.text[:300]) if m.type == "error" else None)
    pg.goto(BASE, timeout=180000)
    pg.wait_for_function("document.querySelector('#totals b')", timeout=120000)
    pg.wait_for_timeout(2000)
    fatal = pg.evaluate("(() => { const f = document.querySelector('#fatal'); return f && !f.hidden ? f.textContent : '' })()")
    b.close()
print("errors:", errs, "fatal:", fatal)
sys.exit(1 if errs or fatal else 0)
