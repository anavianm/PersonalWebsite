//! HTTP layer: router, middleware, shared extractors and error handling.
//!
//! Rules: every not-found / unauthorised / revoked case is the same 404 (`templates/notfound.html`);
//! internal errors are a generic 500. Every POST must carry `Origin` == base URL.
//! Every route that returns user data takes its user id from the session (`Owner`) or the share token.
mod auth;
mod book;
mod data;
mod page;
mod share;

use crate::db::Db;
use askama::Template;
use axum::error_handling::HandleErrorLayer;
use axum::extract::{ConnectInfo, DefaultBodyLimit, FromRequest, FromRequestParts, Path, Request, State};
use axum::http::{header, request::Parts, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Form, Router};
use serde::de::DeserializeOwned;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::time::Duration;
use tower::limit::GlobalConcurrencyLimitLayer;
use tower::{BoxError, ServiceBuilder};
use tower_http::compression::CompressionLayer;
use tower_http::timeout::TimeoutLayer;

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub shell_path: PathBuf,
    pub base_url: String,
    /// The shell as last read (page.rs); `ShellCache::default()` to start empty.
    pub shell_cache: ShellCache,
}

pub use page::ShellCache;

const NOT_FOUND: &str = include_str!("../../templates/notfound.html");
const INTERNAL: &str = "<!doctype html><title>Error</title><p>Something went wrong. Please try again later.</p>\n";
const BUSY: &str = "<!doctype html><title>Busy</title><p>Busy. Please try again in a moment.</p>\n";
const FORMS_CSS: &str = include_str!("../../static/forms.css");
const FORMS_JS: &str = include_str!("../../static/forms.js");
const GUIDE_JS: &str = include_str!("../../static/guide.js");
/// Installing the site as an app: its description, icons and the "Get the app" button.
const APP_JS: &str = include_str!("../../static/app.js");
const MANIFEST: &str = include_str!("../../static/manifest.webmanifest");
const ICON_180: &[u8] = include_bytes!("../../static/icon-180.png");
const ICON_192: &[u8] = include_bytes!("../../static/icon-192.png");
const ICON_512: &[u8] = include_bytes!("../../static/icon-512.png");
/// `__Host-`: the browser only accepts it with Secure, Path=/ and no Domain, so no subdomain can set or shadow it.
const COOKIE: &str = "__Host-tt_session";
/// Request bodies: urlencoded forms are small; only the CSV import takes up to 2 MiB. The two password forms
/// get 32 KiB: a password may be 1024 characters, up to 12 bytes each once percent-encoded, and invite sends it twice.
const FORM_LIMIT: usize = 8 * 1024;
const PASSWORD_FORM_LIMIT: usize = 32 * 1024;
const IMPORT_LIMIT: usize = 2 * 1024 * 1024;
/// Stamp book JSON, or one of its pictures. Apache stops at 2.5 MiB.
const BOOK_LIMIT: usize = 2 * 1024 * 1024 + 256 * 1024;
/// Whole request, body included: a stalled upload gives its slot back after this.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_IN_FLIGHT: usize = 8;

pub fn app(mut state: AppState) -> Router {
    state.base_url = state.base_url.trim_end_matches('/').to_string();
    Router::new()
        .route("/", get(page::root))
        .route("/data.json", get(page::data_json))
        .route("/s/{t}", get(share_slash))
        .route("/s/{t}/", get(page::share_shell))
        .route("/s/{t}/data.json", get(page::share_data))
        .route("/invite/{t}", get(auth::invite_page).post(auth::invite_submit).layer(DefaultBodyLimit::max(PASSWORD_FORM_LIMIT)))
        .route("/login", post(auth::login).layer(DefaultBodyLimit::max(PASSWORD_FORM_LIMIT)))
        .route("/logout", post(auth::logout))
        .route("/data", get(data::page))
        .route("/legs", post(data::add))
        .route("/legs/{id}", post(data::update))
        .route("/legs/{id}/delete", post(data::delete))
        .route("/data/template.csv", get(data::template_csv))
        .route("/data/export.csv", get(data::export_csv))
        .route("/data/import", post(data::import).layer(DefaultBodyLimit::max(IMPORT_LIMIT)))
        .route("/share", get(share::page).post(share::create))
        .route("/share/delete", post(share::delete))
        .route("/requests", post(data::request))
        .route("/book", get(book::get).post(book::save).layer(DefaultBodyLimit::max(BOOK_LIMIT)))
        .route("/book/share", post(book::share).layer(DefaultBodyLimit::max(BOOK_LIMIT)))
        .route("/book/share/off", post(book::unshare))
        .route("/s/b/{t}", get(book::shared))
        .route("/s/b/{t}/img/{id}", get(book::shared_img))
        .route("/book/img", post(book::add_img).layer(DefaultBodyLimit::max(BOOK_LIMIT)))
        .route("/book/img/{id}", get(book::img))
        .route("/robots.txt", get(|| async { ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], "User-agent: *\nDisallow: /") }))
        .route("/static/forms.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], FORMS_CSS) }))
        .route("/static/forms.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], FORMS_JS) }))
        .route("/guide", post(page::guide_seen))
        .route("/static/guide.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], GUIDE_JS) }))
        .route("/static/app.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], APP_JS) }))
        .route("/manifest.webmanifest", get(|| async { ([(header::CONTENT_TYPE, "application/manifest+json")], MANIFEST) }))
        .route("/static/icon-180.png", get(|| async { png(ICON_180) }))
        .route("/static/icon-192.png", get(|| async { png(ICON_192) }))
        .route("/static/icon-512.png", get(|| async { png(ICON_512) }))
        // public facts (the same for everyone), so the browser may keep it a day
        .route(
            "/static/airports.json",
            get(|| async {
                ([(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "public, max-age=86400")], crate::airports::search_json())
            }),
        )
        .fallback(|| async { AppError::NotFound })
        // Outermost last. A body over the limit fails its extractor: forms -> 404 (F), import -> its error page.
        .layer(DefaultBodyLimit::max(FORM_LIMIT))
        .layer(TimeoutLayer::with_status_code(StatusCode::REQUEST_TIMEOUT, REQUEST_TIMEOUT))
        // At most 8 requests in flight (body reading included); the 9th gets a 503 at once instead of queueing.
        // Global: Router::layer clones the layer per route, a plain ConcurrencyLimitLayer would limit each route separately.
        .layer(
            ServiceBuilder::new()
                .layer(HandleErrorLayer::new(|_: BoxError| async { (StatusCode::SERVICE_UNAVAILABLE, Html(BUSY)) }))
                .load_shed()
                .layer(GlobalConcurrencyLimitLayer::new(MAX_IN_FLIGHT)),
        )
        .layer(CompressionLayer::new())
        // outside the limit, so 503s and timeouts get the security headers too
        .layer(middleware::from_fn_with_state(state.clone(), guard))
        .with_state(state)
}

fn png(b: &'static [u8]) -> Response {
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, "public, max-age=86400")], b).into_response()
}

/// `/s/{t}` -> 308 `/s/{t}/` for any `t`, valid or not (no token oracle). Built from the raw request path,
/// which is always a valid header value (the decoded `t` may not be).
async fn share_slash(uri: axum::http::Uri) -> Response {
    (StatusCode::PERMANENT_REDIRECT, [(header::LOCATION, format!("{}/", uri.path()))]).into_response()
}

/// Origin check on POST, 405 -> 404, security headers on every response.
async fn guard(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let cross = req.method() == Method::POST
        && req.headers().get(header::ORIGIN).map(|o| o.as_bytes()) != Some(st.base_url.as_bytes());
    let mut resp = if cross { AppError::NotFound.into_response() } else { next.run(req).await };
    if resp.status() == StatusCode::METHOD_NOT_ALLOWED {
        resp = AppError::NotFound.into_response();
    }
    let h = resp.headers_mut();
    h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    // same-origin, not no-referrer: with no-referrer browsers send `Origin: null` on our own form POSTs.
    // Share tokens still never leave the origin in a Referer.
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    resp
}

/// Blocks on a tokio runtime until the listener fails.
pub fn serve(db_path: &str, base_url: &str, listen: &str, shell: PathBuf) -> Result<(), String> {
    let db = Db::open(db_path).map_err(|e| format!("cannot open db {db_path}: {e}"))?;
    let addr: SocketAddr = listen.parse().map_err(|e| format!("bad --listen {listen}: {e}"))?;
    // Two blocking threads cap concurrent argon2 hashes (~19 MiB each) well under MemoryMax=128M.
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(2)
        .enable_all()
        .build()
        .map_err(|e| e.to_string())?;
    let state = AppState { db, shell_path: shell, base_url: base_url.to_string(), shell_cache: ShellCache::default() };
    rt.block_on(async move {
        let l = tokio::net::TcpListener::bind(addr).await.map_err(|e| format!("cannot listen on {addr}: {e}"))?;
        axum::serve(l, app(state).into_make_service_with_connect_info::<SocketAddr>()).await.map_err(|e| e.to_string())
    })
}

// ---- errors ----

pub(crate) enum AppError {
    NotFound,
    Internal(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        AppError::Internal(e.to_string())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        match self {
            AppError::NotFound => (StatusCode::NOT_FOUND, Html(NOT_FOUND)).into_response(),
            AppError::Internal(m) => {
                eprintln!("tomotravel: internal error: {m}");
                (StatusCode::INTERNAL_SERVER_ERROR, Html(INTERNAL)).into_response()
            }
        }
    }
}

pub(crate) type Res = Result<Response, AppError>;

pub(crate) fn render(status: StatusCode, t: &impl Template) -> Res {
    let s = t.render().map_err(|e| AppError::Internal(e.to_string()))?;
    Ok((status, [(header::CACHE_CONTROL, "no-store")], Html(s)).into_response())
}

pub(crate) fn see_other(to: &str) -> Response {
    Redirect::to(to).into_response()
}

// ---- extractors ----

/// The logged-in user. Rejects with 404.
pub(crate) struct Owner {
    pub id: i64,
    pub token: String,
}

/// `Owner` if there is a valid session.
pub(crate) struct MaybeOwner(pub Option<Owner>);

fn session_cookie(parts: &Parts) -> Option<String> {
    parts
        .headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|c| c.trim().strip_prefix(COOKIE).and_then(|v| v.strip_prefix('=')).map(str::to_string))
        .filter(|t| !t.is_empty())
}

impl FromRequestParts<AppState> for MaybeOwner {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, AppError> {
        let Some(token) = session_cookie(parts) else { return Ok(MaybeOwner(None)) };
        Ok(MaybeOwner(st.db.session_user(&token)?.map(|id| Owner { id, token })))
    }
}

impl FromRequestParts<AppState> for Owner {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, AppError> {
        MaybeOwner::from_request_parts(parts, st).await?.0.ok_or(AppError::NotFound)
    }
}

/// Path parameter; any parse failure is a 404.
pub(crate) struct Seg<T>(pub T);

impl<T: DeserializeOwned + Send, S: Send + Sync> FromRequestParts<S> for Seg<T> {
    type Rejection = AppError;
    async fn from_request_parts(parts: &mut Parts, st: &S) -> Result<Self, AppError> {
        Path::<T>::from_request_parts(parts, st).await.map(|Path(v)| Seg(v)).map_err(|_| AppError::NotFound)
    }
}

/// urlencoded form; a malformed body is a 404 (handlers use all-default fields, so only a wrong content type fails).
pub(crate) struct F<T>(pub T);

impl<T: DeserializeOwned, S: Send + Sync> FromRequest<S> for F<T> {
    type Rejection = AppError;
    async fn from_request(req: Request, st: &S) -> Result<Self, AppError> {
        Form::<T>::from_request(req, st).await.map(|Form(v)| F(v)).map_err(|_| AppError::NotFound)
    }
}

/// Client address for throttling: last `X-Forwarded-For` hop (added by Apache), else the socket peer.
pub(crate) struct ClientIp(pub String);

impl<S: Send + Sync> FromRequestParts<S> for ClientIp {
    type Rejection = std::convert::Infallible;
    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self, Self::Rejection> {
        // Raw bytes: a non-ASCII byte anywhere must not make us fall back to the peer (always Apache).
        let xff = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.as_bytes().rsplit(|b| *b == b',').next())
            .map(|v| String::from_utf8_lossy(v).trim().to_string())
            .filter(|v| !v.is_empty());
        let peer = || parts.extensions.get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip().to_string());
        Ok(ClientIp(xff.or_else(peer).unwrap_or_else(|| "unknown".into())))
    }
}

pub(crate) fn session_cookie_header(token: &str) -> String {
    format!("{COOKIE}={token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000")
}

pub(crate) fn clear_cookie_header() -> String {
    format!("{COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0")
}
