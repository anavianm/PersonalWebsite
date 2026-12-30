//! The stamp book of the logged-in user (page: /stampbook/, static files served by Apache). One JSON document
//! with a revision, and its pictures one by one. The page sends pictures first, then the book that names them.
use super::{AppError, AppState, Owner, Res, Seg};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use serde::Deserialize;

const MIMES: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];

fn json(status: StatusCode, body: String) -> Res {
    Ok((status, [(header::CONTENT_TYPE, "application/json"), (header::CACHE_CONTROL, "no-store")], body).into_response())
}

/// `{"rev":0,"book":null}` when there is none yet.
pub async fn get(State(st): State<AppState>, o: Owner) -> Res {
    let (rev, book) = st.db.book(o.id)?.unwrap_or((0, "null".into()));
    json(StatusCode::OK, format!(r#"{{"rev":{rev},"book":{book}}}"#))
}

#[derive(Deserialize)]
pub struct Rev {
    #[serde(default)]
    rev: i64,
}

/// 409: the book was saved from somewhere else since `rev`.
pub async fn save(State(st): State<AppState>, o: Owner, Query(q): Query<Rev>, body: Bytes) -> Res {
    let text = std::str::from_utf8(&body).ok().filter(|t| serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(t).is_ok());
    let Some(text) = text else { return json(StatusCode::BAD_REQUEST, "{}".into()) };
    match st.db.save_book(o.id, q.rev, text)? {
        Some(rev) => json(StatusCode::OK, format!(r#"{{"rev":{rev}}}"#)),
        None => json(StatusCode::CONFLICT, "{}".into()),
    }
}

/// 507: no room left for this user.
pub async fn add_img(State(st): State<AppState>, o: Owner, h: HeaderMap, body: Bytes) -> Res {
    let mime = h.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let Some(mime) = MIMES.iter().find(|m| **m == mime).filter(|_| !body.is_empty()) else {
        return json(StatusCode::BAD_REQUEST, "{}".into());
    };
    match st.db.add_book_img(o.id, mime, &body)? {
        Some(id) => json(StatusCode::OK, format!(r#"{{"id":"{id}"}}"#)),
        None => json(StatusCode::INSUFFICIENT_STORAGE, "{}".into()),
    }
}

/// An SVG opened by itself must not run anything: sandboxed, nothing loaded.
pub async fn img(State(st): State<AppState>, o: Owner, Seg(id): Seg<String>) -> Res {
    let (mime, data) = st.db.book_img(o.id, &id)?.ok_or(AppError::NotFound)?;
    let head = [
        (header::CONTENT_TYPE, mime),
        // the id is made from the content, so it never changes; private: only this browser keeps it
        (header::CACHE_CONTROL, "private, max-age=31536000, immutable".into()),
        (header::VARY, "cookie".into()),
        (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox".into()),
    ];
    Ok((head, data).into_response())
}
