"""Playwright test for trains/trainsprite.js. Run on the PC: /root/pwenv/bin/python tests/test_trainsprite.py
Serves dev/flights over a local http.server thread with a tiny test page that loads trains/trainsprite.js."""
import functools, http.server, pathlib, sys, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
PAGE = b"<!doctype html><meta charset=utf-8><body><script src='/trains/trainsprite.js'></script>"
EXPECTED = ["Shinkansen N700", "Shinkansen E7", "Amtrak Northeast Regional", "NJ Transit Multilevel", "LIRR M7",
            "Heathrow Express Class 387", "Greyhound coach", "FlixBus coach", "Coach bus", "Highway bus (Nishitetsu)",
            "Train", "Bus"]
BUSES = {"Greyhound coach", "FlixBus coach", "Coach bus", "Highway bus (Nishitetsu)", "Bus"}


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?")[0] == "/":
            self.send_response(200); self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(PAGE)))
            self.end_headers(); self.wfile.write(PAGE)
        else:
            super().do_GET()

    def log_message(self, *a):
        pass


JS = """async () => {
  const decode = (u) => new Promise((ok, bad) => { const im = new Image(); im.onload = () => ok(im); im.onerror = bad; im.src = u; });
  const out = { defined: typeof window.TrainSprite === 'object', names: TrainSprite.list(), v: {} };
  for (const n of out.names) {
    const u = TrainSprite.url(n), r = { prefix: u.slice(0, 22), same: TrainSprite.url(n) === u, kind: TrainSprite.kind(n), colors: TrainSprite.colors(n) };
    const im = await decode(u), w = im.width, h = im.height, cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(im, 0, 0);
    const d = ctx.getImageData(0, 0, w, h).data, A = (x, y) => d[(y * w + x) * 4 + 3];
    r.w = w; r.h = h; r.corners = [A(0, 0), A(w - 1, 0), A(0, h - 1), A(w - 1, h - 1)];
    let op = 0, partial = 0; const cols = new Set();
    for (let i = 0; i < w * h; i++) {
      const a = d[i * 4 + 3]; if (a && a < 255) partial++;
      if (a) { op++; cols.add(d[i * 4] + ',' + d[i * 4 + 1] + ',' + d[i * 4 + 2]); }
    }
    r.ratio = op / (w * h); r.ncol = cols.size; r.partial = partial;
    let rc = -1; for (let x = w - 1; x >= 0 && rc < 0; x--) for (let y = 0; y < h; y++) if (A(x, y)) { rc = x; break; }
    r.rightCol = rc;
    out.v[n] = r;
  }
  out.unkTrain = TrainSprite.url('Some Unknown Express') === TrainSprite.url('Train');
  out.unkBus = TrainSprite.url('Night Coach 99') === TrainSprite.url('Bus') && TrainSprite.url('city BUS') === TrainSprite.url('Bus');
  out.unkKind = [TrainSprite.kind('Some Unknown Express'), TrainSprite.kind('Airport coach'), TrainSprite.kind('Shuttle bus')];
  out.empty = TrainSprite.url('') === TrainSprite.url('Train') && TrainSprite.url(undefined) === TrainSprite.url('Train');
  return out;
}"""

fails = []
def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + str(info) if info != "" else ""))
    if not ok: fails.append(name)

srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    pg = b.new_page()
    pg.set_default_timeout(300000)  # the first 2D canvas can take a long time to come up under SwiftShader
    pg.on("console", lambda m: print("CONSOLE", m.type, m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: print("PAGEERROR", e))
    pg.goto("http://127.0.0.1:%d/" % srv.server_address[1], wait_until="domcontentloaded")
    r = pg.evaluate(JS)
    b.close()
srv.shutdown()

check("TrainSprite defined", r["defined"])
check("list() has every vehicle", sorted(r["names"]) == sorted(EXPECTED), r["names"])
hexre = __import__("re").compile(r"^#[0-9a-fA-F]{6}$")
for n, v in r["v"].items():
    t = n + ": "
    check(t + "PNG data URL", v["prefix"] == "data:image/png;base64,", v["prefix"])
    check(t + "cached", v["same"])
    check(t + "corners transparent", v["corners"] == [0, 0, 0, 0], v["corners"])
    check(t + "opaque ratio 0.2-0.85", 0.2 <= v["ratio"] <= 0.85, round(v["ratio"], 3))
    check(t + "no partial alpha", v["partial"] == 0, v["partial"])
    check(t + "wider than tall", v["w"] > v["h"], (v["w"], v["h"]))
    check(t + "front reaches the right edge (inside the 1 px margin)", v["rightCol"] == v["w"] - 2, (v["rightCol"], v["w"]))
    check(t + "<= 16 colours", v["ncol"] <= 16, v["ncol"])
    check(t + "kind", v["kind"] == ("bus" if n in BUSES else "train"), v["kind"])
    check(t + "colors hex", bool(hexre.match(v["colors"]["primary"])) and bool(hexre.match(v["colors"]["secondary"])), v["colors"])
check("unknown train name -> generic train", r["unkTrain"])
check("unknown bus/coach name -> generic bus", r["unkBus"])
check("unknown names get the right kind", r["unkKind"] == ["train", "bus", "bus"], r["unkKind"])
check("empty name -> generic train", r["empty"])
print("%d checks failed" % len(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
