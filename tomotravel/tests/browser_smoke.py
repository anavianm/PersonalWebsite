#!/usr/bin/env python3
"""Real-browser smoke test (Playwright, Chromium), run by hand on the PC, not by cargo.

Flow: invite link -> create account -> land logged in -> add a leg via the /data form -> open `/` (the REAL
shell from `build.py --public`) -> Log out from its header bar -> session gone (cookie cleared, old token dead
on the server) -> log in again -> leg is there. Real form POSTs, so this catches Origin / Referrer-Policy /
cookie problems that the in-process router tests cannot (a `no-referrer` meta in the shell made the logout
POST send `Origin: null` -> 404).

Usage: python browser_smoke.py path/to/tomotravel [port] [path/to/dev/flights/build.py]
  build.py defaults to ../../dev/flights/build.py next to this file (needs the whole dev/flights tree).
"""
import os
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

BIN = os.path.abspath(sys.argv[1])
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 18731
BUILD = os.path.abspath(sys.argv[3]) if len(sys.argv) > 3 else os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "..", "..", "dev", "flights", "build.py")
COOKIE = "__Host-tt_session"
BASE = f"http://127.0.0.1:{PORT}"
USER, PW = "smoke", "smoke-password-123"


def step(msg):
    print(f"ok: {msg}", flush=True)


def main():
    tmp = tempfile.mkdtemp(prefix="tt-smoke-")
    db, shell = os.path.join(tmp, "t.db"), os.path.join(tmp, "shell.html")
    subprocess.check_call([sys.executable, BUILD, "--public", shell])
    html = open(shell).read()
    assert html.count("<!--TT_HEADER-->") == 1, "shell has no TT_HEADER marker"
    step("shell built by build.py --public, referrer meta: "
         + ("same-origin" if '<meta name="referrer" content="same-origin">' in html else "NOT same-origin"))
    common = [BIN, "--db", db, "--base-url", BASE]
    invite = subprocess.check_output(common + ["invite", "smoke"], text=True).strip()
    step(f"invite created: {invite[:len(BASE) + 12]}...")
    srv = subprocess.Popen(common + ["serve", "--listen", f"127.0.0.1:{PORT}", "--shell", shell])
    try:
        for _ in range(50):
            try:
                urllib.request.urlopen(BASE + "/robots.txt", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        else:
            raise SystemExit("server did not start")
        step("server up")

        with sync_playwright() as p:
            # Same launch args as dev/flights tests. In the PC's WSL the first compositor frame after launch
            # takes ~50 s, so warm up with a throwaway click before the real flow.
            browser = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            page = browser.new_page()
            t0 = time.time()
            page.set_content("<button>warm</button>")
            page.click("button", timeout=180_000)
            step(f"browser warmed up in {time.time() - t0:.0f} s")

            page.goto(invite)
            page.fill("input[name=username]", USER)
            page.fill("input[name=password]", PW)
            page.fill("input[name=password2]", PW)
            page.click("form button[type=submit]")
            page.wait_for_url(BASE + "/data")
            assert "Add your first flight" in page.content()
            step("invite redeemed, logged in, redirected to /data (0 legs)")

            c = {c["name"]: c for c in page.context.cookies()}[COOKIE]
            assert c["httpOnly"] and c["secure"] and c["sameSite"] == "Lax" and c["path"] == "/", c
            old_token = c["value"]
            step(f"cookie {COOKIE} httpOnly={c['httpOnly']} secure={c['secure']} sameSite={c['sameSite']} path={c['path']}")

            add = "form[action='/legs'] "
            page.fill(add + "input[name=date]", "2025-02-01")
            page.fill(add + "input[name=flight]", "NH9")
            page.fill(add + "input[name=airline]", "Smoke Air")
            page.fill(add + "input[name=from]", "lax")
            page.fill(add + "input[name=to]", "nrt")
            page.select_option(add + "select[name=status]", "flown")
            page.click(add + "button[type=submit]")
            page.wait_for_url(BASE + "/data")
            assert page.locator("table td", has_text="Smoke Air").count() == 1
            assert page.locator("table td", has_text="LAX").count() == 1
            step("leg added through the /data form")

            page.goto(BASE + "/")
            assert page.locator("#view-trips").count() == 1 and page.locator("#tt-header").count() == 1
            page.wait_for_function("document.querySelector('#totals b')", timeout=120_000)
            step("/ shows the real shell (globe loaded its data.json) with the header bar")
            page.click("#tt-header button", timeout=30_000)
            page.wait_for_url(BASE + "/", timeout=30_000)
            assert page.locator("form[action='/login']").count() == 1, page.content()[:500]
            assert COOKIE not in {c["name"] for c in page.context.cookies()}, "session cookie still set"
            assert page.goto(BASE + "/data").status == 404
            r = page.request.get(BASE + "/data", headers={"Cookie": f"{COOKIE}={old_token}"})
            assert r.status == 404, f"old session token still works after logout: {r.status}"
            step("logged out via the shell's header bar: cookie cleared, old token dead on the server, /data 404")

            page.goto(BASE + "/")
            page.fill("input[name=username]", USER)
            page.fill("input[name=password]", PW)
            page.click("form[action='/login'] button[type=submit]")
            page.wait_for_url(BASE + "/")
            assert page.locator("#tt-header").count() == 1
            step("logged in again, / shows the shell")
            r = page.goto(BASE + "/data")
            assert r.status == 200 and page.locator("table td", has_text="Smoke Air").count() == 1
            step("leg still there after re-login")
            browser.close()
        print("PASS")
    finally:
        srv.terminate()
        srv.wait()


if __name__ == "__main__":
    main()
