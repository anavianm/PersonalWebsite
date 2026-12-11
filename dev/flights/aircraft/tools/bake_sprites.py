"""Pre-render pixel sprites so the page can show them at once instead of drawing each in the browser.

Run on a machine with Playwright + Chromium (the PC):
    python bake_sprites.py <site dir with index.html> <keys.json from `build.py --missing-sprites`> <out.json>
Writes {"hash": ..., "sprites": {"type|airline": "data:image/png;base64,..."}}; merge it with
`build.py --merge-sprites <out.json>`.
"""
import functools, http.server, json, pathlib, sys, threading, time
from playwright.sync_api import sync_playwright

site, keys_file, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
job = json.loads(keys_file.read_text())
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(site)))
srv.RequestHandlerClass.log_message = lambda *a: None
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    # no --ignore-gpu-blocklist: under WSL it makes the first WebGL context stall for ~100 s
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    pg = b.new_page()
    pg.set_default_timeout(600000)
    pg.goto("http://127.0.0.1:%d/index.html" % srv.server_address[1])
    pg.wait_for_function("window.PlaneSprite && window.Plane")
    t = time.time()
    sprites = pg.evaluate("""async (keys) => {
      const out = {};
      for (const k of keys) {
        const i = k.indexOf('|'), r = await PlaneSprite.make(k.slice(0, i), k.slice(i + 1));
        out[k] = r.canvas.toDataURL('image/png');
      }
      return out;
    }""", job["keys"])
    b.close()
out.write_text(json.dumps({"hash": job["hash"], "sprites": sprites}, separators=(",", ":")))
print(f"baked {len(sprites)} sprites in {time.time() - t:.0f} s, {out.stat().st_size / 1e3:.0f} kB")
