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
            page.fill(add + "input[name=aircraft]", "Boeing 787-9")
            page.fill(add + "input[name=from]", "lax")
            page.fill(add + "input[name=to]", "nrt")
            page.select_option(add + "select[name=status]", "flown")
            page.click(add + "button[type=submit]")
            page.wait_for_url(BASE + "/data")
            assert page.locator("table td", has_text="Smoke Air").count() == 1
            assert page.locator("table td", has_text="LAX").count() == 1
            step("leg added through the /data form")

            # a 2005 Japan Airlines leg names no livery: it is painted in the scheme of its date (JAL Arc of the Sun)
            page.fill(add + "input[name=date]", "2005-06-01")
            page.fill(add + "input[name=flight]", "JL5")
            page.fill(add + "input[name=airline]", "Japan Airlines")
            page.fill(add + "input[name=aircraft]", "Boeing 737-800")
            page.fill(add + "input[name=from]", "hnd")
            page.fill(add + "input[name=to]", "itm")
            page.keyboard.press("Escape")  # close the airport list, which covers the submit button
            page.select_option(add + "select[name=status]", "flown")
            page.click(add + "button[type=submit]")
            page.wait_for_url(BASE + "/data")
            assert page.locator("table td", has_text="JL5").count() == 1

            # search lists: a city finds its metro's airports, aircraft match on any part; date is a calendar input
            assert page.get_attribute(add + "input[name=date]", "type") == "date"
            page.fill(add + "input[name=date]", "2025-03-04")
            page.click(add + "input[name=from]")
            page.keyboard.type("New York")
            opts = add + "input[name=from] ~ ul.srch li"
            page.wait_for_selector(opts)
            codes = page.locator(opts + " b").all_inner_texts()
            assert {"JFK", "LGA", "EWR"} <= set(codes), codes
            page.locator(opts, has_text="EWR").first.click()
            assert page.input_value(add + "input[name=from]") == "EWR"
            page.click(add + "input[name=to]")
            page.keyboard.type("tokyo")
            page.wait_for_selector(add + "input[name=to] ~ ul.srch li")
            codes = page.locator(add + "input[name=to] ~ ul.srch li b").all_inner_texts()
            assert codes[:2] == ["HND", "NRT"] or codes[:2] == ["NRT", "HND"], codes
            page.keyboard.press("Enter")  # the first match
            assert page.input_value(add + "input[name=to]") in ("HND", "NRT")
            page.click(add + "input[name=aircraft]")
            page.keyboard.type("777 300")
            page.wait_for_selector(add + "input[name=aircraft] ~ ul.srch li")
            page.locator(add + "input[name=aircraft] ~ ul.srch li", has_text="777-300ER").first.click()
            assert page.input_value(add + "input[name=aircraft]") == "Boeing 777-300ER"
            page.fill(add + "input[name=flight]", "UA79")
            page.fill(add + "input[name=airline]", "United")
            page.fill(add + "input[name=seat]", "23a")
            page.select_option(add + "select[name=cabin]", "Y")
            page.click(add + "button[type=submit]")
            page.wait_for_url(BASE + "/data")
            assert page.locator("table td", has_text="EWR").count() == 1 and page.locator("table td", has_text="23A Y").count() == 1
            step("search lists: New York -> JFK/LGA/EWR, tokyo -> HND/NRT, '777 300' -> 777-300ER; date input; seat 23A saved")

            page.goto(BASE + "/")
            assert page.locator("#view-trips").count() == 1 and page.locator("#tt-header").count() == 1
            page.wait_for_function("document.querySelector('#totals b')", timeout=120_000)
            step("/ shows the real shell (globe loaded its data.json) with the header bar")
            assert page.inner_text(".bar h1") .lower() == "tomotravel" and page.title() == "tomotravel"
            page.click("nav.tabs a[data-view=stats]")
            page.wait_for_function("location.hash === '#stats' && !document.querySelector('#view-stats').hidden", timeout=30_000)
            page.click("#home")
            page.wait_for_function("location.hash === '#globe' && document.querySelector('#view-stats').hidden")
            step("title says tomotravel; clicking it goes back to the globe")

            # request a livery: "Smoke Air" has none -> the plane card offers it; United's 777-300ER has both
            page.goto(BASE + "/#hangar")
            page.wait_for_selector("figure.bay[data-paint='JAL Arc of the Sun']", timeout=60_000)
            assert page.locator("figure.bay[data-paint='Japan Airlines']").count() == 0
            step("2005 Japan Airlines leg is painted in its era livery (JAL Arc of the Sun) without naming it")
            page.click("figure.bay[data-paint='United']", timeout=60_000)
            page.wait_for_selector("dialog[open] .card-body")
            assert page.locator("dialog[open] .req-box").count() == 0, "request offered for a model + livery that exist"
            page.click("dialog[open] .card-x")
            page.wait_for_selector("dialog.card[open]", state="hidden")
            page.click("figure.bay[data-paint='Smoke Air']", timeout=60_000)
            page.click("dialog[open] .req-box .req-open")
            page.fill("dialog[open] .req-form input[name=note]", "see photo\tlink")
            page.click("dialog[open] .req-form button[type=submit]")
            page.wait_for_function("(document.querySelector('dialog[open] .req-msg') || {}).textContent === 'Requested. Thanks!'", timeout=30_000)
            out = subprocess.check_output(common + ["requests"], text=True).strip().split("\t")
            assert out[2:] == [USER, "livery", "Smoke Air", "Boeing 787-9", "see photo link"], out
            step("plane card: livery request stored (shown only when something is missing)")
            page.click("dialog[open] .card-x")
            page.wait_for_selector("dialog.card[open]", state="hidden")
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
