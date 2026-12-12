# Screenshot preview.html (Playwright). usage: render.py <dir> <json> <out.png> [only] [mine] [scale] [dark]
import sys, http.server, threading, functools
from playwright.sync_api import sync_playwright
d, js, out = sys.argv[1:4]; a = sys.argv[4:] + [''] * 4
only, mine, s, dark = a[0], a[1], a[2] or '3', a[3]
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=d)
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
h = functools.partial(Q, directory=d)
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1800, 'height': 900})
    pg.on('pageerror', lambda e: print('pageerror', e))
    pg.goto(f'http://127.0.0.1:{srv.server_address[1]}/preview.html?f={js}&only={only}&mine={mine}&s={s}&dark={dark}')
    pg.on("console", lambda m: print("console", m.text))
    for _ in range(100):
        if pg.title() == 'done': break
        pg.wait_for_timeout(200)
    else: print('TIMEOUT', pg.evaluate("document.body.innerText.slice(0,500)"))
    pg.screenshot(path=out, full_page=True)
    print(pg.evaluate("[...document.querySelectorAll('figcaption')].map(f => f.innerText.replace(/\\n/g, ' ')).join('\\n')"))
    b.close()
srv.shutdown()
