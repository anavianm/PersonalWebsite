# Screenshot aircraft/preview.html with Playwright (software WebGL). Jobs: [[outfile, w, h, query], ...]
import sys, json, time
from playwright.sync_api import sync_playwright
# usage: shoot.py <preview-dir> '<json jobs>'
base = sys.argv[1].rstrip('/') + '/'
jobs = json.loads(sys.argv[2])
errs = []
with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    for out, w, h, q in jobs:
        pg = b.new_page(viewport={'width': w, 'height': h})
        pg.on('console', lambda m, o=out: errs.append(o + ' ' + m.type + ': ' + m.text[:200]) if m.type in ('error', 'warning') and 'deprecated' not in m.text else None)
        pg.on('pageerror', lambda e, o=out: errs.append(o + ' pageerror: ' + str(e)))
        for attempt in range(3):
            try:
                pg.goto('file://' + base + 'aircraft/preview.html?' + q, timeout=60000)
                break
            except Exception as e:
                print('retry', out, e.__class__.__name__)
        pg.wait_for_function('window.__frames > 3', timeout=120000)
        time.sleep(0.4)
        pg.screenshot(path=base + out)
        print('shot', out)
        if out == jobs[-1][0]:
            info = pg.evaluate('''() => Plane.types().concat(['Unknown','Foo 123','',null]).map(n => {
                const g = Plane.build(n, '#c8102e'); const s = new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3());
                return [String(n), g.userData.type, g.userData.triangles, +s.x.toFixed(1), +s.y.toFixed(1), +s.z.toFixed(1)]; })''')
            for r in info: print(r)
        pg.close()
    b.close()
print('CONSOLE:', json.dumps(errs))
