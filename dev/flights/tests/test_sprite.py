"""Playwright test for aircraft/sprite.js. Run on the PC: /root/pwenv/bin/python tests/test_sprite.py
Builds a throwaway page (tests/_sprite_page.html) with three, AIRCRAFT, LIVERIES, plane.js and sprite.js inlined."""
import pathlib, sys
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
rd = lambda p: (ROOT / p).read_text()
page_html = ("<!doctype html><meta charset=utf-8><body><script>" + rd("vendor/three.min.js") + "</script><script>window.AIRCRAFT="
             + rd("aircraft/aircraft.json") + ";window.LIVERIES=" + rd("aircraft/liveries.json").replace("</", "<\\/")
             + ";</script><script>" + rd("aircraft/plane.js") + "</script><script>" + rd("aircraft/sprite.js") + "</script>")
fixture = HERE / "_sprite_page.html"
fixture.write_text(page_html)

JS = """async () => {
  const res = {};
  res.defined = typeof window.PlaneSprite === 'object' && !!PlaneSprite.get;
  const m = await PlaneSprite.make('Airbus A350-900', 'Japan Airlines');
  const cv = m.canvas, ctx = cv.getContext('2d'), w = cv.width, h = cv.height;
  res.w = m.w; res.h = m.h; res.cw = w; res.ch = h;
  const d = ctx.getImageData(0, 0, w, h).data, A = (x, y) => d[(y * w + x) * 4 + 3];
  res.corners = [A(0, 0), A(w - 1, 0), A(0, h - 1), A(w - 1, h - 1)];
  const colMid = x => { let s = 0, n = 0; for (let y = 0; y < h; y++) if (A(x, y)) { s += y; n++; } return n ? s / n : null; };
  let l = 0, r = w - 1; while (colMid(l) === null) l++; while (colMid(r) === null) r--;
  res.leftMid = colMid(l); res.rightMid = colMid(r);
  let sum = 0, n = 0;
  const cols2 = new Set();
  for (let y = 0; y < Math.floor(h * 0.4); y++) for (let x = 0; x < Math.floor(w * 0.15); x++) {
    const o = (y * w + x) * 4; if (!d[o + 3]) continue;
    cols2.add(d[o] + ',' + d[o + 1] + ',' + d[o + 2]); sum += (d[o] + d[o + 1] + d[o + 2]) / 3; n++;
  }
  res.finColors = cols2.size; res.finMean = n ? sum / n : 0;
  const a = await PlaneSprite.get('Airbus A350-900', 'Japan Airlines'), b = await PlaneSprite.get('Airbus A350-900', 'Japan Airlines');
  res.same = a === b;
  let threw = false, bad;
  try { bad = await PlaneSprite.get('Nonexistent', 'Nobody'); } catch (e) { threw = true; }
  res.badThrew = threw; res.badIsCanvas = !!bad && bad.tagName === 'CANVAS';
  res.png = cv.toDataURL('image/png');
  return res;
}"""

fails = []
def check(name, ok, info=""):
    print(("PASS " if ok else "FAIL ") + name + (" " + str(info) if info != "" else ""))
    if not ok: fails.append(name)

with sync_playwright() as p:
    b = p.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'])
    pg = b.new_page()
    pg.on('console', lambda m: print('CONSOLE', m.type, m.text) if m.type == 'error' else None)
    pg.on('pageerror', lambda e: print('PAGEERROR', e))
    pg.goto('file://' + str(fixture))
    r = pg.evaluate(JS)
    order = pg.evaluate("""async () => {
      const done = [], t = (k) => () => done.push(k);
      const a = PlaneSprite.get('Boeing 737-800', 'Japan Airlines').then(t('a'));
      const b = PlaneSprite.get('Boeing 787-9', 'Japan Airlines').then(t('b'));
      const c = PlaneSprite.get('Boeing 777-300ER', 'Japan Airlines').then(t('c'));
      const u = PlaneSprite.get('Boeing 777-300ER', 'Japan Airlines', true).then(t('u'));
      await Promise.all([a, b, c, u]);
      return done;
    }""")
    baked = pg.evaluate("""async () => {
      const c = document.createElement('canvas'); c.width = 30; c.height = 10; c.getContext('2d').fillRect(0, 0, 30, 10);
      window.SPRITE_CACHE = { 'Boeing 757-200|Delta': c.toDataURL(), 'Boeing 767-300ER|Delta': 'data:image/png;base64,broken' };
      const t = performance.now(), a = await PlaneSprite.get('Boeing 757-200', 'Delta'), dt = performance.now() - t;
      const bad = await PlaneSprite.get('Boeing 767-300ER', 'Delta');
      return { w: a.width, h: a.height, dt: dt, badW: bad.width };
    }""")
    b.close()

check("PlaneSprite defined", r['defined'])
if r['defined']:
    check("size 272x67", (r['w'], r['h'], r['cw'], r['ch']) == (272, 67, 272, 67), (r['w'], r['h']))
    check("corners transparent", r['corners'] == [0, 0, 0, 0], r['corners'])
    check("right end lower than left", r['rightMid'] > r['leftMid'], (r['leftMid'], r['rightMid']))
    check("fin >=3 colours, mean > 45", r['finColors'] >= 3 and r['finMean'] > 45, (r['finColors'], round(r['finMean'], 1)))
    check("get cached", r['same'])
    check("get bad pair resolves", (not r['badThrew']) and r['badIsCanvas'])
    check("urgent get jumps the queue", order.index("c") < order.index("b"), order)
    check("baked sprite used as is, fast", (baked["w"], baked["h"]) == (30, 10) and baked["dt"] < 200, baked)
    check("broken baked sprite falls back to rendering", baked["badW"] > 100, baked["badW"])
    import base64
    (HERE / "_sprite_out.png").write_bytes(base64.b64decode(r['png'].split(',')[1]))
fixture.unlink()
sys.exit(1 if fails else 0)
