"""Playwright test for trains/trainsprite.js. Run on the PC: /root/pwenv/bin/python tests/test_trainsprite.py
Serves dev/flights over a local http.server thread with a tiny test page that loads trains/trainsprite.js."""
import functools, http.server, pathlib, sys, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
PAGE = b"<!doctype html><meta charset=utf-8><body><script src='/trains/trainsprite.js'></script>"
EXPECTED = ["Shinkansen N700", "Shinkansen E7", "Amtrak Northeast Regional", "NJ Transit Multilevel", "LIRR M7",
            "Heathrow Express Class 387", "Greyhound coach", "FlixBus coach", "CoachRun coach", "Coach bus", "Highway bus (Nishitetsu)",
            "Train", "Bus",
            "Fukuoka Subway 3000 series", "Fukuoka Subway 3000A series", "Nishitetsu 7000 series", "Fukuoka Subway 1000N series", "Fukuoka Subway 2000N series", "Fukuoka Subway 4000 series", "JR Kyushu 303 series", "JR Kyushu 305 series", "JR Kyushu 103-1500 series", "Nishitetsu 600 series", "Nishitetsu 7050 series", "Nishitetsu 313 series", "Nishitetsu 5000 series", "Nishitetsu 6000 series", "Nishitetsu 3000 series", "Nishitetsu 9000 series", "Nishitetsu 8000 series Tabito", "Nishitetsu 3000 series Tabito",
            "NYC Subway R62", "NYC Subway R62A", "NYC Subway R142", "NYC Subway R142A", "NYC Subway R188",
            "NYC Subway R26", "NYC Subway R28", "NYC Subway R29", "NYC Subway R33", "NYC Subway R33S", "NYC Subway R36",
            "NYC Subway R32", "NYC Subway R38", "NYC Subway R40", "NYC Subway R40M", "NYC Subway R42", "NYC Subway R44", "Staten Island Railway R44", "NYC Subway R110B",
            "NYC Subway R46", "NYC Subway R68", "NYC Subway R68A", "NYC Subway R143", "NYC Subway R160", "NYC Subway R179", "NYC Subway R211", "NYC Subway R211T", "Staten Island Railway R211S"]
OVERHEAD = {"Shinkansen N700", "Shinkansen E7", "Amtrak Northeast Regional", "NJ Transit Multilevel",
            "Heathrow Express Class 387", "Train",
            "Fukuoka Subway 3000 series", "Fukuoka Subway 3000A series", "Nishitetsu 7000 series", "Fukuoka Subway 1000N series", "Fukuoka Subway 2000N series", "Fukuoka Subway 4000 series", "JR Kyushu 303 series", "JR Kyushu 305 series", "JR Kyushu 103-1500 series", "Nishitetsu 600 series", "Nishitetsu 7050 series", "Nishitetsu 313 series", "Nishitetsu 5000 series", "Nishitetsu 6000 series", "Nishitetsu 3000 series", "Nishitetsu 9000 series", "Nishitetsu 8000 series Tabito", "Nishitetsu 3000 series Tabito"}
PANTO = OVERHEAD - {"NJ Transit Multilevel"}  # vehicles that draw a raised pantograph
CAR_M = {"Shinkansen N700": 27.35 + 25, "Shinkansen E7": 26.25 + 25, "Amtrak Northeast Regional": 20.4 + 26,
         "NJ Transit Multilevel": 25.9 * 2, "LIRR M7": 25.9 * 2, "Heathrow Express Class 387": 20.3 + 20.4, "Train": 40,
         "Fukuoka Subway 3000 series": 16.5 + 16.75, "Fukuoka Subway 3000A series": 16.5 + 16.75, "Nishitetsu 7000 series": 19.5 * 2,
         "Fukuoka Subway 1000N series": 20.5 + 20, "Fukuoka Subway 2000N series": 20.5 + 20, "Fukuoka Subway 4000 series": 20.435 + 20,
         "JR Kyushu 303 series": 20.25 + 20, "JR Kyushu 305 series": 20.25 + 20, "JR Kyushu 103-1500 series": 20 + 20,
         "Nishitetsu 600 series": 19 * 2, "Nishitetsu 7050 series": 19.5 * 2, "Nishitetsu 313 series": 18 * 2,
         "Nishitetsu 5000 series": 19.5 * 2, "Nishitetsu 6000 series": 19.5 * 2, "Nishitetsu 3000 series": 19.5 * 2,
         "Nishitetsu 9000 series": 19.5 * 2, "Nishitetsu 8000 series Tabito": 19.7 + 19.5, "Nishitetsu 3000 series Tabito": 19.5 * 2,
         "NYC Subway R62": 15.65 * 2, "NYC Subway R62A": 15.65 * 2, "NYC Subway R142": 15.65 * 2, "NYC Subway R142A": 15.65 * 2, "NYC Subway R188": 15.65 * 2,
         "NYC Subway R26": 15.54 * 2, "NYC Subway R28": 15.54 * 2, "NYC Subway R29": 15.54 * 2, "NYC Subway R33": 15.54 * 2, "NYC Subway R33S": 15.54 * 2, "NYC Subway R36": 15.54 * 2,
         "NYC Subway R32": 18.4 * 2, "NYC Subway R38": 18.35 * 2, "NYC Subway R40": 18.35 * 2, "NYC Subway R40M": 18.35 * 2, "NYC Subway R42": 18.35 * 2, "NYC Subway R44": 22.8 * 2, "Staten Island Railway R44": 22.8 * 2, "NYC Subway R110B": 20.4 * 2,
         "NYC Subway R46": 22.86 * 2, "NYC Subway R68": 22.86 * 2, "NYC Subway R68A": 22.86 * 2, "NYC Subway R143": 18.44 * 2, "NYC Subway R160": 18.44 * 2, "NYC Subway R179": 18.44 * 2, "NYC Subway R211": 18.44 * 2, "NYC Subway R211T": 18.44 * 2, "Staten Island Railway R211S": 18.44 * 2}
# Boston MBTA: Red/Orange third rail; Blue third rail + overhead (pantograph north of Airport); Green overhead
EXPECTED += ['MBTA Red Line 01500/01600', 'MBTA Red Line 01700', 'MBTA Red Line 01800', 'MBTA Red Line 01900', 'MBTA Orange Line 01200', 'MBTA Orange Line 01400', 'MBTA Blue Line 0600', 'MBTA Blue Line 0700', 'MBTA Green Line Type 7', 'MBTA Green Line Type 8', 'MBTA Green Line Type 9']
OVERHEAD |= {"MBTA Blue Line 0600", "MBTA Blue Line 0700", "MBTA Green Line Type 7", "MBTA Green Line Type 8", "MBTA Green Line Type 9"}
PANTO = OVERHEAD - {"NJ Transit Multilevel"}
CAR_M.update({"MBTA Red Line 01500/01600": 21.18 * 2, "MBTA Red Line 01700": 21.18 * 2, "MBTA Red Line 01800": 21.18 * 2,
              "MBTA Red Line 01900": 21.28 * 2, "MBTA Orange Line 01200": 19.81 * 2, "MBTA Orange Line 01400": 19.81 * 2,
              "MBTA Blue Line 0600": 14.88 * 2, "MBTA Blue Line 0700": 14.63 * 2, "MBTA Green Line Type 7": 22.555 * 2,
              "MBTA Green Line Type 8": 22.555 * 2, "MBTA Green Line Type 9": 21.946 * 2})
BUSES = {"Greyhound coach", "FlixBus coach", "CoachRun coach", "Coach bus", "Highway bus (Nishitetsu)", "Bus"}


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
  const pixels = async (u) => {
    const im = await decode(u), w = im.width, h = im.height, cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(im, 0, 0);
    return { w, h, d: ctx.getImageData(0, 0, w, h).data };
  };
  for (const n of out.names) {
    const u = TrainSprite.url(n), r = { prefix: u.slice(0, 22), same: TrainSprite.url(n) === u, kind: TrainSprite.kind(n), colors: TrainSprite.colors(n) };
    const { w, h, d } = await pixels(u), A = (x, y) => d[(y * w + x) * 4 + 3];
    r.w = w; r.h = h; r.corners = [A(0, 0), A(w - 1, 0), A(0, h - 1), A(w - 1, h - 1)];
    let op = 0, partial = 0; const cols = new Set();
    for (let i = 0; i < w * h; i++) {
      const a = d[i * 4 + 3]; if (a && a < 255) partial++;
      if (a) { op++; cols.add(d[i * 4] + ',' + d[i * 4 + 1] + ',' + d[i * 4 + 2]); }
    }
    r.ratio = op / (w * h); r.ncol = cols.size; r.partial = partial;
    let rc = -1; for (let x = w - 1; x >= 0 && rc < 0; x--) for (let y = 0; y < h; y++) if (A(x, y)) { rc = x; break; }
    r.rightCol = rc;
    r.png = u;
    r.overhead = TrainSprite.overhead(n); r.wireY = TrainSprite.wireY(n);
    const uw = TrainSprite.url(n, { wires: true });
    r.wiresSame = uw === u; r.wiresCached = TrainSprite.url(n, { wires: true }) === uw;
    if (r.overhead) {
      const y = r.wireY; let row = 0, above = 0;
      for (let x = 0; x < w; x++) { if (A(x, y)) row++; for (let j = 0; j < y; j++) if (A(x, j)) above++; }
      r.headPx = row; r.abovePx = above;              // pantograph heads on the wire row, nothing above it
      const q = await pixels(uw); let full = 0, diff = 0;
      for (let x = 0; x < q.w; x++) if (q.d[(y * q.w + x) * 4 + 3] === 255) full++;
      for (let i = 0; i < q.w * q.h; i++) if (i < y * q.w || i >= (y + 1) * q.w) { for (let k = 0; k < 4; k++) if (q.d[i * 4 + k] !== d[i * 4 + k]) { diff++; break; } }
      r.wireFull = full === q.w && q.w === w && q.h === h; r.wireOnlyRow = diff === 0;
      const cols = new Set(); for (let i = 0; i < q.w * q.h; i++) if (q.d[i * 4 + 3]) cols.add(q.d[i * 4] + ',' + q.d[i * 4 + 1] + ',' + q.d[i * 4 + 2]);
      r.wireNcol = cols.size;
    }
    out.v[n] = r;
  }
  out.unkTrain = TrainSprite.url('Some Unknown Express') === TrainSprite.url('Train');
  out.unkBus = TrainSprite.url('Night Coach 99') === TrainSprite.url('Bus') && TrainSprite.url('city BUS') === TrainSprite.url('Bus');
  out.unkKind = [TrainSprite.kind('Some Unknown Express'), TrainSprite.kind('Airport coach'), TrainSprite.kind('Shuttle bus')];
  out.unkOverhead = [TrainSprite.overhead('Some Unknown Express'), TrainSprite.overhead('Night Coach 99')];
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
    check(t + "overhead()", v["overhead"] == (n in OVERHEAD), v["overhead"])
    if n in CAR_M:
        exp = round(CAR_M[n] * 4) + 6  # two full cars at 4 px/m + gangway stub, gap and margins/outline
        check(t + "two full cars long", abs(v["w"] - exp) <= 2, (v["w"], exp))
    if v["overhead"]:
        check(t + "wireY is an int inside the sprite", isinstance(v["wireY"], int) and 0 < v["wireY"] < v["h"], v["wireY"])
        if n in PANTO:
            check(t + "pantograph head reaches the wire row", v["headPx"] >= 5, v["headPx"])
        check(t + "nothing above the wire row", v["abovePx"] == 0, v["abovePx"])
        check(t + "wires variant: full-width wire at wireY only", v["wireFull"] and v["wireOnlyRow"] and not v["wiresSame"] and v["wiresCached"])
        check(t + "wires variant <= 16 colours", v["wireNcol"] <= 16, v["wireNcol"])
    else:
        check(t + "no wire: wireY null, wires variant = plain", v["wireY"] is None and v["wiresSame"], v["wireY"])
wys = {v["wireY"] for v in r["v"].values() if v["overhead"]}
check("same wireY for every overhead train", len(wys) == 1, wys)
cr = r["v"].get("CoachRun coach", {})
check("CoachRun: bus, not overhead, blue/orange colours", cr.get("kind") == "bus" and cr.get("overhead") is False
      and cr.get("colors") == {"primary": "#2f80c8", "secondary": "#f28c1e"}, cr.get("colors"))
check("CoachRun: own sprite, not the generic bus", cr.get("png") != r["v"]["Bus"].get("png") and cr.get("w") == 59, cr.get("w"))
check("unknown train name -> generic train", r["unkTrain"])
check("unknown names: overhead() true for trains, false for buses", r["unkOverhead"] == [True, False], r["unkOverhead"])
check("unknown bus/coach name -> generic bus", r["unkBus"])
check("unknown names get the right kind", r["unkKind"] == ["train", "bus", "bus"], r["unkKind"])
check("empty name -> generic train", r["empty"])
print("%d checks failed" % len(fails) if fails else "all passed")
sys.exit(1 if fails else 0)
