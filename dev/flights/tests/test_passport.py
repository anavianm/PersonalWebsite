"""Passport tab and the public build filter. Run on the PC:  /root/pwenv/bin/python tests/test_passport.py
Synthetic data only."""
import functools, http.server, json, pathlib, sys, tempfile, threading
from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import build  # noqa: E402

fails = []


def check(name, ok, info=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f"  {info}"))
    if not ok:
        fails.append(name)


A = {"JFK": (40.6, -73.8, "New York JFK", "US"), "EWR": (40.7, -74.2, "Newark", "US"), "BOS": (42.4, -71.0, "Boston", "US"),
     "HND": (35.5, 139.8, "Tokyo Haneda", "JP"), "NRT": (35.8, 140.4, "Narita", "JP"), "FUK": (33.6, 130.5, "Fukuoka", "JP"),
     "ICN": (37.5, 126.5, "Seoul Incheon", "KR"), "ORY": (48.7, 2.4, "Paris (Orly, Val-de-Marne)", "FR"),
     "SYR": (47.4, -122.3, "<img src=x onerror=window.__pwned=1>", "US")}


def leg(date, a, b, miles, status="flown", **k):
    return {"date": date, "flight": "XX1", "airline": "Fake Air", "from": a, "to": b, "aircraft": "Airbus A320", "status": status, "miles": miles, **k}


LEGS = [
    leg("2010-07-01", "JFK", "NRT", 6700, est=True), leg("2010-07-02", "NRT", "FUK", 560, est=True),  # Narita: next-day connection
    leg("2010-08-20", "FUK", "ICN", 340), leg("2010-08-20", "ICN", "JFK", 6900),  # Seoul: connection only
    leg("2019-03-01", "EWR", "BOS", 200), leg("2019-03-01", "BOS", "JFK", 187),  # a day trip is a visit
    leg("2020-01-05", "BOS", "SYR", 2490), leg("2020-01-06", "SYR", "BOS", 2490),  # one night, back again: a visit
    leg("2021-05-01", "JFK", "HND", 6758), leg("2030-01-01", "HND", "ORY", 6000, "upcoming"),
]
DATA = {"legs": LEGS, "trips": [{"name": "Past", "legs": [0, 1]}, {"name": "Future", "legs": [9]}, {"name": "Mixed", "legs": [8, 9]}],
        "airports": {k: dict(zip(("lat", "lon", "city", "country"), v)) for k, v in A.items()},
        "stations": {"S1": {"lat": 35.68, "lon": 139.77, "name": "Tokyo Station", "country": "JP", "city": "Tokyo"},
                     "S2": {"lat": 35.0, "lon": 135.76, "name": "Kyoto", "country": "JP"},
                     "S3": {"lat": 36.8, "lon": 138.4, "name": "Iiyama", "country": "JP"}},
        "rides": [{"date": d, "train": "T", "operator": "R", "service": "high_speed", "vehicle": "V", "from": a, "to": b, "status": s, "miles": 220, "path": p}
                  for d, a, b, s, p in (("2021-05-03", "S1", "S2", "taken", "p1"), ("2030-01-02", "S1", "S3", "upcoming", "p2"))],
        "paths": {"p1": [[35.68, 139.77], [35.0, 135.76]], "p2": [[35.68, 139.77], [36.8, 138.4]], "metro:x": [[41.9, 12.4], [41.95, 12.5]]},
        "metros": [{"id": "r", "city": "Rome", "country": "IT", "lines": [{"id": "x", "name": "A", "operator": "O", "color": "#ff0000", "path": "metro:x", "vehicles": ["M"]}]}]}

# ---- public build: nothing upcoming, not even one whose date has passed ----
pub = build.past_only(DATA, "2026-12-30")
check("past_only: upcoming legs and rides gone", len(pub["legs"]) == 8 and len(pub["rides"]) == 1)
check("past_only: a trip still under way is hidden whole", pub["trips"] == [{"name": "Past", "legs": [0, 1]}] and "HND" not in pub["airports"], pub["trips"])
check("past_only: places and paths of upcoming travel gone", "ORY" not in pub["airports"] and "S3" not in pub["stations"] and set(pub["paths"]) == {"p1", "metro:x"})
late = build.past_only({**DATA, "legs": [leg("2026-12-18", "JFK", "HND", 1, "upcoming"), leg("2027-01-01", "JFK", "HND", 1)], "trips": []}, "2026-12-30")
check("past_only: passed date still 'upcoming', and future date marked flown, both hidden", late["legs"] == [])

SITE = pathlib.Path(tempfile.mkdtemp())
html = build.build_page(baked=False, private_liveries=False)
for sub, data in (("all", DATA), ("pub", pub), ("none", {"legs": []})):
    (SITE / sub).mkdir()
    (SITE / sub / "index.html").write_text(html)
    (SITE / sub / "data.json").write_text(json.dumps(data))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(SITE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:%d/" % srv.server_address[1]

ALL_STAMPS = """() => { const o = {}; const add = () => document.querySelectorAll('.pp-book .pp-stamp').forEach(b => o[b.dataset.city] = b.getAttribute('aria-label'));
  add(); while (!document.querySelector('#pp-next').disabled) { document.querySelector('#pp-next').click(); add(); } return o; }"""


def opened(b, sub, w=1280, h=860, motion="reduce"):
    pg = b.new_page(viewport={"width": w, "height": h}, reduced_motion=motion)
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(BASE + sub + "/index.html#passport", timeout=180000)
    pg.wait_for_selector("#view-passport .wrap", timeout=60000)
    return pg, errs


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
    pg, errs = opened(b, "all")
    head = pg.locator(".pp-data dl").inner_text()
    codes = pg.locator(".pp-book .pp-stamp .s-ap").first.text_content()
    s = pg.evaluate(ALL_STAMPS)
    evil = A["SYR"][2]
    check("cities merged, upcoming left out", set(s) == {"New York", "Tokyo", "Fukuoka", "Seoul", "Boston", "Kyoto", "Rome", evil}, list(s))
    check("Tokyo: Narita connection is not a visit; HND is", "1 arrival" in s.get("Tokyo", "") and "May 2021" in s.get("Tokyo", ""), s.get("Tokyo"))
    check("Seoul: transit stamp", "connection" in s.get("Seoul", ""), s.get("Seoul"))
    check("Boston: day trip and return count", "2 arrivals" in s.get("Boston", ""), s.get("Boston"))
    check("one-night return trip is a visit", "1 arrival" in s.get(evil, ""), s.get(evil))
    check("airport codes used, on the stamp and in its label", "JFK, EWR" in s.get("New York", "") and "NRT, HND" in s.get("Tokyo", "").replace("HND, NRT", "NRT, HND") and "JFK EWR" in codes, [codes, s.get("Tokyo")])
    check("New York: estimated first date", "c. Jul 2010" in s.get("New York", ""), s.get("New York"))
    check("Rome: metro only, no date", "by metro" in s.get("Rome", "") and "20" not in s.get("Rome", ""), s.get("Rome"))
    check("recap: 7 cities, 3 countries", "Cities\n7" in head and "Countries\n3" in head, head)
    check("no script ran from a city name", not pg.evaluate("window.__pwned"))
    check("status filter shown when there is upcoming travel", pg.is_visible("#f-status"))
    pg.select_option("#f-year", "2021")
    s = pg.evaluate(ALL_STAMPS)
    check("year filter", set(s) == {"New York", "Tokyo", "Kyoto"}, list(s))
    pg.locator(".pp-book .pp-stamp").first.click()
    check("a stamp opens the globe", pg.evaluate("location.hash") == "#globe" and pg.is_hidden("#view-passport"))
    check("no errors", not errs, errs[:3])
    pg.close()

    pg, errs = opened(b, "pub", motion="no-preference")
    check("status filter hidden without upcoming travel", pg.is_hidden("#f-status"))
    pg.keyboard.press("ArrowRight")
    check("a leaf turns", pg.locator(".pp-leaf").count() == 1)
    pg.wait_for_function("!document.querySelector('.pp-leaf')", timeout=5000)
    check("then the next two pages lie open", pg.locator("#pp-at").inner_text().startswith("Pages 3"), pg.locator("#pp-at").inner_text())
    for _ in range(5):
        pg.keyboard.press("ArrowLeft"); pg.keyboard.press("ArrowRight")
    pg.keyboard.press("ArrowLeft"); pg.wait_for_function("!document.querySelector('.pp-leaf')", timeout=5000)
    check("fast page turns end on the first pages", pg.locator("#pp-at").inner_text().startswith("Pages 1") and pg.locator(".pp-book > .pp-page").count() == 2)
    pg.set_viewport_size({"width": 390, "height": 844}); pg.wait_for_timeout(300)
    check("phone: one page at a time", pg.locator(".pp-book > .pp-page").count() == 1 and pg.locator("#pp-at").inner_text().startswith("Page 1"))
    check("phone: nothing wider than the screen", pg.evaluate("document.querySelector('#view-passport').scrollWidth <= innerWidth"))
    check("no errors (2)", not errs, errs[:3])
    pg.close()

    pg, errs = opened(b, "none")
    check("no travel: a message, no book", pg.locator(".pp-book").count() == 0 and pg.locator("#view-passport .empty").count() == 1 and not errs, errs[:3])
    b.close()
print("FAILED: " + ", ".join(fails) if fails else "all passed")
sys.exit(bool(fails))
