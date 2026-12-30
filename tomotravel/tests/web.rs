//! Drives the router in-process (no network) with an in-memory DB and a tiny fake shell.
use axum::body::Body;
use axum::http::{header, HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use tomotravel::db::{Db, InviteKind};
use tomotravel::model::{Leg, Status};
use tomotravel::web::{app, AppState};
use tower::ServiceExt;

const BASE: &str = "https://tt.example";
const SHELL: &str = "<html><body><!--TT_HEADER--><p>SHELL</p></body></html>";
const PW: &str = "correct-horse-1";
const NOTFOUND: &str = include_str!("../templates/notfound.html");

struct T {
    db: Db,
    router: Router,
    _dir: tempfile::TempDir,
}

fn setup() -> T {
    let dir = tempfile::tempdir().unwrap();
    let shell = dir.path().join("shell.html");
    std::fs::write(&shell, SHELL).unwrap();
    let db = Db::open(":memory:").unwrap();
    let router = app(AppState { db: db.clone(), shell_path: shell, base_url: BASE.into(), shell_cache: Default::default() });
    T { db, router, _dir: dir }
}

struct Resp {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

impl Resp {
    fn location(&self) -> &str {
        self.headers.get(header::LOCATION).map(|v| v.to_str().unwrap()).unwrap_or("")
    }
    fn session_cookie(&self) -> Option<String> {
        self.headers.get_all(header::SET_COOKIE).iter().map(|v| v.to_str().unwrap().to_string()).find(|c| {
            c.starts_with("__Host-tt_session=") && !c.starts_with("__Host-tt_session=;")
        })
    }
}

async fn send(t: &T, req: Request<Body>) -> Resp {
    let r = t.router.clone().oneshot(req).await.unwrap();
    let status = r.status();
    let headers = r.headers().clone();
    let bytes = r.into_body().collect().await.unwrap().to_bytes();
    Resp { status, headers, body: String::from_utf8_lossy(&bytes).into_owned() }
}

fn get(path: &str, cookie: Option<&str>) -> Request<Body> {
    let mut b = Request::get(path);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(Body::empty()).unwrap()
}

fn post(path: &str, cookie: Option<&str>, origin: Option<&str>, body: &str) -> Request<Body> {
    let mut b = Request::post(path).header(header::CONTENT_TYPE, "application/x-www-form-urlencoded");
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    if let Some(o) = origin {
        b = b.header(header::ORIGIN, o);
    }
    b.body(Body::from(body.to_string())).unwrap()
}

fn form(path: &str, cookie: Option<&str>, body: &str) -> Request<Body> {
    post(path, cookie, Some(BASE), body)
}

fn enc(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

/// Redeems a fresh invite through the web flow; returns the `__Host-tt_session=...` cookie pair.
async fn signup(t: &T, name: &str) -> String {
    let tok = t.db.create_invite(name, InviteKind::Invite).unwrap();
    let r = send(t, form(&format!("/invite/{tok}"), None, &format!("username={name}&password={PW}&password2={PW}"))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", r.body);
    let c = r.session_cookie().expect("session cookie");
    c.split(';').next().unwrap().to_string()
}

fn uid(t: &T, name: &str) -> i64 {
    t.db.user_by_name(name).unwrap().unwrap().id
}

fn leg(airline: &str) -> Leg {
    Leg {
        id: 0,
        date: "2025-01-10".into(),
        flight: "JL5".into(),
        airline: airline.into(),
        from: "JFK".into(),
        to: "HND".into(),
        aircraft: "".into(),
        status: Status::Flown,
        trip: None,
        seat: None,
        cabin: None,
    }
}

fn leg_form(airline: &str) -> String {
    format!("date=2025-02-01&flight=NH9&airline={}&from=LAX&to=NRT&aircraft=&status=flown&trip=", enc(airline))
}

async fn make_share(t: &T, cookie: &str) -> String {
    let r = send(t, form("/share", Some(cookie), "")).await;
    assert_eq!(r.status, StatusCode::OK);
    let pre = format!("{BASE}/s/");
    let i = r.body.find(&pre).expect("share url shown") + pre.len();
    let tok: String = r.body[i..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    assert_eq!(tok.len(), 43);
    assert!(r.body[i + 43..].starts_with('/'));
    tok
}

fn login_req(user: &str, pw: &str, xff: &str) -> Request<Body> {
    Request::post("/login")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::ORIGIN, BASE)
        .header("x-forwarded-for", xff)
        .body(Body::from(format!("username={user}&password={pw}")))
        .unwrap()
}

fn multipart(csv: &str, mode: &str) -> (String, String) {
    let b = "XBOUNDARYx";
    let body = format!(
        "--{b}\r\nContent-Disposition: form-data; name=\"mode\"\r\n\r\n{mode}\r\n\
         --{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"f.csv\"\r\nContent-Type: text/csv\r\n\r\n{csv}\r\n--{b}--\r\n"
    );
    (format!("multipart/form-data; boundary={b}"), body)
}

// ---------------------------------------------------------------- brief tests

#[tokio::test]
async fn no_session_root_is_login() {
    let t = setup();
    let r = send(&t, get("/", None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("action=\"/login\""), "{}", r.body);
    assert!(!r.body.contains("SHELL"));
    // a stale cookie is just "not logged in"
    let r = send(&t, get("/", Some("__Host-tt_session=bogus"))).await;
    assert!(r.body.contains("action=\"/login\""));
}

#[tokio::test]
async fn unknown_path_404() {
    let t = setup();
    for p in ["/nope", "/data/", "/login", "/legs", "/s/", "/static/nope.css", "/invite/"] {
        let r = send(&t, get(p, None)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{p}");
        assert_eq!(r.body, NOTFOUND, "{p}");
    }
    // wrong method on an existing route: 404, not 405
    let r = send(&t, form("/robots.txt", None, "")).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.body, NOTFOUND);
}

#[tokio::test]
async fn data_json_without_session_404() {
    let t = setup();
    for c in [None, Some("__Host-tt_session=bogus")] {
        for p in ["/data.json", "/data", "/share", "/data/export.csv", "/data/template.csv"] {
            let r = send(&t, get(p, c)).await;
            assert_eq!(r.status, StatusCode::NOT_FOUND, "{p}");
            assert_eq!(r.body, NOTFOUND);
        }
    }
}

#[tokio::test]
async fn bad_share_token_404_same_body_as_unknown() {
    let t = setup();
    let unknown = send(&t, get("/nope", None)).await;
    for p in ["/s/bogus/", "/s/bogus/data.json", "/s/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/"] {
        let r = send(&t, get(p, None)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(r.body, unknown.body);
    }
}

#[tokio::test]
async fn share_view_has_no_header_and_owner_data() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let b = signup(&t, "bob").await;
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    t.db.add_leg(uid(&t, "bob"), &leg("BobAir")).unwrap().unwrap();
    let _ = make_share(&t, &b).await;
    let tok = make_share(&t, &a).await;

    let r = send(&t, get(&format!("/s/{tok}/"), None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("<p>SHELL</p>"));
    assert!(!r.body.contains("TT_HEADER"));
    assert!(!r.body.contains("Log out") && !r.body.contains("tt-header"), "{}", r.body);

    let r = send(&t, get(&format!("/s/{tok}/data.json"), None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("AliceAir") && !r.body.contains("BobAir"), "{}", r.body);
    assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");

    // the share link does not make you the owner
    let r = send(&t, get("/data.json", None)).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn share_cannot_post() {
    let t = setup();
    let a = signup(&t, "alice").await;
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    let tok = make_share(&t, &a).await;
    for p in ["/legs".to_string(), format!("/s/{tok}/"), format!("/s/{tok}/data.json"), "/share/delete".into(), "/data/import".into()] {
        let r = send(&t, form(&p, None, &leg_form("Evil"))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{p}");
        assert_eq!(r.body, NOTFOUND);
    }
    // a share token used as a session cookie is not a session
    let r = send(&t, form("/legs", Some(&format!("__Host-tt_session={tok}")), &leg_form("Evil"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 1);
    assert_eq!(send(&t, get(&format!("/s/{tok}/"), None)).await.status, StatusCode::OK);
}

#[tokio::test]
async fn share_path_traversal_404() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let tok = make_share(&t, &a).await;
    for p in [
        format!("/s/{tok}/../data"),
        format!("/s/{tok}/../data.json"),
        format!("/s/{tok}/..%2Fdata.json"),
        format!("/s/{tok}/%2E%2E/data"),
        format!("/s/{tok}/data"),
        format!("/s/{tok}/x/data.json"),
    ] {
        let r = send(&t, get(&p, Some(&a))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{p}");
        assert_eq!(r.body, NOTFOUND);
    }
}

#[tokio::test]
async fn share_without_slash_redirects_for_any_token() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let tok = make_share(&t, &a).await;
    // valid, bogus and odd tokens all get the same 308 (no validity oracle); the path is kept as sent
    for (p, want) in [
        (format!("/s/{tok}"), format!("/s/{tok}/")),
        ("/s/bogus".to_string(), "/s/bogus/".to_string()),
        ("/s/a%0d%0aX:1".to_string(), "/s/a%0d%0aX:1/".to_string()),
        ("/s/x?q=1".to_string(), "/s/x/".to_string()),
    ] {
        let r = send(&t, get(&p, None)).await;
        assert_eq!(r.status, StatusCode::PERMANENT_REDIRECT, "{p}");
        assert_eq!(r.location(), want, "{p}");
        assert!(r.session_cookie().is_none());
    }
    assert_eq!(send(&t, get(&format!("/s/{tok}/"), None)).await.status, StatusCode::OK);
}

#[tokio::test]
async fn revoked_share_404() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let old = make_share(&t, &a).await;
    let new = make_share(&t, &a).await; // regenerate: old link dies
    assert_eq!(send(&t, get(&format!("/s/{old}/"), None)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&t, get(&format!("/s/{new}/"), None)).await.status, StatusCode::OK);

    let r = send(&t, get("/share", Some(&a))).await;
    assert!(r.body.contains("active") && !r.body.contains(&new), "token must not be shown again");

    let r = send(&t, form("/share/delete", Some(&a), "")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    for p in [format!("/s/{new}/"), format!("/s/{new}/data.json")] {
        let r = send(&t, get(&p, None)).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
        assert_eq!(r.body, NOTFOUND);
    }
    // disabled owner: share dies too
    let tok = make_share(&t, &a).await;
    t.db.set_disabled("alice", true).unwrap();
    assert_eq!(send(&t, get(&format!("/s/{tok}/"), None)).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn new_user_root_redirects_to_data() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let r = send(&t, get("/", Some(&a))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.location(), "/data");
    let r = send(&t, get("/data", Some(&a))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("Add your first flight"));

    // once there is a leg, / is the shell with the header bar
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    let r = send(&t, get("/", Some(&a))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("<p>SHELL</p>") && r.body.contains("Log out") && !r.body.contains("TT_HEADER"));
    assert!(r.body.find("Log out").unwrap() < r.body.find("<p>SHELL</p>").unwrap());
}

#[tokio::test]
async fn invite_flow_logs_in() {
    let t = setup();
    let tok = t.db.create_invite("alice", InviteKind::Invite).unwrap();
    let r = send(&t, get(&format!("/invite/{tok}"), None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("name=\"username\""));

    // validation errors: 400, token still usable
    let r = send(&t, form(&format!("/invite/{tok}"), None, "username=alice&password=short&password2=short")).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=alice&password={PW}&password2=other-pass-9"))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=A%20B&password={PW}&password2={PW}"))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);

    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=alice&password={PW}&password2={PW}"))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.location(), "/");
    let c = r.session_cookie().unwrap();
    for part in ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"] {
        assert!(c.contains(part), "{c}");
    }
    assert!(!c.to_ascii_lowercase().contains("domain="), "__Host- cookies have no Domain: {c}");
    let cookie = c.split(';').next().unwrap().to_string();
    assert_eq!(send(&t, get("/data", Some(&cookie))).await.status, StatusCode::OK);
    // the old cookie name is not a session any more
    let old = cookie.replacen("__Host-tt_session=", "tt_session=", 1);
    assert_eq!(send(&t, get("/data", Some(&old))).await.status, StatusCode::NOT_FOUND);

    // single use
    assert_eq!(send(&t, get(&format!("/invite/{tok}"), None)).await.status, StatusCode::NOT_FOUND);
    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=mallory&password={PW}&password2={PW}"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&t, get("/invite/bogus", None)).await.status, StatusCode::NOT_FOUND);

    // login with the password works, logout clears the cookie and kills the session
    let r = send(&t, login_req("alice", PW, "9.9.9.9")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    let r = send(&t, form("/logout", Some(&cookie), "")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    let cleared = r.headers.get(header::SET_COOKIE).unwrap().to_str().unwrap();
    assert!(cleared.starts_with("__Host-tt_session=;") && cleared.contains("Max-Age=0"), "{cleared}");
    for part in ["Secure", "Path=/"] {
        assert!(cleared.contains(part), "{cleared}");
    }
    assert!(!cleared.to_ascii_lowercase().contains("domain="), "{cleared}");
    assert_eq!(send(&t, get("/data", Some(&cookie))).await.status, StatusCode::NOT_FOUND);

    // reset link: password only, old sessions die
    let r2 = send(&t, login_req("alice", PW, "9.9.9.9")).await;
    let s2 = r2.session_cookie().unwrap().split(';').next().unwrap().to_string();
    let rt = t.db.create_invite("alice", InviteKind::Reset { user_id: uid(&t, "alice") }).unwrap();
    let r = send(&t, get(&format!("/invite/{rt}"), None)).await;
    assert!(!r.body.contains("name=\"username\""));
    let r = send(&t, form(&format!("/invite/{rt}"), None, "password=brand-new-pass&password2=brand-new-pass")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(send(&t, get("/data", Some(&s2))).await.status, StatusCode::NOT_FOUND);
    assert!(send(&t, login_req("alice", PW, "9.9.9.9")).await.session_cookie().is_none());
    assert!(send(&t, login_req("alice", "brand-new-pass", "9.9.9.9")).await.session_cookie().is_some());
}

#[tokio::test]
async fn login_throttled_after_5_failures() {
    let t = setup();
    signup(&t, "alice").await;
    for _ in 0..5 {
        let r = send(&t, login_req("alice", "wrong-password", "1.1.1.1, 10.0.0.1")).await;
        assert_ne!(r.status, StatusCode::SEE_OTHER);
        assert!(r.session_cookie().is_none());
    }
    // 6th, right password, different IP: still refused (per-username key)
    let r = send(&t, login_req("alice", PW, "2.2.2.2")).await;
    assert!(r.session_cookie().is_none());
    assert_ne!(r.status, StatusCode::SEE_OTHER);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn login_throttle_holds_under_concurrency() {
    let t = std::sync::Arc::new(setup());
    signup(&t, "alice").await;
    let tasks: Vec<_> = (0..8)
        .map(|i| {
            let t = t.clone();
            tokio::spawn(async move { send(&t, login_req("alice", "wrong-password", &format!("6.6.6.{i}"))).await.session_cookie() })
        })
        .collect();
    for h in tasks {
        assert!(h.await.unwrap().is_none());
    }
    // blocked attempts are not counted: exactly 5 verifications happened
    assert_eq!(t.db.failures_since("u:alice", 15).unwrap(), 5);
    assert!(send(&t, login_req("alice", PW, "6.6.6.99")).await.session_cookie().is_none());
}

#[tokio::test]
async fn login_throttle_ip_non_ascii_xff() {
    let t = setup();
    signup(&t, "alice").await;
    let req = |user: &str, pw: &str| {
        let xff = axum::http::HeaderValue::from_bytes(b"\xff\xfe junk, 8.8.8.8").unwrap();
        Request::post("/login")
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::ORIGIN, BASE)
            .header("x-forwarded-for", xff)
            .body(Body::from(format!("username={user}&password={pw}")))
            .unwrap()
    };
    for i in 0..5 {
        assert!(send(&t, req(&format!("nobody{i}"), "x-wrong-pass")).await.session_cookie().is_none());
    }
    assert_eq!(t.db.failures_since("ip:8.8.8.8", 15).unwrap(), 5);
    assert!(send(&t, req("alice", PW)).await.session_cookie().is_none());
    // another IP is unaffected
    assert!(send(&t, login_req("alice", PW, "9.9.9.1")).await.session_cookie().is_some());
}

#[tokio::test]
async fn login_password_limit_counts_chars() {
    let t = setup();
    // 1000 chars, 3000 bytes: accepted by invite (<= 1024 chars), so login must accept it too
    let pw: String = "\u{3042}".repeat(1000);
    let tok = t.db.create_invite("x", InviteKind::Invite).unwrap();
    let body = format!("username=kana&password={0}&password2={0}", enc(&pw));
    assert_eq!(send(&t, form(&format!("/invite/{tok}"), None, &body)).await.status, StatusCode::SEE_OTHER);
    let r = send(&t, login_req("kana", &enc(&pw), "9.9.9.2")).await;
    assert!(r.session_cookie().is_some());
}

#[tokio::test]
async fn login_throttled_per_ip_last_hop() {
    let t = setup();
    signup(&t, "alice").await;
    // spoofed first hop varies; Apache's last hop is what counts
    for i in 0..5 {
        let r = send(&t, login_req(&format!("nobody{i}"), "x-wrong-pass", &format!("{i}.0.0.1, 3.3.3.3"))).await;
        assert!(r.session_cookie().is_none());
    }
    assert!(send(&t, login_req("alice", PW, "4.4.4.4, 3.3.3.3")).await.session_cookie().is_none());
    assert!(send(&t, login_req("alice", PW, "3.3.3.3, 5.5.5.5")).await.session_cookie().is_some());
}

#[tokio::test]
async fn cross_origin_post_404() {
    let t = setup();
    let a = signup(&t, "alice").await;
    for origin in [Some("https://evil.example"), None, Some("null"), Some("https://tt.example.evil.example"), Some("http://tt.example")] {
        let r = send(&t, post("/legs", Some(&a), origin, &leg_form("X"))).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND, "{origin:?}");
        assert_eq!(r.body, NOTFOUND);
        let r = send(&t, post("/logout", Some(&a), origin, "")).await;
        assert_eq!(r.status, StatusCode::NOT_FOUND);
    }
    assert!(t.db.legs(uid(&t, "alice")).unwrap().is_empty());
    assert_eq!(send(&t, get("/data", Some(&a))).await.status, StatusCode::OK);
}

#[tokio::test]
async fn import_errors_write_nothing() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let csv = "date,flight,airline,from,to,aircraft,status,trip\n2025-01-10,JL5,JAL,JFK,HND,,flown,\n2025-13-01,JL6,JAL,HND,JFK,,flown,\n";
    let (ct, body) = multipart(csv, "add");
    let req = Request::post("/data/import")
        .header(header::CONTENT_TYPE, ct)
        .header(header::ORIGIN, BASE)
        .header(header::COOKIE, &a)
        .body(Body::from(body))
        .unwrap();
    let r = send(&t, req).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("Row 2") && r.body.contains("invalid date"), "{}", r.body);
    assert!(t.db.legs(uid(&t, "alice")).unwrap().is_empty());

    let good = "date,flight,airline,from,to,aircraft,status,trip\n2025-01-10,JL5,JAL,JFK,HND,,flown,\n";
    for (mode, added, skipped) in [("add", 1, 0), ("add", 0, 1), ("replace", 1, 0)] {
        let (ct, body) = multipart(good, mode);
        let req = Request::post("/data/import")
            .header(header::CONTENT_TYPE, ct)
            .header(header::ORIGIN, BASE)
            .header(header::COOKIE, &a)
            .body(Body::from(body))
            .unwrap();
        let r = send(&t, req).await;
        assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", r.body);
        let r = send(&t, get(r.location(), Some(&a))).await;
        assert!(r.body.contains(&format!("added {added}, skipped {skipped}")), "{}", r.body);
    }
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 1);
    let r = send(&t, get("/data/export.csv", Some(&a))).await;
    assert!(r.body.starts_with("date,flight,airline,from,to,aircraft,status,trip,seat,cabin\n2025-01-10,JL5,JAL,JFK,HND"));
    let r = send(&t, get("/data/template.csv", Some(&a))).await;
    assert_eq!(r.body, tomotravel::csvio::TEMPLATE);
}

#[tokio::test]
async fn xss_escaped() {
    let t = setup();
    let a = signup(&t, "alice").await;
    // the form rejects < > " in free text (defence in depth for the dashboard JS)
    let r = send(&t, form("/legs", Some(&a), &leg_form("<script>x</script>"))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("airline must not contain"), "{}", r.body);
    assert!(!r.body.contains("<script>x</script>"));
    assert!(t.db.legs(uid(&t, "alice")).unwrap().is_empty());
    // a value stored before the check (straight into the DB) is still escaped in the pages
    t.db.add_leg(uid(&t, "alice"), &leg("<script>x</script>")).unwrap().unwrap();
    let id = t.db.legs(uid(&t, "alice")).unwrap()[0].id;
    for p in ["/data".to_string(), format!("/data?edit={id}")] {
        let r = send(&t, get(&p, Some(&a))).await;
        // askama escapes as numeric entities; accept either spelling
        let escaped = r.body.contains("&lt;script&gt;x&lt;/script&gt;") || r.body.contains("&#60;script&#62;x&#60;/script&#62;");
        assert!(escaped, "{}", r.body);
        assert!(!r.body.contains("<script>x</script>"));
    }
}

#[tokio::test]
async fn data_forms_suggest_airlines_and_aircraft() {
    let t = setup();
    let a = signup(&t, "alice").await;
    t.db.add_leg(uid(&t, "alice"), &leg("Japan Airlines")).unwrap().unwrap();
    let id = t.db.legs(uid(&t, "alice")).unwrap()[0].id;
    for (p, forms) in [("/data".to_string(), 1), (format!("/data?edit={id}"), 2)] {
        let r = send(&t, get(&p, Some(&a))).await;
        assert_eq!(r.status, StatusCode::OK);
        // one datalist each, shared by the add and edit forms
        assert_eq!(r.body.matches("<datalist id=\"dl-airline\">").count(), 1, "{p}");
        assert_eq!(r.body.matches("<datalist id=\"dl-aircraft\">").count(), 1, "{p}");
        assert_eq!(r.body.matches("list=\"dl-airline\"").count(), forms, "{p}");
        assert_eq!(r.body.matches("list=\"dl-aircraft\"").count(), forms, "{p}");
        assert!(r.body.contains("<option value=\"Japan Airlines\">"), "{p}");
        assert!(r.body.contains("<option value=\"Boeing 777-300ER\">"), "{p}");
        assert!(!r.body.contains("<option value=\"_about\">"), "{p}");
    }
}

#[tokio::test]
async fn robots_and_noindex_headers() {
    let t = setup();
    let r = send(&t, get("/robots.txt", None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body, "User-agent: *\nDisallow: /");
    let a = signup(&t, "alice").await;
    for (p, c) in [("/robots.txt", None), ("/", None), ("/nope", None), ("/static/forms.css", None), ("/data", Some(a.as_str()))] {
        let r = send(&t, get(p, c)).await;
        assert_eq!(r.headers["x-robots-tag"], "noindex, nofollow", "{p}");
        assert_eq!(r.headers["referrer-policy"], "same-origin", "{p}");
        assert_eq!(r.headers["x-content-type-options"], "nosniff", "{p}");
        assert_eq!(r.headers["x-frame-options"], "DENY", "{p}");
    }
    // no-referrer would make browsers send `Origin: null` on same-origin form POSTs
    assert!(send(&t, get("/", None)).await.body.contains(r#"<meta name="referrer" content="same-origin">"#));
    let r = send(&t, post("/login", None, Some("https://evil.example"), "")).await;
    assert_eq!(r.headers["x-robots-tag"], "noindex, nofollow");
}

// ---------------------------------------------------------------- extra

#[tokio::test]
async fn legs_crud_scoped_to_owner() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let b = signup(&t, "bob").await;
    assert_eq!(send(&t, form("/legs", Some(&a), &leg_form("AliceAir"))).await.status, StatusCode::SEE_OTHER);
    let id = t.db.legs(uid(&t, "alice")).unwrap()[0].id;

    // bob cannot see, edit or delete alice's leg
    assert!(!send(&t, get("/data", Some(&b))).await.body.contains("AliceAir"));
    assert!(!send(&t, get(&format!("/data?edit={id}"), Some(&b))).await.body.contains("AliceAir"));
    assert!(!send(&t, get("/data.json", Some(&b))).await.body.contains("AliceAir"));
    assert!(!send(&t, get("/data/export.csv", Some(&b))).await.body.contains("AliceAir"));
    let r = send(&t, form(&format!("/legs/{id}"), Some(&b), &leg_form("BobAir"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    let r = send(&t, form(&format!("/legs/{id}/delete"), Some(&b), "")).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap()[0].airline, "AliceAir");
    assert_eq!(send(&t, form("/legs/abc/delete", Some(&a), "")).await.status, StatusCode::NOT_FOUND);

    // alice edits (validation error -> 400 with message), then deletes
    let r = send(&t, form(&format!("/legs/{id}"), Some(&a), &leg_form("AliceAir").replace("to=NRT", "to=LAX"))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("from and to must differ"), "{}", r.body);
    let r = send(&t, form(&format!("/legs/{id}"), Some(&a), &leg_form("Alice Two"))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert_eq!(r.location(), "/data");
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap()[0].airline, "Alice Two");
    let r = send(&t, get("/data.json", Some(&a))).await;
    assert!(r.body.contains("Alice Two"));
    assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");
    assert!(r.headers[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    let r = send(&t, form(&format!("/legs/{id}/delete"), Some(&a), "")).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert!(t.db.legs(uid(&t, "alice")).unwrap().is_empty());
}

#[tokio::test]
async fn seat_and_cabin_from_form_to_data_json() {
    let t = setup();
    let a = signup(&t, "alice").await;
    // a form without the new fields (an old cached page) still works: no seat
    assert_eq!(send(&t, form("/legs", Some(&a), &leg_form("NoSeat Air"))).await.status, StatusCode::SEE_OTHER);
    let r = send(&t, form("/legs", Some(&a), &format!("{}&seat=023k&cabin=J", leg_form("Seat Air")))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    let legs = t.db.legs(uid(&t, "alice")).unwrap();
    let l = legs.iter().find(|l| l.airline == "Seat Air").unwrap();
    assert_eq!((l.seat.as_deref(), l.cabin.as_deref()), (Some("23K"), Some("J")));
    assert!(legs.iter().find(|l| l.airline == "NoSeat Air").unwrap().seat.is_none());
    let j: serde_json::Value = serde_json::from_str(&send(&t, get("/data.json", Some(&a))).await.body).unwrap();
    let seated: Vec<_> = j["legs"].as_array().unwrap().iter().filter(|l| l.get("seat").is_some()).collect();
    assert_eq!(seated.len(), 1);
    assert_eq!((seated[0]["seat"].as_str(), seated[0]["cabin"].as_str()), (Some("23K"), Some("J")));
    // shown in the table and the edit form; exported
    let id = l.id;
    let body = send(&t, get(&format!("/data?edit={id}"), Some(&a))).await.body;
    assert!(body.contains("<td>23K J</td>") && body.contains(r#"name="seat" value="23K""#) && body.contains(r#"<option value="J" selected>"#), "{body}");
    assert!(send(&t, get("/data/export.csv", Some(&a))).await.body.contains(",23K,J\n"));
    // bad seat -> 400, nothing changed; clearing the seat removes it
    let r = send(&t, form(&format!("/legs/{id}"), Some(&a), &format!("{}&seat=K23&cabin=", leg_form("Seat Air")))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("invalid seat"), "{}", r.body);
    let r = send(&t, form(&format!("/legs/{id}"), Some(&a), &format!("{}&seat=&cabin=", leg_form("Seat Air")))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER);
    assert!(!send(&t, get("/data.json", Some(&a))).await.body.contains("\"seat\""));
}

#[tokio::test]
async fn model_livery_requests() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let ok = "wants=model&aircraft=Boeing+727&airline=Delta&note=line1%0Aline2";
    let r = send(&t, form("/requests", Some(&a), ok)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.body, r#"{"stored":true}"#);
    assert_eq!(send(&t, form("/requests", Some(&a), ok)).await.body, r#"{"stored":false}"#);
    let rows = t.db.requests(0).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].username.as_str(), rows[0].note.as_str()), ("alice", "line1 line2"));
    for bad in ["wants=all&aircraft=X&airline=Y", "wants=model&aircraft=&airline=Y", "wants=livery&aircraft=X&airline=",
                "wants=model&aircraft=%3Cb%3E&airline=Y", &format!("wants=model&aircraft=X&airline=Y&note={}", "n".repeat(301))] {
        assert_eq!(send(&t, form("/requests", Some(&a), bad)).await.status, StatusCode::BAD_REQUEST, "{bad}");
    }
    // no session, or a share link: nothing stored
    assert_eq!(send(&t, form("/requests", None, ok)).await.status, StatusCode::NOT_FOUND);
    let tok = make_share(&t, &a).await;
    assert_eq!(send(&t, form(&format!("/s/{tok}/requests"), None, ok)).await.status, StatusCode::NOT_FOUND);
    assert_eq!(t.db.requests(0).unwrap().len(), 1);
}

#[tokio::test]
async fn disabled_user_session_dead() {
    let t = setup();
    let a = signup(&t, "alice").await;
    t.db.set_disabled("alice", true).unwrap();
    assert_eq!(send(&t, get("/data", Some(&a))).await.status, StatusCode::NOT_FOUND);
    assert!(send(&t, login_req("alice", PW, "7.7.7.7")).await.session_cookie().is_none());
}

#[tokio::test]
async fn shell_without_marker_gets_header_after_body() {
    let t = setup();
    std::fs::write(t._dir.path().join("shell.html"), "<html><BODY class=\"x\"><p>NEW</p></BODY></html>").unwrap();
    let a = signup(&t, "alice").await;
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    let r = send(&t, get("/", Some(&a))).await;
    let i = r.body.find("<BODY class=\"x\">").unwrap() + "<BODY class=\"x\">".len();
    assert!(r.body[i..].contains("Log out") && r.body[i..].find("Log out").unwrap() < r.body[i..].find("<p>NEW</p>").unwrap());
    let tok = make_share(&t, &a).await;
    let r = send(&t, get(&format!("/s/{tok}/"), None)).await;
    assert!(r.body.contains("<p>NEW</p>") && !r.body.contains("Log out"));
}

#[tokio::test]
async fn invite_with_preload_lands_with_flights() {
    let t = setup();
    let tok = t.db.create_invite("carol", InviteKind::Invite).unwrap();
    assert_eq!(t.db.preload_invite("carol", &[leg("PreloadAir")]).unwrap(), Ok(1));
    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=carol&password={PW}&password2={PW}"))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", r.body);
    let cookie = r.session_cookie().unwrap().split(';').next().unwrap().to_string();
    let r = send(&t, get("/data.json", Some(&cookie))).await;
    assert_eq!(r.status, StatusCode::OK);
    assert!(r.body.contains("JL5"), "{}", r.body);
}

// ---------------------------------------------------------------- body limits, timeouts, load shedding (B1)

/// A request body that never sends anything (a client that stalls mid-upload).
struct Stalled;

impl axum::body::HttpBody for Stalled {
    type Data = axum::body::Bytes;
    type Error = std::convert::Infallible;
    fn poll_frame(
        self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<http_body::Frame<Self::Data>, Self::Error>>> {
        std::task::Poll::Pending
    }
}

fn stalled_login() -> Request<Body> {
    Request::post("/login")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .header(header::ORIGIN, BASE)
        .header(header::CONTENT_LENGTH, "100")
        .body(Body::new(Stalled))
        .unwrap()
}

#[tokio::test]
async fn oversized_form_body_404() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let pad = "a".repeat(9 * 1024);
    let r = send(&t, form("/legs", Some(&a), &format!("{}&pad={pad}", leg_form("Big Air")))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.body, NOTFOUND);
    assert!(t.db.legs(uid(&t, "alice")).unwrap().is_empty());
    // the password forms take 32 KiB (long non-ASCII passwords), not more
    let big = "a".repeat(33 * 1024);
    let r = send(&t, form("/login", None, &format!("username=alice&password={PW}&pad={big}"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert_eq!(r.body, NOTFOUND);
    let tok = t.db.create_invite("x", InviteKind::Invite).unwrap();
    let r = send(&t, form(&format!("/invite/{tok}"), None, &format!("username=bob&password={PW}&password2={PW}&pad={big}"))).await;
    assert_eq!(r.status, StatusCode::NOT_FOUND);
    assert!(t.db.user_by_name("bob").unwrap().is_none());
    // a normal-sized form still works
    let r = send(&t, form("/legs", Some(&a), &leg_form("Small Air"))).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", r.body);
}

#[tokio::test]
async fn import_accepts_1_5_mb() {
    let t = setup();
    let a = signup(&t, "alice").await;
    // 4000 rows padded with spaces (trimmed by the CSV reader): ~1.5 MB
    let mut csv = String::from("date,flight,airline,from,to,aircraft,status,trip\n");
    let pad = " ".repeat(330);
    for i in 0..4000 {
        csv.push_str(&format!("2025-01-10,F{i},JAL,JFK,HND,{pad},flown,\n"));
    }
    assert!(csv.len() > 1_400_000 && csv.len() < 1_700_000, "{}", csv.len());
    let (ct, body) = multipart(&csv, "add");
    let req = Request::post("/data/import")
        .header(header::CONTENT_TYPE, ct)
        .header(header::ORIGIN, BASE)
        .header(header::COOKIE, &a)
        .body(Body::from(body))
        .unwrap();
    let r = send(&t, req).await;
    assert_eq!(r.status, StatusCode::SEE_OTHER, "{}", &r.body[..r.body.len().min(500)]);
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 4000);
}

#[tokio::test(start_paused = true)]
async fn stalled_body_times_out() {
    let t = setup();
    let r = tokio::time::timeout(std::time::Duration::from_secs(60), send(&t, stalled_login())).await;
    let r = r.expect("a stalled body must not hold the request open for a minute");
    assert!(r.status == StatusCode::REQUEST_TIMEOUT || r.status == StatusCode::NOT_FOUND, "{}", r.status);
    assert_eq!(r.headers.get("x-robots-tag").unwrap(), "noindex, nofollow");
}

#[tokio::test]
async fn overload_sheds_with_503() {
    let t = setup();
    // 8 requests stuck reading their bodies take every slot
    let stuck: Vec<_> = (0..8).map(|_| tokio::spawn(t.router.clone().oneshot(stalled_login()))).collect();
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let r = tokio::time::timeout(std::time::Duration::from_secs(5), send(&t, get("/robots.txt", None)))
        .await
        .expect("the 9th request must be refused at once, not queued");
    assert_eq!(r.status, StatusCode::SERVICE_UNAVAILABLE);
    assert!(r.body.len() < 200 && !r.body.contains("alice"), "{}", r.body);
    assert_eq!(r.headers.get("x-robots-tag").unwrap(), "noindex, nofollow");
    for h in stuck {
        h.abort();
    }
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert_eq!(send(&t, get("/robots.txt", None)).await.status, StatusCode::OK);
}

// ---------------------------------------------------------------- per-user leg cap (B3)

fn many_legs(n: usize) -> Vec<Leg> {
    (0..n).map(|i| Leg { flight: format!("C{i}"), ..leg("CapAir") }).collect()
}

#[tokio::test]
async fn leg_cap_on_add_form() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let _ = t.db.import(uid(&t, "alice"), &many_legs(5000), tomotravel::db::ImportMode::Replace).unwrap().unwrap();
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 5000);
    let r = send(&t, form("/legs", Some(&a), &leg_form("One Too Many"))).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("5000"), "{}", &r.body[..r.body.len().min(2000)]);
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 5000);
}

#[tokio::test]
async fn leg_cap_on_import() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let _ = t.db.import(uid(&t, "alice"), &many_legs(4999), tomotravel::db::ImportMode::Replace).unwrap().unwrap();
    let csv = "date,flight,airline,from,to,aircraft,status,trip\n2025-01-10,N1,JAL,JFK,HND,,flown,\n2025-01-11,N2,JAL,HND,JFK,,flown,\n";
    let (ct, body) = multipart(csv, "add");
    let req = Request::post("/data/import")
        .header(header::CONTENT_TYPE, ct)
        .header(header::ORIGIN, BASE)
        .header(header::COOKIE, &a)
        .body(Body::from(body))
        .unwrap();
    let r = send(&t, req).await;
    assert_eq!(r.status, StatusCode::BAD_REQUEST);
    assert!(r.body.contains("5000"), "{}", &r.body[..r.body.len().min(2000)]);
    assert_eq!(t.db.legs(uid(&t, "alice")).unwrap().len(), 4999);
}

#[tokio::test]
async fn leg_cap_on_preload() {
    let t = setup();
    let _tok = t.db.create_invite("dave", InviteKind::Invite).unwrap();
    assert!(t.db.preload_invite("dave", &many_legs(5001)).unwrap().is_err(), "preload over the cap accepted");
}

// ---------------------------------------------------------------- shell cache (B6)

#[tokio::test]
async fn shell_served_gzipped_from_cache_and_reloaded_on_change() {
    use std::io::Read;
    let t = setup();
    let a = signup(&t, "alice").await;
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    let tok = make_share(&t, &a).await;
    let gz = |path: &str, cookie: Option<&str>| {
        let mut b = Request::get(path).header(header::ACCEPT_ENCODING, "gzip");
        if let Some(c) = cookie {
            b = b.header(header::COOKIE, c);
        }
        b.body(Body::empty()).unwrap()
    };
    async fn raw(t: &T, req: Request<Body>) -> (HeaderMap, Vec<u8>) {
        let r = t.router.clone().oneshot(req).await.unwrap();
        let h = r.headers().clone();
        (h, r.into_body().collect().await.unwrap().to_bytes().to_vec())
    }
    let gunzip = |b: &[u8]| {
        let mut s = String::new();
        flate2::read::GzDecoder::new(b).read_to_string(&mut s).unwrap();
        s
    };
    for _ in 0..2 {
        let (h, b) = raw(&t, gz("/", Some(&a))).await;
        assert_eq!(h[header::CONTENT_ENCODING], "gzip");
        assert_eq!(h[header::VARY], "accept-encoding");
        let html = gunzip(&b);
        assert!(html.contains("<p>SHELL</p>") && html.contains("Log out"), "{html}");
        let (h, b) = raw(&t, gz(&format!("/s/{tok}/"), None)).await;
        assert_eq!(h[header::CONTENT_ENCODING], "gzip");
        let html = gunzip(&b);
        assert!(html.contains("<p>SHELL</p>") && !html.contains("Log out") && !html.contains("TT_HEADER"), "{html}");
    }
    // no gzip: plain html, same content
    let r = send(&t, get("/", Some(&a))).await;
    assert!(r.headers.get(header::CONTENT_ENCODING).is_none());
    assert!(r.body.contains("<p>SHELL</p>") && r.body.contains("Log out"));
    // a redeployed shell is picked up without a restart
    std::fs::write(t._dir.path().join("shell.html"), "<html><body><!--TT_HEADER--><p>REDEPLOYED SHELL</p></body></html>").unwrap();
    let (_, b) = raw(&t, gz("/", Some(&a))).await;
    assert!(gunzip(&b).contains("REDEPLOYED"));
    let r = send(&t, get(&format!("/s/{tok}/"), None)).await;
    assert!(r.body.contains("REDEPLOYED") && !r.body.contains("Log out"));
}

fn raw_post(path: &str, cookie: Option<&str>, origin: &str, mime: &str, body: &[u8]) -> Request<Body> {
    let mut b = Request::post(path).header(header::CONTENT_TYPE, mime).header(header::ORIGIN, origin);
    if let Some(c) = cookie {
        b = b.header(header::COOKIE, c);
    }
    b.body(Body::from(body.to_vec())).unwrap()
}

#[tokio::test]
async fn stamp_books_are_separate_and_need_a_login() {
    let t = setup();
    let (a, b) = (signup(&t, "alice").await, signup(&t, "bob").await);
    let js = "application/json";
    assert_eq!(send(&t, get("/book", Some(&a))).await.body, r#"{"rev":0,"book":null}"#);
    let r = send(&t, raw_post("/book/img", Some(&a), BASE, "image/png", b"PNG1")).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let id = r.body.trim_start_matches(r#"{"id":""#).trim_end_matches(r#""}"#).to_string();
    let book = format!(r#"{{"img":"img:{id}"}}"#);
    assert_eq!(send(&t, raw_post("/book?rev=0", Some(&a), BASE, js, book.as_bytes())).await.body, r#"{"rev":1}"#);
    assert_eq!(send(&t, get("/book", Some(&a))).await.body, format!(r#"{{"rev":1,"book":{book}}}"#));
    let r = send(&t, get(&format!("/book/img/{id}"), Some(&a))).await;
    assert_eq!((r.status, r.body.as_str()), (StatusCode::OK, "PNG1"));
    assert_eq!(r.headers[header::CONTENT_TYPE], "image/png");
    assert!(r.headers[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("sandbox"));
    // bob sees none of it, and writing his own changes nothing of hers
    assert_eq!(send(&t, get("/book", Some(&b))).await.body, r#"{"rev":0,"book":null}"#);
    assert_eq!(send(&t, get(&format!("/book/img/{id}"), Some(&b))).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&t, raw_post("/book?rev=0", Some(&b), BASE, js, b"{}")).await.status, StatusCode::OK);
    assert!(send(&t, get("/book", Some(&a))).await.body.contains(&id));
    // no login: the same 404 as any unknown page; nor from another site
    for r in [get("/book", None), get(&format!("/book/img/{id}"), None), raw_post("/book?rev=1", None, BASE, js, b"{}"), raw_post("/book/img", None, BASE, "image/png", b"x")] {
        let r = send(&t, r).await;
        assert_eq!((r.status, r.body.as_str()), (StatusCode::NOT_FOUND, NOTFOUND));
    }
    assert_eq!(send(&t, raw_post("/book?rev=1", Some(&a), "https://evil.example", js, b"{}")).await.status, StatusCode::NOT_FOUND);
    // a share link shows flights, never the book
    let tok = make_share(&t, &a).await;
    assert_eq!(send(&t, get(&format!("/s/{tok}/book"), None)).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn stamp_book_refuses_old_revisions_and_bad_bodies() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let js = "application/json";
    assert_eq!(send(&t, raw_post("/book?rev=0", Some(&a), BASE, js, br#"{"n":1}"#)).await.status, StatusCode::OK);
    assert_eq!(send(&t, raw_post("/book?rev=0", Some(&a), BASE, js, br#"{"n":2}"#)).await.status, StatusCode::CONFLICT);
    for bad in [&b"[1]"[..], b"{", b"", b"\xff"] {
        assert_eq!(send(&t, raw_post("/book?rev=1", Some(&a), BASE, js, bad)).await.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(send(&t, get("/book", Some(&a))).await.body, r#"{"rev":1,"book":{"n":1}}"#);
    for mime in ["text/html", "image/gif", ""] {
        assert_eq!(send(&t, raw_post("/book/img", Some(&a), BASE, mime, b"x")).await.status, StatusCode::BAD_REQUEST, "{mime}");
    }
    let big = vec![b'x'; 2 * 1024 * 1024 + 256 * 1024 + 1];
    assert_eq!(send(&t, raw_post("/book/img", Some(&a), BASE, "image/png", &big)).await.status, StatusCode::PAYLOAD_TOO_LARGE);
    // the room for pictures is limited
    let id = t.db.user_by_name("alice").unwrap().unwrap().id;
    let mut n = 0u8;
    while t.db.add_book_img(id, "image/png", &vec![n; 2 * 1024 * 1024]).unwrap().is_some() { n += 1 }
    assert_eq!(n, 20);
    assert_eq!(send(&t, raw_post("/book/img", Some(&a), BASE, "image/png", b"one more")).await.status, StatusCode::INSUFFICIENT_STORAGE);
}

#[tokio::test]
async fn guide_shows_until_it_is_closed_once() {
    let t = setup();
    let (a, b) = (signup(&t, "alice").await, signup(&t, "bob").await);
    for c in [&a, &b] {
        assert_eq!(send(&t, form("/legs", Some(c), &leg_form("ANA"))).await.status, StatusCode::SEE_OTHER);
        assert!(send(&t, get("/", Some(c))).await.body.contains("/static/guide.js"));
    }
    // looking does not count as closing; not from another site or without a login either
    assert_eq!(send(&t, raw_post("/guide", None, BASE, "text/plain", b"")).await.status, StatusCode::NOT_FOUND);
    assert_eq!(send(&t, raw_post("/guide", Some(&a), "https://evil.example", "text/plain", b"")).await.status, StatusCode::NOT_FOUND);
    assert!(send(&t, get("/", Some(&a))).await.body.contains("/static/guide.js"));
    assert_eq!(send(&t, raw_post("/guide", Some(&a), BASE, "text/plain", b"")).await.status, StatusCode::NO_CONTENT);
    let r = send(&t, get("/", Some(&a))).await;
    assert!(!r.body.contains("guide.js") && r.body.contains("Log out"));
    assert!(send(&t, get("/", Some(&b))).await.body.contains("/static/guide.js"), "bob has his own");
    let tok = make_share(&t, &b).await;
    assert!(!send(&t, get(&format!("/s/{tok}/"), None)).await.body.contains("guide.js"), "never on a shared page");
    assert!(send(&t, get("/static/guide.js", None)).await.body.contains("showModal"));
}

#[tokio::test]
async fn can_be_installed_as_an_app() {
    let t = setup();
    std::fs::write(t._dir.path().join("shell.html"), "<html><head><title>x</title></head><body><!--TT_HEADER--><p>SHELL</p></body></html>").unwrap();
    let r = send(&t, get("/manifest.webmanifest", None)).await;
    assert_eq!((r.status, r.headers[header::CONTENT_TYPE].to_str().unwrap()), (StatusCode::OK, "application/manifest+json"));
    let m: serde_json::Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!((m["display"].as_str(), m["scope"].as_str(), m["start_url"].as_str()), (Some("standalone"), Some("/"), Some("/")));
    let mut icons: Vec<&str> = m["icons"].as_array().unwrap().iter().map(|i| i["src"].as_str().unwrap()).collect();
    icons.push("/static/icon-180.png");
    for i in icons {
        let r = send(&t, get(i, None)).await;
        assert_eq!((r.status, r.headers[header::CONTENT_TYPE].to_str().unwrap()), (StatusCode::OK, "image/png"), "{i}");
    }
    // the login page, the forms pages and the map: all belong to the app
    assert!(send(&t, get("/", None)).await.body.contains("rel=\"manifest\""));
    let a = signup(&t, "alice").await;
    let r = send(&t, get("/data", Some(&a))).await;
    assert!(r.body.contains("rel=\"manifest\"") && r.body.contains("id=\"tt-app\"") && r.body.contains("/static/app.js"));
    t.db.add_leg(uid(&t, "alice"), &leg("AliceAir")).unwrap().unwrap();
    let r = send(&t, get("/", Some(&a))).await;
    assert!(r.body.find("rel=\"manifest\"").unwrap() < r.body.find("</head>").unwrap() && r.body.contains("id=\"tt-app\""));
    // a shared page is not the visitor's app
    let tok = make_share(&t, &a).await;
    let r = send(&t, get(&format!("/s/{tok}/"), None)).await;
    assert!(r.body.contains("SHELL") && !r.body.contains("manifest") && !r.body.contains("tt-app"));
}

// ---- sharing one stamp book by link ----

const JS: &str = "application/json";

async fn share_book(t: &T, cookie: &str, body: &str) -> Resp {
    send(t, raw_post("/book/share", Some(cookie), BASE, JS, body.as_bytes())).await
}

/// The token in `{"url":".../stampbook/#b=TOKEN"}`: after the #, so it never reaches a server log.
fn book_token(r: &Resp) -> String {
    let v: serde_json::Value = serde_json::from_str(&r.body).unwrap();
    let tok = v["url"].as_str().unwrap().strip_prefix(&format!("{BASE}/stampbook/#b=")).expect("link to the stamp book").to_string();
    assert_eq!(tok.len(), 43);
    tok
}

#[tokio::test]
async fn shared_book_opens_without_a_login() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let r = share_book(&t, &a, r#"{"name":"Japan","book":{"pages":[1]}}"#).await;
    assert_eq!(r.status, StatusCode::OK, "{}", r.body);
    let r = send(&t, get(&format!("/s/b/{}", book_token(&r)), None)).await;
    assert_eq!(r.status, StatusCode::OK);
    assert_eq!(r.headers[header::CACHE_CONTROL], "no-store");
    let v: serde_json::Value = serde_json::from_str(&r.body).unwrap();
    assert_eq!(v, serde_json::json!({"by":"alice","mine":false,"name":"Japan","book":{"pages":[1]}}));
}

#[tokio::test]
async fn shared_book_knows_its_owner() {
    let t = setup();
    let (a, b) = (signup(&t, "alice").await, signup(&t, "bobby").await);
    let url = format!("/s/b/{}", book_token(&share_book(&t, &a, r#"{"name":"Japan","book":{}}"#).await));
    assert!(send(&t, get(&url, Some(&a))).await.body.contains(r#""mine":true"#));
    assert!(send(&t, get(&url, Some(&b))).await.body.contains(r#""mine":false"#));
}

#[tokio::test]
async fn sharing_again_with_the_token_updates_the_same_link() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let tok = book_token(&share_book(&t, &a, r#"{"name":"Japan","book":{"n":1}}"#).await);
    let r = share_book(&t, &a, &format!(r#"{{"token":"{tok}","name":"Japan","book":{{"n":2}}}}"#)).await;
    assert_eq!(book_token(&r), tok);
    assert!(send(&t, get(&format!("/s/b/{tok}"), None)).await.body.contains(r#"{"n":2}"#));
}

#[tokio::test]
async fn nobody_else_can_change_or_stop_a_shared_book() {
    let t = setup();
    let (a, b) = (signup(&t, "alice").await, signup(&t, "bobby").await);
    let tok = book_token(&share_book(&t, &a, r#"{"name":"Japan","book":{"n":1}}"#).await);
    let mine = format!(r#"{{"token":"{tok}","name":"x","book":{{}}}}"#);
    assert_eq!(share_book(&t, &b, &mine).await.status, StatusCode::NOT_FOUND);
    let off = |c: Option<&str>, o: &str| raw_post("/book/share/off", c, o, JS, format!(r#"{{"token":"{tok}"}}"#).as_bytes());
    for r in [off(Some(&b), BASE), off(None, BASE), off(Some(&a), "https://evil.example"), raw_post("/book/share", None, BASE, JS, mine.as_bytes())] {
        send(&t, r).await;
    }
    assert!(send(&t, get(&format!("/s/b/{tok}"), None)).await.body.contains(r#"{"n":1}"#));
}

#[tokio::test]
async fn a_stopped_link_is_gone() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let tok = book_token(&share_book(&t, &a, r#"{"name":"Japan","book":{}}"#).await);
    let r = send(&t, raw_post("/book/share/off", Some(&a), BASE, JS, format!(r#"{{"token":"{tok}"}}"#).as_bytes())).await;
    assert_eq!(r.status, StatusCode::NO_CONTENT);
    let r = send(&t, get(&format!("/s/b/{tok}"), None)).await;
    assert_eq!((r.status, r.body.as_str()), (StatusCode::NOT_FOUND, NOTFOUND));
    assert_eq!(share_book(&t, &a, &format!(r#"{{"token":"{tok}","name":"Japan","book":{{}}}}"#)).await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn shared_book_gives_only_its_own_pictures() {
    let t = setup();
    let a = signup(&t, "alice").await;
    let uid = uid(&t, "alice");
    let shown = t.db.add_book_img(uid, "image/png", b"SHOWN").unwrap().unwrap();
    let hidden = t.db.add_book_img(uid, "image/png", b"HIDDEN").unwrap().unwrap();
    let tok = book_token(&share_book(&t, &a, &format!(r#"{{"name":"Japan","book":{{"bg":"img:{shown}"}}}}"#)).await);
    let r = send(&t, get(&format!("/s/b/{tok}/img/{shown}"), None)).await;
    assert_eq!((r.status, r.body.as_str()), (StatusCode::OK, "SHOWN"));
    assert!(r.headers[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("sandbox"));
    for id in [hidden.as_str(), "img", "", "%25"] {
        assert_eq!(send(&t, get(&format!("/s/b/{tok}/img/{id}"), None)).await.status, StatusCode::NOT_FOUND, "{id}");
    }
}

#[tokio::test]
async fn sharing_refuses_bad_bodies() {
    let t = setup();
    let a = signup(&t, "alice").await;
    for bad in ["", "{", "[]", r#"{"name":"Japan"}"#, r#"{"name":"","book":{}}"#, r#"{"name":"Japan","book":[1]}"#, r#"{"name":1,"book":{}}"#] {
        assert_eq!(share_book(&t, &a, bad).await.status, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn shared_books_are_limited_in_number() {
    let t = setup();
    let a = signup(&t, "alice").await;
    for _ in 0..100 {
        assert_eq!(share_book(&t, &a, r#"{"name":"Japan","book":{}}"#).await.status, StatusCode::OK);
    }
    assert_eq!(share_book(&t, &a, r#"{"name":"Japan","book":{}}"#).await.status, StatusCode::INSUFFICIENT_STORAGE);
}
