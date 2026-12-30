//! The shell (owner view with header bar, share view without) and data.json.
use super::{auth, see_other, AppError, AppState, MaybeOwner, Owner, Res, Seg};
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap};
use axum::response::{Html, IntoResponse, Response};
use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

const MARKER: &str = "<!--TT_HEADER-->";

/// Inline styles: the shell does not load forms.css.
const HEADER: &str = concat!(
    r#"<nav id="tt-header" style="position:fixed;right:12px;bottom:12px;z-index:1000;display:flex;gap:10px;align-items:center;"#,
    r#"padding:6px 12px;border-radius:10px;background:rgba(255,255,255,.9);color:#1b1f24;border:1px solid #d5dbe2;"#,
    r#"box-shadow:0 6px 24px rgba(20,30,45,.14);font:13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif">"#,
    r#"<a href="/data" style="color:#257de0;text-decoration:none;font-weight:600">My data</a>"#,
    r#"<a href="/share" style="color:#257de0;text-decoration:none;font-weight:600">Share</a>"#,
    r#"<button type="button" id="tt-app" hidden style="font:inherit;font-weight:600;color:#257de0;background:none;border:0;padding:0;cursor:pointer">Get the app</button>"#,
    r#"<form method="post" action="/logout" style="margin:0"><button type="submit" style="font:inherit;color:#5b6470;"#,
    r#"background:none;border:1px solid #d5dbe2;border-radius:8px;padding:2px 8px;cursor:pointer">Log out</button></form></nav><script src="/static/app.js" defer></script>"#,
);

/// In the head of the owner view, so the site can be installed as an app. Not on shared pages: those are a visitor's.
const APP_HEAD: &str = include_str!("../../templates/app_head.html");

/// After the header for users who have not closed the quick guide to the stamp book yet.
const GUIDE: &str = r#"<script src="/static/guide.js" defer></script>"#;

/// Owner view: marker -> header; no marker -> header right after `<body ...>`.
fn with_header(shell: &str) -> String {
    if shell.contains(MARKER) {
        return shell.replacen(MARKER, HEADER, 1);
    }
    let lower = shell.to_ascii_lowercase(); // same byte offsets
    match lower.find("<body").and_then(|b| lower[b..].find('>').map(|e| b + e + 1)) {
        Some(i) => format!("{}{HEADER}{}", &shell[..i], &shell[i..]),
        None => format!("{HEADER}{shell}"),
    }
}

/// One view of the shell: as is and gzipped (served pre-compressed; CompressionLayer skips a response that
/// already has Content-Encoding).
struct Variant {
    raw: Bytes,
    gz: Bytes,
}

impl Variant {
    fn new(html: String) -> std::io::Result<Variant> {
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(html.as_bytes())?;
        Ok(Variant { gz: Bytes::from(e.finish()?), raw: Bytes::from(html) })
    }
}

/// The shell file, read once per (mtime, length): share view (marker removed), owner view (header in) and the
/// owner view that also shows the guide.
pub struct Shell {
    key: (Option<SystemTime>, u64),
    share: Variant,
    owner: Variant,
    guide: Variant,
}

/// Last read shell. Max redeploys the shell without restarting the app: a new mtime or length reloads it.
#[derive(Clone, Default)]
pub struct ShellCache(Arc<Mutex<Option<Arc<Shell>>>>);

fn shell(st: &AppState) -> Result<Arc<Shell>, AppError> {
    let path = st.shell_path.clone();
    let err = |e: std::io::Error| AppError::Internal(format!("shell {}: {e}", path.display()));
    let meta = std::fs::metadata(&path).map_err(err)?;
    let key = (meta.modified().ok(), meta.len());
    let cache = &st.shell_cache.0;
    if let Some(s) = cache.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|s| s.key == key) {
        return Ok(s.clone());
    }
    // Read after the stat: the content is never older than the key, so a change is never missed.
    let raw = std::fs::read_to_string(&path).map_err(err)?;
    let owner = with_header(&raw).replacen("</head>", &format!("{APP_HEAD}</head>"), 1);
    let s = Arc::new(Shell {
        key,
        share: Variant::new(raw.replace(MARKER, "")).map_err(err)?,
        guide: Variant::new(owner.replacen(HEADER, &format!("{HEADER}{GUIDE}"), 1)).map_err(err)?,
        owner: Variant::new(owner).map_err(err)?,
    });
    *cache.lock().unwrap_or_else(|e| e.into_inner()) = Some(s.clone());
    Ok(s)
}

/// Accept-Encoding lists gzip (or *) without q=0.
fn accepts_gzip(h: &HeaderMap) -> bool {
    h.get_all(header::ACCEPT_ENCODING).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(',')).any(|item| {
        let mut parts = item.split(';').map(str::trim);
        let name = parts.next().unwrap_or("").to_ascii_lowercase();
        let q0 = parts.any(|p| p.strip_prefix("q=").is_some_and(|q| q.trim().parse::<f32>().is_ok_and(|q| q <= 0.0)));
        (name == "gzip" || name == "*") && !q0
    })
}

fn shell_response(v: &Variant, h: &HeaderMap) -> Response {
    let common = [(header::CACHE_CONTROL, "no-store"), (header::VARY, "accept-encoding")];
    if accepts_gzip(h) {
        (common, [(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CONTENT_ENCODING, "gzip")], v.gz.clone()).into_response()
    } else {
        (common, Html(v.raw.clone())).into_response()
    }
}

fn json_no_store(body: String) -> axum::response::Response {
    ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body).into_response()
}

pub async fn root(State(st): State<AppState>, MaybeOwner(o): MaybeOwner, h: HeaderMap) -> Res {
    let Some(o) = o else { return auth::login_page(axum::http::StatusCode::OK, None, String::new()) };
    if st.db.legs(o.id)?.is_empty() {
        return Ok(see_other("/data"));
    }
    let s = shell(&st)?;
    Ok(shell_response(if st.db.guide_seen(o.id)? { &s.owner } else { &s.guide }, &h))
}

/// The guide was closed: it does not come back.
pub async fn guide_seen(State(st): State<AppState>, o: Owner) -> Res {
    st.db.set_guide_seen(o.id)?;
    Ok(axum::http::StatusCode::NO_CONTENT.into_response())
}

pub async fn data_json(State(st): State<AppState>, o: Owner) -> Res {
    Ok(json_no_store(st.db.data_json(o.id)?))
}

fn share_owner(st: &AppState, t: &str) -> Result<i64, AppError> {
    st.db.share_user(t)?.ok_or(AppError::NotFound)
}

pub async fn share_shell(State(st): State<AppState>, Seg(t): Seg<String>, h: HeaderMap) -> Res {
    share_owner(&st, &t)?;
    Ok(shell_response(&shell(&st)?.share, &h))
}

pub async fn share_data(State(st): State<AppState>, Seg(t): Seg<String>) -> Res {
    let uid = share_owner(&st, &t)?;
    Ok(json_no_store(st.db.data_json(uid)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn header_injection() {
        assert_eq!(with_header("<body>a<!--TT_HEADER-->b"), format!("<body>a{HEADER}b"));
        assert_eq!(with_header("<html><Body class=x>b"), format!("<html><Body class=x>{HEADER}b"));
        assert_eq!(with_header("b"), format!("{HEADER}b"));
    }

    #[test]
    fn accept_encoding() {
        let h = |v: &str| {
            let mut m = HeaderMap::new();
            m.insert(header::ACCEPT_ENCODING, v.parse().unwrap());
            m
        };
        assert!(accepts_gzip(&h("gzip, deflate, br")));
        assert!(accepts_gzip(&h("br;q=1.0, GZIP;q=0.5")));
        assert!(accepts_gzip(&h("*")));
        assert!(!accepts_gzip(&h("gzip;q=0")));
        assert!(!accepts_gzip(&h("br, deflate")));
        assert!(!accepts_gzip(&HeaderMap::new()));
    }
}
