//! Invite / reset redemption, login (throttled), logout.
use super::{clear_cookie_header, render, session_cookie_header, AppError, AppState, ClientIp, MaybeOwner, Res, Seg, F};
use crate::db::{InviteKind, RedeemError};
use argon2::password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use askama::Template;
use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use serde::Deserialize;
use std::sync::OnceLock;

const MAX_FAILS: u32 = 5;
const WINDOW_MIN: i64 = 15;
const PW_MIN: usize = 10;
const PW_MAX: usize = 1024;
const LOGIN_FAILED: &str = "Login failed: wrong username or password, or too many attempts (wait 15 minutes).";

#[derive(Template)]
#[template(path = "login.html")]
struct LoginPage {
    nav: bool,
    error: Option<String>,
    username: String,
}

#[derive(Template)]
#[template(path = "invite.html")]
struct InvitePage {
    nav: bool,
    token: String,
    reset: bool,
    error: Option<String>,
    username: String,
}

pub(super) fn login_page(status: StatusCode, error: Option<&str>, username: String) -> Res {
    render(status, &LoginPage { nav: false, error: error.map(str::to_string), username })
}

// ---- passwords (argon2id default params, PHC string), off the async threads ----

async fn hash_password(pw: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default().hash_password(pw.as_bytes(), &salt).map(|h| h.to_string())
    })
    .await
    .map_err(|e| AppError::Internal(e.to_string()))?
    .map_err(|e| AppError::Internal(e.to_string()))
}

async fn verify_password(pw: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
    })
    .await
    .unwrap_or(false)
}

/// Verified against for unknown/disabled users so response time does not reveal which usernames exist.
async fn dummy_hash() -> Result<String, AppError> {
    static H: OnceLock<String> = OnceLock::new();
    if let Some(h) = H.get() {
        return Ok(h.clone());
    }
    let h = hash_password("tomotravel-dummy-password".into()).await?;
    Ok(H.get_or_init(|| h).clone())
}

fn with_session(token: &str, to: &str) -> Response {
    ([(header::SET_COOKIE, session_cookie_header(token))], Redirect::to(to)).into_response()
}

fn norm_username(u: &str) -> String {
    u.trim().to_lowercase()
}

// ---- login / logout ----

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct LoginForm {
    username: String,
    password: String,
}

pub async fn login(State(st): State<AppState>, ClientIp(ip): ClientIp, F(f): F<LoginForm>) -> Res {
    let username = norm_username(&f.username);
    let ukey = format!("u:{}", username.chars().take(64).collect::<String>());
    let ikey = format!("ip:{ip}");
    let failed = || login_page(StatusCode::OK, Some(LOGIN_FAILED), username.clone());

    // One login at a time across check -> verify -> record, or concurrent requests all pass the check
    // and an attacker gets more than MAX_FAILS guesses per window. Logins are rare; argon2 is serial anyway.
    static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _serial = LOGIN.lock().await;
    // Blocked even with the right password; blocked attempts are not counted (no lock-out extension).
    if st.db.failures_since(&ukey, WINDOW_MIN)? >= MAX_FAILS || st.db.failures_since(&ikey, WINDOW_MIN)? >= MAX_FAILS {
        return failed();
    }
    let user = st.db.user_by_name(&username)?.filter(|u| !u.disabled);
    let hash = match &user {
        Some(u) => u.pw_hash.clone(),
        None => dummy_hash().await?,
    };
    let ok = f.password.chars().count() <= PW_MAX && verify_password(f.password, hash).await;
    match user {
        Some(u) if ok => {
            st.db.clear_failures(&ukey)?;
            let tok = st.db.create_session(u.id)?;
            Ok(with_session(&tok, "/"))
        }
        _ => {
            st.db.record_failure(&ukey)?;
            st.db.record_failure(&ikey)?;
            failed()
        }
    }
}

pub async fn logout(State(st): State<AppState>, MaybeOwner(o): MaybeOwner) -> Res {
    if let Some(o) = o {
        st.db.delete_session(&o.token)?;
    }
    Ok(([(header::SET_COOKIE, clear_cookie_header())], Redirect::to("/")).into_response())
}

// ---- invite / reset ----

fn invite_kind(st: &AppState, t: &str) -> Result<InviteKind, AppError> {
    st.db.invite_kind(t)?.ok_or(AppError::NotFound)
}

pub async fn invite_page(State(st): State<AppState>, Seg(t): Seg<String>) -> Res {
    let reset = matches!(invite_kind(&st, &t)?, InviteKind::Reset { .. });
    render(StatusCode::OK, &InvitePage { nav: false, token: t, reset, error: None, username: String::new() })
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct InviteForm {
    username: String,
    password: String,
    password2: String,
}

pub async fn invite_submit(State(st): State<AppState>, Seg(t): Seg<String>, F(f): F<InviteForm>) -> Res {
    let reset = matches!(invite_kind(&st, &t)?, InviteKind::Reset { .. });
    let username = if reset { String::new() } else { norm_username(&f.username) };
    let bad = |msg: &str| {
        render(
            StatusCode::BAD_REQUEST,
            &InvitePage { nav: false, token: t.clone(), reset, error: Some(msg.into()), username: username.clone() },
        )
    };
    let n = f.password.chars().count();
    if n < PW_MIN {
        return bad("Password must be at least 10 characters.");
    }
    if n > PW_MAX {
        return bad("Password is too long.");
    }
    if f.password != f.password2 {
        return bad("The two passwords do not match.");
    }
    let hash = hash_password(f.password).await?;
    match st.db.redeem_invite(&t, &username, &hash) {
        Ok(uid) => {
            let tok = st.db.create_session(uid)?;
            Ok(with_session(&tok, "/"))
        }
        Err(RedeemError::NotFound) => Err(AppError::NotFound),
        Err(RedeemError::BadUsername) => bad("Username must be 3-24 characters: a-z, 0-9 and _ only."),
        Err(RedeemError::UsernameTaken) => bad("That username is taken. Please pick another."),
        Err(RedeemError::Db(e)) => Err(AppError::Internal(e)),
    }
}
