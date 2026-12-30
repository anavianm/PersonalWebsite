//! SQLite store: accounts, invites, sessions, shares, legs, data.json cache, login throttle.
//! Callers validate legs first (csvio::validate_leg); only usernames are checked here.
//! Errors: `Result<T>` = `Result<T, rusqlite::Error>`.
use crate::build::{build_data, BUILD_VERSION};
use crate::model::{Leg, Status};
use crate::token;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::sync::{Arc, Mutex};
use time::OffsetDateTime;

pub type Result<T> = std::result::Result<T, rusqlite::Error>;

const INVITE_SECS: i64 = 14 * 86400;
const SESSION_SECS: i64 = 30 * 86400;
const THROTTLE_KEEP_SECS: i64 = 86400;
/// Most legs one user can store (web form, CSV import, invite preload, admin import).
pub const MAX_LEGS: usize = 5000;

/// A write would take the user over `MAX_LEGS`; nothing was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TooManyLegs;

impl std::fmt::Display for TooManyLegs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "too many flights: the limit is {MAX_LEGS} per account")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InviteKind {
    Invite,
    Reset { user_id: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImportMode {
    Add,
    Replace,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedeemError {
    /// Unknown, used or expired: deliberately one variant.
    NotFound,
    BadUsername,
    UsernameTaken,
    Db(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreloadError {
    /// No unused, unexpired Invite-kind invite with that label.
    NoOpenInvite,
    Ambiguous,
    /// More than `MAX_LEGS` legs.
    TooManyLegs,
}

impl From<rusqlite::Error> for RedeemError {
    fn from(e: rusqlite::Error) -> Self {
        RedeemError::Db(e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub pw_hash: String,
    pub disabled: bool,
}

/// A friend's request for a 3D model and/or livery the dashboard does not have.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestRow {
    pub id: i64,
    pub username: String,
    /// model, livery or both
    pub wants: String,
    pub aircraft: String,
    pub airline: String,
    pub note: String,
    pub created: i64,
}

/// Pictures in one user's stamp book, together.
pub const MAX_BOOK_IMG_BYTES: usize = 40 * 1024 * 1024;

/// Most stamp books one user may have shared by link.
pub const MAX_BOOK_SHARES: i64 = 100;

/// Most requests one user may have stored.
pub const MAX_REQUESTS: usize = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SharedBook {
    pub user_id: i64,
    pub by: String,
    pub name: String,
    pub json: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserRow {
    pub username: String,
    pub legs: i64,
    pub created: i64,
    pub disabled: bool,
}

type Clock = Arc<dyn Fn() -> OffsetDateTime + Send + Sync>;

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    clock: Clock,
}

const SCHEMA_V1: &str = "
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL
);
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  reset_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE shares (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE
);
CREATE TABLE legs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  flight TEXT NOT NULL,
  airline TEXT NOT NULL,
  from_code TEXT NOT NULL,
  to_code TEXT NOT NULL,
  aircraft TEXT NOT NULL,
  status TEXT NOT NULL,
  trip TEXT
);
CREATE INDEX legs_user ON legs(user_id);
CREATE TABLE data_cache (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  json TEXT NOT NULL
);
CREATE TABLE login_failures (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX login_failures_key ON login_failures(key, ts);
";

fn valid_username(u: &str) -> bool {
    (3..=24).contains(&u.len()) && u.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn status_str(s: Status) -> &'static str {
    match s {
        Status::Flown => "flown",
        Status::Upcoming => "upcoming",
    }
}

fn read_legs(c: &Connection, uid: i64) -> Result<Vec<Leg>> {
    let mut st = c.prepare(
        "SELECT id,date,flight,airline,from_code,to_code,aircraft,status,trip,seat,cabin FROM legs WHERE user_id=?1 ORDER BY date,id",
    )?;
    let rows = st.query_map([uid], |r| {
        let s: String = r.get(7)?;
        Ok(Leg {
            id: r.get(0)?,
            date: r.get(1)?,
            flight: r.get(2)?,
            airline: r.get(3)?,
            from: r.get(4)?,
            to: r.get(5)?,
            aircraft: r.get(6)?,
            status: if s == "upcoming" { Status::Upcoming } else { Status::Flown },
            trip: r.get(8)?,
            seat: r.get(9)?,
            cabin: r.get(10)?,
        })
    })?;
    rows.collect()
}

fn refresh_cache(c: &Connection, uid: i64) -> Result<()> {
    let json = build_data(&read_legs(c, uid)?).to_string();
    c.execute(
        "INSERT INTO data_cache(user_id,json,version) VALUES(?1,?2,?3)
         ON CONFLICT(user_id) DO UPDATE SET json=excluded.json, version=excluded.version",
        params![uid, json, BUILD_VERSION],
    )?;
    Ok(())
}

fn leg_count(c: &Connection, uid: i64) -> Result<usize> {
    c.query_row("SELECT COUNT(*) FROM legs WHERE user_id=?1", [uid], |r| r.get::<_, i64>(0)).map(|n| n as usize)
}

fn insert_leg(c: &Connection, uid: i64, l: &Leg) -> Result<i64> {
    c.execute(
        "INSERT INTO legs(user_id,date,flight,airline,from_code,to_code,aircraft,status,trip,seat,cabin)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![uid, l.date, l.flight, l.airline, l.from, l.to, l.aircraft, status_str(l.status), l.trip, l.seat, l.cabin],
    )?;
    Ok(c.last_insert_rowid())
}

/// Deletes the pictures that for a day neither the user's stamp book nor one of the shared copies has named.
/// `before` and `after`: what was just replaced, and by what.
fn sweep_book_imgs(c: &Connection, user_id: i64, now: i64, before: &str, after: &str) -> Result<()> {
    // the day starts when a book stops naming a picture; at most twice a day, because this rewrites the picture
    c.execute(
        "UPDATE stampbook_img SET created=?2 WHERE user_id=?1 AND created<?2-43200 AND (instr(?3,id)>0 OR instr(?4,id)>0)",
        params![user_id, now, before, after],
    )?;
    c.execute(
        "DELETE FROM stampbook_img WHERE user_id=?1 AND created<?2
           AND NOT EXISTS (SELECT 1 FROM stampbook b WHERE b.user_id=?1 AND instr(b.json,stampbook_img.id)>0)
           AND NOT EXISTS (SELECT 1 FROM book_shares s WHERE s.user_id=?1 AND instr(s.json,stampbook_img.id)>0)",
        params![user_id, now - 86400],
    )?;
    Ok(())
}

impl Db {
    pub fn open(path: &str) -> Result<Db> {
        let conn = Connection::open(path)?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;")?;
        let v: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if v < 1 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_V1} PRAGMA user_version=1; COMMIT;"))?;
        }
        if v < 2 {
            conn.execute_batch(
                "BEGIN; ALTER TABLE data_cache ADD COLUMN version INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=2; COMMIT;",
            )?;
        }
        if v < 3 {
            // Legs for an invite, stored as a JSON array of `Leg`; cascades away with the invite.
            conn.execute_batch(
                "BEGIN; CREATE TABLE invite_preload (
                   invite_hash TEXT PRIMARY KEY REFERENCES invites(token_hash) ON DELETE CASCADE,
                   legs_json TEXT NOT NULL
                 ); PRAGMA user_version=3; COMMIT;",
            )?;
        }
        if v < 4 {
            // seat flown (row + letter) and cabin (F/J/W/Y), both optional
            conn.execute_batch(
                "BEGIN; ALTER TABLE legs ADD COLUMN seat TEXT; ALTER TABLE legs ADD COLUMN cabin TEXT; PRAGMA user_version=4; COMMIT;",
            )?;
        }
        if v < 5 {
            // model / livery requests from friends; one per (user, wants, aircraft, airline)
            conn.execute_batch(
                "BEGIN; CREATE TABLE requests (
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                   wants TEXT NOT NULL,
                   aircraft TEXT NOT NULL,
                   airline TEXT NOT NULL,
                   note TEXT NOT NULL,
                   created INTEGER NOT NULL,
                   UNIQUE(user_id, wants, aircraft, airline)
                 ); PRAGMA user_version=5; COMMIT;",
            )?;
        }
        if v < 6 {
            // each user's stamp book (web/book.rs); its pictures apart from it, so saving the book stays small
            conn.execute_batch(
                "BEGIN; CREATE TABLE stampbook (
                   user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                   rev INTEGER NOT NULL,
                   json TEXT NOT NULL,
                   updated INTEGER NOT NULL
                 );
                 CREATE TABLE stampbook_img (
                   user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                   id TEXT NOT NULL,
                   mime TEXT NOT NULL,
                   data BLOB NOT NULL,
                   created INTEGER NOT NULL,
                   PRIMARY KEY (user_id, id)
                 ); PRAGMA user_version=6; COMMIT;",
            )?;
        }
        if v < 7 {
            // 1 once the user has closed the quick guide to the stamp book (static/guide.js)
            conn.execute_batch("BEGIN; ALTER TABLE users ADD COLUMN guide_seen INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=7; COMMIT;")?;
        }
        if v < 8 {
            // one stamp book shown to everybody with its link: a copy of it, which the owner's page keeps up to date
            conn.execute_batch(
                "BEGIN; CREATE TABLE book_shares (
                   token_hash TEXT PRIMARY KEY,
                   user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                   name TEXT NOT NULL,
                   json TEXT NOT NULL,
                   updated INTEGER NOT NULL
                 );
                 CREATE INDEX book_shares_user ON book_shares(user_id); PRAGMA user_version=8; COMMIT;",
            )?;
        }
        Ok(Db { conn: Arc::new(Mutex::new(conn)), clock: Arc::new(OffsetDateTime::now_utc) })
    }

    /// Test hook: replace the clock.
    pub fn with_clock(mut self, f: impl Fn() -> OffsetDateTime + Send + Sync + 'static) -> Db {
        self.clock = Arc::new(f);
        self
    }

    fn now(&self) -> i64 {
        (self.clock)().unix_timestamp()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    // ---- invites / users ----

    pub fn create_invite(&self, label: &str, kind: InviteKind) -> Result<String> {
        let (plain, h) = token::new();
        let reset = match kind {
            InviteKind::Invite => None,
            InviteKind::Reset { user_id } => Some(user_id),
        };
        self.lock().execute(
            "INSERT INTO invites(token_hash,label,reset_user_id,expires) VALUES(?1,?2,?3,?4)",
            params![h, label, reset, self.now() + INVITE_SECS],
        )?;
        Ok(plain)
    }

    pub fn redeem_invite(&self, tok: &str, username: &str, pw_hash: &str) -> std::result::Result<i64, RedeemError> {
        let now = self.now();
        let mut c = self.lock();
        let tx = c.transaction()?;
        let row: Option<(Option<i64>,)> = tx
            .query_row(
                "SELECT reset_user_id FROM invites WHERE token_hash=?1 AND used=0 AND expires>?2",
                params![token::hash(tok), now],
                |r| Ok((r.get(0)?,)),
            )
            .optional()?;
        let Some((reset,)) = row else { return Err(RedeemError::NotFound) };
        let uid = match reset {
            Some(uid) => {
                tx.execute("UPDATE users SET pw_hash=?1 WHERE id=?2", params![pw_hash, uid])?;
                tx.execute("DELETE FROM sessions WHERE user_id=?1", [uid])?;
                uid
            }
            None => {
                if !valid_username(username) {
                    return Err(RedeemError::BadUsername);
                }
                match tx.execute(
                    "INSERT INTO users(username,pw_hash,created) VALUES(?1,?2,?3)",
                    params![username, pw_hash, now],
                ) {
                    Ok(_) => tx.last_insert_rowid(),
                    Err(rusqlite::Error::SqliteFailure(e, _)) if e.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE => {
                        return Err(RedeemError::UsernameTaken)
                    }
                    Err(e) => return Err(e.into()),
                }
            }
        };
        if reset.is_none() {
            let pre: Option<String> = tx
                .query_row("SELECT legs_json FROM invite_preload WHERE invite_hash=?1", [token::hash(tok)], |r| r.get(0))
                .optional()?;
            if let Some(json) = pre {
                let legs: Vec<Leg> = serde_json::from_str(&json)
                    .map_err(|e| RedeemError::Db(format!("bad preload: {e}")))?;
                if legs.len() > MAX_LEGS {
                    // preload_invite refuses these; only a hand-edited db gets here. Nothing is written.
                    return Err(RedeemError::Db(format!("preload has {} legs, over the cap of {MAX_LEGS}", legs.len())));
                }
                for l in &legs {
                    insert_leg(&tx, uid, l)?;
                }
                refresh_cache(&tx, uid)?;
                tx.execute("DELETE FROM invite_preload WHERE invite_hash=?1", [token::hash(tok)])?;
            }
        }
        let n = tx.execute(
            "UPDATE invites SET used=1 WHERE token_hash=?1 AND used=0",
            [token::hash(tok)],
        )?;
        if n != 1 {
            return Err(RedeemError::NotFound);
        }
        tx.commit()?;
        Ok(uid)
    }

    /// Attach `legs` to the single open Invite-kind invite labelled `label`, replacing any earlier preload.
    pub fn preload_invite(&self, label: &str, legs: &[Leg]) -> Result<std::result::Result<usize, PreloadError>> {
        if legs.len() > MAX_LEGS {
            return Ok(Err(PreloadError::TooManyLegs));
        }
        let mut c = self.lock();
        let tx = c.transaction()?;
        let mut st = tx.prepare(
            "SELECT token_hash FROM invites WHERE label=?1 AND reset_user_id IS NULL AND used=0 AND expires>?2 LIMIT 2",
        )?;
        let hashes: Vec<String> = st.query_map(params![label, self.now()], |r| r.get(0))?.collect::<Result<_>>()?;
        drop(st);
        let h = match hashes.as_slice() {
            [] => return Ok(Err(PreloadError::NoOpenInvite)),
            [h] => h,
            _ => return Ok(Err(PreloadError::Ambiguous)),
        };
        let json = serde_json::to_string(legs).map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(e)))?;
        tx.execute("INSERT OR REPLACE INTO invite_preload(invite_hash,legs_json) VALUES(?1,?2)", params![h, json])?;
        tx.commit()?;
        Ok(Ok(legs.len()))
    }

    /// Kind of a usable (unused, unexpired) invite; None otherwise. Read-only.
    pub fn invite_kind(&self, tok: &str) -> Result<Option<InviteKind>> {
        let r: Option<Option<i64>> = self
            .lock()
            .query_row(
                "SELECT reset_user_id FROM invites WHERE token_hash=?1 AND used=0 AND expires>?2",
                params![token::hash(tok), self.now()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(r.map(|reset| match reset {
            Some(user_id) => InviteKind::Reset { user_id },
            None => InviteKind::Invite,
        }))
    }

    pub fn user_by_name(&self, name: &str) -> Result<Option<User>> {
        self.lock()
            .query_row("SELECT id,username,pw_hash,disabled FROM users WHERE username=?1", [name], |r| {
                Ok(User { id: r.get(0)?, username: r.get(1)?, pw_hash: r.get(2)?, disabled: r.get::<_, i64>(3)? != 0 })
            })
            .optional()
    }

    pub fn list_users(&self) -> Result<Vec<UserRow>> {
        let c = self.lock();
        let mut st = c.prepare(
            "SELECT u.username,(SELECT COUNT(*) FROM legs l WHERE l.user_id=u.id),u.created,u.disabled FROM users u ORDER BY u.username",
        )?;
        let rows = st.query_map([], |r| {
            Ok(UserRow { username: r.get(0)?, legs: r.get(1)?, created: r.get(2)?, disabled: r.get::<_, i64>(3)? != 0 })
        })?;
        rows.collect()
    }

    /// Ok(true) stored, Ok(false) the same request was already there (note left as it was), Err at the per-user cap.
    pub fn add_request(&self, user_id: i64, wants: &str, aircraft: &str, airline: &str, note: &str) -> Result<std::result::Result<bool, ()>> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n: i64 = tx.query_row("SELECT COUNT(*) FROM requests WHERE user_id=?1", [user_id], |r| r.get(0))?;
        let dup: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM requests WHERE user_id=?1 AND wants=?2 AND aircraft=?3 AND airline=?4)",
            params![user_id, wants, aircraft, airline],
            |r| r.get(0),
        )?;
        if dup {
            return Ok(Ok(false));
        }
        if n as usize >= MAX_REQUESTS {
            return Ok(Err(()));
        }
        tx.execute(
            "INSERT INTO requests(user_id,wants,aircraft,airline,note,created) VALUES(?1,?2,?3,?4,?5,?6)",
            params![user_id, wants, aircraft, airline, note, self.now()],
        )?;
        tx.commit()?;
        Ok(Ok(true))
    }

    /// Requests with id > `after`, oldest first.
    pub fn requests(&self, after: i64) -> Result<Vec<RequestRow>> {
        let c = self.lock();
        let mut st = c.prepare(
            "SELECT r.id,u.username,r.wants,r.aircraft,r.airline,r.note,r.created FROM requests r JOIN users u ON u.id=r.user_id
             WHERE r.id>?1 ORDER BY r.id",
        )?;
        let rows = st.query_map([after], |r| {
            Ok(RequestRow {
                id: r.get(0)?, username: r.get(1)?, wants: r.get(2)?, aircraft: r.get(3)?, airline: r.get(4)?, note: r.get(5)?, created: r.get(6)?,
            })
        })?;
        rows.collect()
    }

    /// Delete one request (done or declined). False if there is none with that id.
    pub fn delete_request(&self, id: i64) -> Result<bool> {
        Ok(self.lock().execute("DELETE FROM requests WHERE id=?1", [id])? > 0)
    }

    pub fn set_disabled(&self, username: &str, disabled: bool) -> Result<bool> {
        Ok(self.lock().execute("UPDATE users SET disabled=?1 WHERE username=?2", params![disabled as i64, username])? > 0)
    }

    pub fn delete_user(&self, username: &str) -> Result<bool> {
        Ok(self.lock().execute("DELETE FROM users WHERE username=?1", [username])? > 0)
    }

    // ---- sessions ----

    /// Also deletes every expired session (all users), so the table does not grow without bound.
    pub fn create_session(&self, user_id: i64) -> Result<String> {
        self.create_session_for(user_id, SESSION_SECS)
    }

    pub fn create_session_for(&self, user_id: i64, secs: i64) -> Result<String> {
        let (plain, h) = token::new();
        let now = self.now();
        let c = self.lock();
        c.execute("DELETE FROM sessions WHERE expires<=?1", [now])?;
        c.execute("INSERT INTO sessions(token_hash,user_id,expires) VALUES(?1,?2,?3)", params![h, user_id, now + secs])?;
        Ok(plain)
    }

    pub fn session_user(&self, tok: &str) -> Result<Option<i64>> {
        self.lock()
            .query_row(
                "SELECT s.user_id FROM sessions s JOIN users u ON u.id=s.user_id
                 WHERE s.token_hash=?1 AND s.expires>?2 AND u.disabled=0",
                params![token::hash(tok), self.now()],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn delete_session(&self, tok: &str) -> Result<()> {
        self.lock().execute("DELETE FROM sessions WHERE token_hash=?1", [token::hash(tok)])?;
        Ok(())
    }

    // ---- legs ----

    pub fn legs(&self, user_id: i64) -> Result<Vec<Leg>> {
        read_legs(&self.lock(), user_id)
    }

    pub fn add_leg(&self, user_id: i64, l: &Leg) -> Result<std::result::Result<i64, TooManyLegs>> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        if leg_count(&tx, user_id)? >= MAX_LEGS {
            return Ok(Err(TooManyLegs));
        }
        let id = insert_leg(&tx, user_id, l)?;
        refresh_cache(&tx, user_id)?;
        tx.commit()?;
        Ok(Ok(id))
    }

    /// False if the leg does not exist or belongs to someone else.
    pub fn update_leg(&self, user_id: i64, l: &Leg) -> Result<bool> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n = tx.execute(
            "UPDATE legs SET date=?1,flight=?2,airline=?3,from_code=?4,to_code=?5,aircraft=?6,status=?7,trip=?8,seat=?9,cabin=?10
             WHERE id=?11 AND user_id=?12",
            params![l.date, l.flight, l.airline, l.from, l.to, l.aircraft, status_str(l.status), l.trip, l.seat, l.cabin, l.id, user_id],
        )?;
        if n > 0 {
            refresh_cache(&tx, user_id)?;
        }
        tx.commit()?;
        Ok(n > 0)
    }

    pub fn delete_leg(&self, user_id: i64, id: i64) -> Result<bool> {
        let mut c = self.lock();
        let tx = c.transaction()?;
        let n = tx.execute("DELETE FROM legs WHERE id=?1 AND user_id=?2", params![id, user_id])?;
        if n > 0 {
            refresh_cache(&tx, user_id)?;
        }
        tx.commit()?;
        Ok(n > 0)
    }

    /// Returns (added, skipped). Add skips rows equal on (date, flight, from, to), including repeats within the batch.
    /// `TooManyLegs` (nothing written) if the user would end up with more than `MAX_LEGS`.
    pub fn import(&self, user_id: i64, legs: &[Leg], mode: ImportMode) -> Result<std::result::Result<(usize, usize), TooManyLegs>> {
        let mut c = self.lock();
        let tx: Transaction = c.transaction()?;
        if mode == ImportMode::Replace {
            if legs.len() > MAX_LEGS {
                return Ok(Err(TooManyLegs));
            }
            tx.execute("DELETE FROM legs WHERE user_id=?1", [user_id])?;
        }
        let have = leg_count(&tx, user_id)?;
        let (mut added, mut skipped) = (0, 0);
        for l in legs {
            if mode == ImportMode::Add {
                let dup: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM legs WHERE user_id=?1 AND date=?2 AND flight=?3 AND from_code=?4 AND to_code=?5)",
                    params![user_id, l.date, l.flight, l.from, l.to],
                    |r| r.get(0),
                )?;
                if dup {
                    skipped += 1;
                    continue;
                }
            }
            if have + added >= MAX_LEGS {
                return Ok(Err(TooManyLegs)); // tx dropped: rolled back
            }
            insert_leg(&tx, user_id, l)?;
            added += 1;
        }
        refresh_cache(&tx, user_id)?;
        tx.commit()?;
        Ok(Ok((added, skipped)))
    }

    /// Cached data.json; rebuilt (and re-stored) if missing or built by another BUILD_VERSION. Never empty.
    pub fn data_json(&self, user_id: i64) -> Result<String> {
        let c = self.lock();
        let cached: Option<(String, u32)> = c
            .query_row("SELECT json,version FROM data_cache WHERE user_id=?1", [user_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        match cached {
            Some((j, v)) if v == BUILD_VERSION && !j.is_empty() => Ok(j),
            _ => {
                let json = build_data(&read_legs(&c, user_id)?).to_string();
                c.execute(
                    "INSERT INTO data_cache(user_id,json,version) VALUES(?1,?2,?3)
                     ON CONFLICT(user_id) DO UPDATE SET json=excluded.json, version=excluded.version",
                    params![user_id, json, BUILD_VERSION],
                )?;
                Ok(json)
            }
        }
    }

    pub fn guide_seen(&self, user_id: i64) -> rusqlite::Result<bool> {
        self.lock().query_row("SELECT guide_seen FROM users WHERE id=?1", [user_id], |r| r.get(0))
    }

    pub fn set_guide_seen(&self, user_id: i64) -> rusqlite::Result<()> {
        self.lock().execute("UPDATE users SET guide_seen=1 WHERE id=?1", [user_id]).map(|_| ())
    }

    // ---- shares ----

    /// Replaces any existing share link for the user.
    /// The user's stamp book: (revision, JSON).
    pub fn book(&self, user_id: i64) -> Result<Option<(i64, String)>> {
        self.lock().query_row("SELECT rev,json FROM stampbook WHERE user_id=?1", [user_id], |r| Ok((r.get(0)?, r.get(1)?))).optional()
    }

    /// Stores the book if `rev` is the stored revision (0: none yet) and returns the new one; `None`: somebody
    /// saved in between, nothing is written. Pictures the book no longer names go after a day (undo, open tabs).
    pub fn save_book(&self, user_id: i64, rev: i64, json: &str) -> Result<Option<i64>> {
        let now = self.now();
        let mut c = self.lock();
        let tx = c.transaction()?;
        let (have, before): (i64, String) = tx
            .query_row("SELECT rev,json FROM stampbook WHERE user_id=?1", [user_id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
            .unwrap_or_default();
        if have != rev {
            return Ok(None);
        }
        tx.execute(
            "INSERT INTO stampbook(user_id,rev,json,updated) VALUES(?1,?2,?3,?4)
             ON CONFLICT(user_id) DO UPDATE SET rev=excluded.rev, json=excluded.json, updated=excluded.updated",
            params![user_id, rev + 1, json, now],
        )?;
        sweep_book_imgs(&tx, user_id, now, &before, json)?;
        tx.commit()?;
        Ok(Some(rev + 1))
    }

    /// Stores a picture under an id made from its content; `None`: over `MAX_BOOK_IMG_BYTES`, not stored.
    pub fn add_book_img(&self, user_id: i64, mime: &str, data: &[u8]) -> Result<Option<String>> {
        use sha2::{Digest, Sha256};
        let id: String = Sha256::new().chain_update(mime).chain_update([0]).chain_update(data).finalize()[..16].iter().map(|b| format!("{b:02x}")).collect();
        let now = self.now();
        let c = self.lock();
        // a picture that is there already counts as new again, so it is not cleaned up before the book names it
        if c.execute("UPDATE stampbook_img SET created=?3 WHERE user_id=?1 AND id=?2", params![user_id, id, now])? == 1 {
            return Ok(Some(id));
        }
        let used: i64 = c.query_row("SELECT coalesce(sum(length(data)),0) FROM stampbook_img WHERE user_id=?1", [user_id], |r| r.get(0))?;
        if used as usize + data.len() > MAX_BOOK_IMG_BYTES {
            return Ok(None);
        }
        c.execute("INSERT INTO stampbook_img(user_id,id,mime,data,created) VALUES(?1,?2,?3,?4,?5)", params![user_id, id, mime, data, now])?;
        Ok(Some(id))
    }

    pub fn book_img(&self, user_id: i64, id: &str) -> Result<Option<(String, Vec<u8>)>> {
        self.lock()
            .query_row("SELECT mime,data FROM stampbook_img WHERE user_id=?1 AND id=?2", params![user_id, id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
    }

    /// Shares a copy of one book by link, or with `tok` replaces the copy behind that link. Returns the link's token;
    /// `None`: no such link of this user, or `MAX_BOOK_SHARES` reached.
    pub fn share_book(&self, user_id: i64, tok: Option<&str>, name: &str, json: &str) -> Result<Option<String>> {
        let now = self.now();
        let mut c = self.lock();
        let tx = c.transaction()?;
        let (plain, h) = tok.map_or_else(token::new, |t| (t.to_string(), token::hash(t)));
        let before: Option<String> =
            tx.query_row("SELECT json FROM book_shares WHERE token_hash=?1 AND user_id=?2", params![h, user_id], |r| r.get(0)).optional()?;
        if before.is_some() != tok.is_some() {
            return Ok(None);
        }
        let n = tx.execute(
            "INSERT INTO book_shares(token_hash,user_id,name,json,updated)
             SELECT ?1,?2,?3,?4,?5 WHERE ?7 OR (SELECT count(*) FROM book_shares WHERE user_id=?2)<?6
             ON CONFLICT(token_hash) DO UPDATE SET name=excluded.name, json=excluded.json, updated=excluded.updated",
            params![h, user_id, name, json, now, MAX_BOOK_SHARES, tok.is_some()],
        )?;
        if n == 0 {
            return Ok(None);
        }
        sweep_book_imgs(&tx, user_id, now, before.as_deref().unwrap_or(""), json)?;
        tx.commit()?;
        Ok(Some(plain))
    }

    pub fn unshare_book(&self, user_id: i64, tok: &str) -> Result<()> {
        self.lock().execute("DELETE FROM book_shares WHERE token_hash=?1 AND user_id=?2", params![token::hash(tok), user_id])?;
        Ok(())
    }

    /// The book behind a link; `None` if unknown or its owner is disabled.
    pub fn shared_book(&self, tok: &str) -> Result<Option<SharedBook>> {
        self.lock()
            .query_row(
                "SELECT u.id,u.username,s.name,s.json FROM book_shares s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?1 AND u.disabled=0",
                [token::hash(tok)],
                |r| Ok(SharedBook { user_id: r.get(0)?, by: r.get(1)?, name: r.get(2)?, json: r.get(3)? }),
            )
            .optional()
    }

    pub fn share_create(&self, user_id: i64) -> Result<String> {
        let (plain, h) = token::new();
        self.lock().execute(
            "INSERT INTO shares(user_id,token_hash) VALUES(?1,?2) ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash",
            params![user_id, h],
        )?;
        Ok(plain)
    }

    pub fn share_delete(&self, user_id: i64) -> Result<()> {
        self.lock().execute("DELETE FROM shares WHERE user_id=?1", [user_id])?;
        Ok(())
    }

    /// Owner id for a share token; None if unknown or the owner is disabled.
    pub fn share_user(&self, tok: &str) -> Result<Option<i64>> {
        self.lock()
            .query_row(
                "SELECT s.user_id FROM shares s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?1 AND u.disabled=0",
                [token::hash(tok)],
                |r| r.get(0),
            )
            .optional()
    }

    pub fn has_share(&self, user_id: i64) -> Result<bool> {
        self.lock().query_row("SELECT EXISTS(SELECT 1 FROM shares WHERE user_id=?1)", [user_id], |r| r.get(0))
    }

    // ---- login throttle ----

    pub fn record_failure(&self, key: &str) -> Result<()> {
        let now = self.now();
        let c = self.lock();
        c.execute("DELETE FROM login_failures WHERE ts<?1", [now - THROTTLE_KEEP_SECS])?;
        c.execute("INSERT INTO login_failures(key,ts) VALUES(?1,?2)", params![key, now])?;
        Ok(())
    }

    pub fn failures_since(&self, key: &str, minutes: i64) -> Result<u32> {
        self.lock().query_row(
            "SELECT COUNT(*) FROM login_failures WHERE key=?1 AND ts>=?2",
            params![key, self.now() - minutes * 60],
            |r| r.get(0),
        )
    }

    pub fn clear_failures(&self, key: &str) -> Result<()> {
        self.lock().execute("DELETE FROM login_failures WHERE key=?1", [key])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::OptionalExtension;
    use crate::model::{Leg, Status};
    use std::sync::atomic::{AtomicI64, Ordering};
    use std::sync::Arc;
    use time::OffsetDateTime;

    const DAY: i64 = 86400;

    fn mk() -> (Db, Arc<AtomicI64>) {
        let t = Arc::new(AtomicI64::new(1_800_000_000));
        let t2 = t.clone();
        let db = Db::open(":memory:").unwrap().with_clock(move || {
            OffsetDateTime::from_unix_timestamp(t2.load(Ordering::SeqCst)).unwrap()
        });
        (db, t)
    }

    fn user(db: &Db, name: &str) -> i64 {
        let tok = db.create_invite("x", InviteKind::Invite).unwrap();
        db.redeem_invite(&tok, name, "HASH").unwrap()
    }

    fn leg(date: &str, flight: &str, from: &str, to: &str) -> Leg {
        Leg {
            id: 0,
            date: date.into(),
            flight: flight.into(),
            airline: "ANA".into(),
            from: from.into(),
            to: to.into(),
            aircraft: "B788".into(),
            status: Status::Flown,
            trip: None,
            seat: None,
            cabin: None,
        }
    }

    #[test]
    fn invite_single_use() {
        let (db, _) = mk();
        let tok = db.create_invite("a", InviteKind::Invite).unwrap();
        assert!(db.redeem_invite(&tok, "alice", "H").is_ok());
        assert_eq!(db.redeem_invite(&tok, "bob", "H"), Err(RedeemError::NotFound));
        let t2 = db.create_invite("b", InviteKind::Invite).unwrap();
        assert_eq!(db.redeem_invite(&t2, "alice", "H"), Err(RedeemError::UsernameTaken));
        assert_eq!(db.redeem_invite(&t2, "A!", "H"), Err(RedeemError::BadUsername));
        // failed attempts must not burn the invite
        assert!(db.redeem_invite(&t2, "bobby", "H").is_ok());
    }

    #[test]
    fn invite_expires_after_14_days() {
        let (db, t) = mk();
        let tok = db.create_invite("a", InviteKind::Invite).unwrap();
        t.fetch_add(14 * DAY + 1, Ordering::SeqCst);
        assert_eq!(db.redeem_invite(&tok, "alice", "H"), Err(RedeemError::NotFound));
        let tok = db.create_invite("a", InviteKind::Invite).unwrap();
        t.fetch_add(14 * DAY - 1, Ordering::SeqCst);
        assert!(db.redeem_invite(&tok, "alice", "H").is_ok());
    }

    #[test]
    fn reset_kills_sessions() {
        let (db, _) = mk();
        let uid = user(&db, "alice");
        let other = user(&db, "bobby");
        let s = db.create_session(uid).unwrap();
        let s2 = db.create_session(other).unwrap();
        let r = db.create_invite("r", InviteKind::Reset { user_id: uid }).unwrap();
        assert_eq!(db.redeem_invite(&r, "", "NEWHASH").unwrap(), uid);
        assert_eq!(db.session_user(&s).unwrap(), None);
        assert_eq!(db.session_user(&s2).unwrap(), Some(other));
        assert_eq!(db.user_by_name("alice").unwrap().unwrap().pw_hash, "NEWHASH");
        assert_eq!(db.redeem_invite(&r, "", "X"), Err(RedeemError::NotFound));
    }

    fn legs_n(n: usize, tag: &str) -> Vec<Leg> {
        (0..n).map(|i| leg("2026-01-01", &format!("{tag}{i}"), "HND", "LHR")).collect()
    }

    #[test]
    fn leg_cap_add_leg() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        assert_eq!(db.import(a, &legs_n(MAX_LEGS - 1, "X"), ImportMode::Add).unwrap(), Ok((MAX_LEGS - 1, 0)));
        assert!(db.add_leg(a, &leg("2026-02-01", "LAST", "HND", "LHR")).unwrap().is_ok());
        assert_eq!(db.add_leg(a, &leg("2026-02-02", "OVER", "HND", "LHR")).unwrap(), Err(TooManyLegs));
        assert_eq!(db.legs(a).unwrap().len(), MAX_LEGS);
        let b = user(&db, "bob"); // per user
        assert!(db.add_leg(b, &leg("2026-02-02", "B1", "HND", "LHR")).unwrap().is_ok());
    }

    #[test]
    fn leg_cap_import_add_and_replace() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        db.import(a, &legs_n(MAX_LEGS - 1, "X"), ImportMode::Add).unwrap().unwrap();
        let before = cache_row(&db, a).unwrap();
        // two new: over the cap, nothing written
        assert_eq!(db.import(a, &legs_n(2, "N"), ImportMode::Add).unwrap(), Err(TooManyLegs));
        assert_eq!(db.legs(a).unwrap().len(), MAX_LEGS - 1);
        assert_eq!(cache_row(&db, a).unwrap(), before);
        // duplicates are skipped, not counted: one new + one dup fits exactly
        let mut one = legs_n(1, "N");
        one.push(leg("2026-01-01", "X0", "HND", "LHR"));
        assert_eq!(db.import(a, &one, ImportMode::Add).unwrap(), Ok((1, 1)));
        // replace: up to the cap is fine, over it changes nothing
        assert_eq!(db.import(a, &legs_n(MAX_LEGS + 1, "R"), ImportMode::Replace).unwrap(), Err(TooManyLegs));
        assert_eq!(db.legs(a).unwrap().len(), MAX_LEGS);
        assert_eq!(db.import(a, &legs_n(MAX_LEGS, "R"), ImportMode::Replace).unwrap(), Ok((MAX_LEGS, 0)));
    }

    #[test]
    fn leg_cap_preload_and_redeem() {
        let (db, _) = mk();
        let tok = db.create_invite("carol", InviteKind::Invite).unwrap();
        assert_eq!(db.preload_invite("carol", &legs_n(MAX_LEGS + 1, "P")).unwrap(), Err(PreloadError::TooManyLegs));
        assert_eq!(db.preload_invite("carol", &legs_n(MAX_LEGS, "P")).unwrap(), Ok(MAX_LEGS));
        // an oversized preload written behind preload_invite's back: redeem fails and writes nothing
        let big = serde_json::to_string(&legs_n(MAX_LEGS + 1, "Q")).unwrap();
        db.conn.lock().unwrap().execute("UPDATE invite_preload SET legs_json=?1", [big]).unwrap();
        assert!(matches!(db.redeem_invite(&tok, "carol", "H"), Err(RedeemError::Db(_))));
        assert!(db.user_by_name("carol").unwrap().is_none());
        assert_eq!(count(&db, "legs"), 0);
        assert_eq!(db.invite_kind(&tok).unwrap(), Some(InviteKind::Invite));
    }

    #[test]
    fn create_session_prunes_expired() {
        let (db, t) = mk();
        let uid = user(&db, "alice");
        let old = db.create_session(uid).unwrap();
        t.fetch_add(10 * DAY, Ordering::SeqCst);
        let mid = db.create_session(uid).unwrap();
        t.fetch_add(21 * DAY, Ordering::SeqCst); // old expired, mid not
        let new = db.create_session(uid).unwrap();
        assert_eq!(count(&db, "sessions"), 2);
        assert_eq!(db.session_user(&old).unwrap(), None);
        assert_eq!(db.session_user(&mid).unwrap(), Some(uid));
        assert_eq!(db.session_user(&new).unwrap(), Some(uid));
    }

    #[test]
    fn session_expires_after_30_days() {
        let (db, t) = mk();
        let uid = user(&db, "alice");
        let s = db.create_session(uid).unwrap();
        t.fetch_add(30 * DAY - 1, Ordering::SeqCst);
        assert_eq!(db.session_user(&s).unwrap(), Some(uid));
        t.fetch_add(2, Ordering::SeqCst);
        assert_eq!(db.session_user(&s).unwrap(), None);
        let s = db.create_session(uid).unwrap();
        db.delete_session(&s).unwrap();
        assert_eq!(db.session_user(&s).unwrap(), None);
    }

    #[test]
    fn disabled_user_session_invalid() {
        let (db, _) = mk();
        let uid = user(&db, "alice");
        let s = db.create_session(uid).unwrap();
        assert!(db.set_disabled("alice", true).unwrap());
        assert_eq!(db.session_user(&s).unwrap(), None);
        assert!(db.user_by_name("alice").unwrap().unwrap().disabled);
        assert!(db.set_disabled("alice", false).unwrap());
        assert_eq!(db.session_user(&s).unwrap(), Some(uid));
        assert!(!db.set_disabled("nobody", true).unwrap());
    }

    #[test]
    fn update_other_users_leg_false() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        let b = user(&db, "bobby");
        let id = db.add_leg(a, &leg("2026-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
        let mut l = leg("2026-02-02", "NH2", "HND", "SIN");
        l.id = id;
        assert!(!db.update_leg(b, &l).unwrap());
        assert!(!db.delete_leg(b, id).unwrap());
        assert_eq!(db.legs(a).unwrap()[0].flight, "NH1");
        assert!(db.update_leg(a, &l).unwrap());
        assert_eq!(db.legs(a).unwrap()[0].flight, "NH2");
        assert!(db.delete_leg(a, id).unwrap());
        assert!(db.legs(a).unwrap().is_empty());
    }

    #[test]
    fn import_add_skips_duplicates() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        db.add_leg(a, &leg("2026-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
        let new = vec![
            leg("2026-01-01", "NH1", "HND", "LHR"),
            leg("2026-01-02", "NH2", "HND", "SIN"),
        ];
        assert_eq!(db.import(a, &new, ImportMode::Add).unwrap().unwrap(), (1, 1));
        assert_eq!(db.legs(a).unwrap().len(), 2);
        // duplicates within the batch itself are skipped too
        let dup = vec![leg("2026-03-03", "NH3", "A", "B"), leg("2026-03-03", "NH3", "A", "B")];
        assert_eq!(db.import(a, &dup, ImportMode::Add).unwrap().unwrap(), (1, 1));
    }

    #[test]
    fn import_replace_replaces() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        let b = user(&db, "bobby");
        db.add_leg(a, &leg("2026-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
        db.add_leg(b, &leg("2026-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
        let new = vec![leg("2026-05-05", "NH9", "HND", "SFO")];
        assert_eq!(db.import(a, &new, ImportMode::Replace).unwrap().unwrap(), (1, 0));
        let ls = db.legs(a).unwrap();
        assert_eq!(ls.len(), 1);
        assert_eq!(ls[0].flight, "NH9");
        assert_eq!(db.legs(b).unwrap().len(), 1);
    }

    #[test]
    fn share_regenerate_kills_old() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        assert!(!db.has_share(a).unwrap());
        let t1 = db.share_create(a).unwrap();
        assert_eq!(db.share_user(&t1).unwrap(), Some(a));
        let t2 = db.share_create(a).unwrap();
        assert_eq!(db.share_user(&t1).unwrap(), None);
        assert_eq!(db.share_user(&t2).unwrap(), Some(a));
        assert!(db.has_share(a).unwrap());
        db.share_delete(a).unwrap();
        assert_eq!(db.share_user(&t2).unwrap(), None);
        assert!(!db.has_share(a).unwrap());
    }

    fn count(db: &Db, table: &str) -> i64 {
        let c = db.conn.lock().unwrap();
        c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn pictures_of_a_shared_book_stay() {
        let (db, clock) = mk();
        let a = user(&db, "alice");
        let id = db.add_book_img(a, "image/png", b"shared").unwrap().unwrap();
        let tok = db.share_book(a, None, "Japan", &format!(r#"{{"x":"img:{id}"}}"#)).unwrap().unwrap();
        clock.fetch_add(3 * 86400, std::sync::atomic::Ordering::SeqCst);
        // neither saving the own books, where it is no longer named, nor another shared book takes it away
        db.save_book(a, 0, "{}").unwrap().unwrap();
        db.share_book(a, None, "Peru", "{}").unwrap().unwrap();
        assert!(db.book_img(a, &id).unwrap().is_some());
        // it goes a day after the link has stopped
        db.unshare_book(a, &tok).unwrap();
        clock.fetch_add(2 * 86400, std::sync::atomic::Ordering::SeqCst);
        db.save_book(a, 1, "{}").unwrap().unwrap();
        assert!(db.book_img(a, &id).unwrap().is_none());
    }

    #[test]
    fn pictures_no_longer_in_a_shared_book_go_after_a_day() {
        let (db, clock) = mk();
        let a = user(&db, "alice");
        let id = db.add_book_img(a, "image/png", b"old").unwrap().unwrap();
        let tok = db.share_book(a, None, "Japan", &format!(r#"{{"x":"img:{id}"}}"#)).unwrap().unwrap();
        clock.fetch_add(3 * 86400, std::sync::atomic::Ordering::SeqCst);
        db.share_book(a, Some(&tok), "Japan", "{}").unwrap().unwrap();
        assert!(db.book_img(a, &id).unwrap().is_some());
        clock.fetch_add(86401, std::sync::atomic::Ordering::SeqCst);
        db.share_book(a, Some(&tok), "Japan", "{}").unwrap().unwrap();
        assert!(db.book_img(a, &id).unwrap().is_none());
    }

    #[test]
    fn pictures_only_the_saved_books_name_survive_sharing() {
        let (db, clock) = mk();
        let a = user(&db, "alice");
        let id = db.add_book_img(a, "image/png", b"mine").unwrap().unwrap();
        db.save_book(a, 0, &format!(r#"{{"x":"img:{id}"}}"#)).unwrap().unwrap();
        clock.fetch_add(3 * 86400, std::sync::atomic::Ordering::SeqCst);
        db.share_book(a, None, "Peru", "{}").unwrap().unwrap();
        assert!(db.book_img(a, &id).unwrap().is_some());
    }

    #[test]
    fn book_pictures_nobody_uses_go_after_a_day() {
        let (db, clock) = mk();
        let a = user(&db, "alice");
        let keep = db.add_book_img(a, "image/png", b"keep").unwrap().unwrap();
        let old = db.add_book_img(a, "image/png", b"old").unwrap().unwrap();
        let book = format!(r#"{{"x":"img:{keep}"}}"#);
        assert_eq!(db.save_book(a, 0, &book).unwrap(), Some(1));
        assert!(db.book_img(a, &old).unwrap().is_some());
        clock.fetch_add(86401, std::sync::atomic::Ordering::SeqCst);
        let new = db.add_book_img(a, "image/png", b"new").unwrap().unwrap();
        assert_eq!(db.save_book(a, 0, "{}").unwrap(), None); // an old tab: nothing written, nothing deleted
        assert!(db.book_img(a, &old).unwrap().is_some());
        assert_eq!(db.save_book(a, 1, &book).unwrap(), Some(2));
        assert!(db.book_img(a, &old).unwrap().is_none());
        assert!(db.book_img(a, &keep).unwrap().is_some() && db.book_img(a, &new).unwrap().is_some());
        // a picture that was in the book for long is still there for a day after it is removed
        clock.fetch_add(20 * 86400, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(db.save_book(a, 2, "{}").unwrap(), Some(3));
        assert!(db.book_img(a, &keep).unwrap().is_some());
        clock.fetch_add(86401, std::sync::atomic::Ordering::SeqCst);
        assert_eq!(db.save_book(a, 3, "{}").unwrap(), Some(4));
        assert!(db.book_img(a, &keep).unwrap().is_none());
    }

    #[test]
    fn delete_user_cascades() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        let b = user(&db, "bobby");
        for u in [a, b] {
            db.add_leg(u, &leg("2026-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
            db.create_session(u).unwrap();
            db.share_create(u).unwrap();
            db.save_book(u, 0, "{}").unwrap().unwrap();
            db.share_book(u, None, "Japan", "{}").unwrap().unwrap();
            db.add_book_img(u, "image/png", b"x").unwrap().unwrap();
        }
        assert_eq!(db.list_users().unwrap().iter().find(|u| u.username == "alice").unwrap().legs, 1);
        assert!(db.delete_user("alice").unwrap());
        assert!(!db.delete_user("alice").unwrap());
        assert_eq!(db.user_by_name("alice").unwrap(), None);
        for t in ["legs", "sessions", "shares", "data_cache", "stampbook", "stampbook_img", "book_shares"] {
            assert_eq!(count(&db, t), 1, "{t}");
        }
        assert_eq!(db.legs(b).unwrap().len(), 1);
    }

    #[test]
    fn throttle_basics() {
        let (db, t) = mk();
        db.record_failure("u:alice").unwrap();
        db.record_failure("u:alice").unwrap();
        db.record_failure("ip:1.2.3.4").unwrap();
        assert_eq!(db.failures_since("u:alice", 15).unwrap(), 2);
        t.fetch_add(20 * 60, Ordering::SeqCst);
        assert_eq!(db.failures_since("u:alice", 15).unwrap(), 0);
        assert_eq!(db.failures_since("u:alice", 30).unwrap(), 2);
        db.clear_failures("u:alice").unwrap();
        assert_eq!(db.failures_since("u:alice", 30).unwrap(), 0);
        t.fetch_add(2 * DAY, Ordering::SeqCst);
        db.record_failure("z").unwrap();
        assert_eq!(count(&db, "login_failures"), 1);
    }

    #[test]
    fn tokens_stored_hashed() {
        let (db, _) = mk();
        let inv = db.create_invite("a", InviteKind::Invite).unwrap();
        let uid = db.redeem_invite(&inv, "alice", "H").unwrap();
        let inv2 = db.create_invite("b", InviteKind::Invite).unwrap();
        let rst = db.create_invite("r", InviteKind::Reset { user_id: uid }).unwrap();
        let sess = db.create_session(uid).unwrap();
        let share = db.share_create(uid).unwrap();
        assert_eq!(inv.len(), 43);
        let c = db.conn.lock().unwrap();
        let tables: Vec<String> = c
            .prepare("SELECT name FROM sqlite_master WHERE type='table'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        let mut dump = String::new();
        for t in tables {
            let mut st = c.prepare(&format!("SELECT * FROM {t}")).unwrap();
            let n = st.column_count();
            let mut rows = st.query([]).unwrap();
            while let Some(r) = rows.next().unwrap() {
                for i in 0..n {
                    match r.get_ref(i).unwrap() {
                        rusqlite::types::ValueRef::Text(b) | rusqlite::types::ValueRef::Blob(b) => {
                            dump.push_str(&String::from_utf8_lossy(b))
                        }
                        v => dump.push_str(&format!("{v:?}")),
                    }
                    dump.push('|');
                }
            }
        }
        for tok in [&inv, &inv2, &rst, &sess, &share] {
            assert!(!dump.contains(tok.as_str()), "raw token stored");
            assert!(dump.contains(&crate::token::hash(tok)), "hash missing");
        }
    }

    fn cache_row(db: &Db, uid: i64) -> Option<String> {
        let c = db.conn.lock().unwrap();
        c.query_row("SELECT json FROM data_cache WHERE user_id=?1", [uid], |r| r.get(0)).optional().unwrap()
    }

    #[test]
    fn cache_refreshed_on_every_write() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        let id = db.add_leg(a, &leg("2026-01-01", "NH111", "HND", "LHR")).unwrap().unwrap();
        assert!(cache_row(&db, a).unwrap().contains("NH111"));
        let mut l = leg("2026-01-01", "NH222", "HND", "LHR");
        l.id = id;
        assert!(db.update_leg(a, &l).unwrap());
        let j = cache_row(&db, a).unwrap();
        assert!(j.contains("NH222") && !j.contains("NH111"));
        db.import(a, &[leg("2026-02-01", "NH333", "HND", "SIN")], ImportMode::Add).unwrap().unwrap();
        assert!(cache_row(&db, a).unwrap().contains("NH333"));
        db.import(a, &[leg("2026-03-01", "NH444", "HND", "SFO")], ImportMode::Replace).unwrap().unwrap();
        let j = cache_row(&db, a).unwrap();
        assert!(j.contains("NH444") && !j.contains("NH222") && !j.contains("NH333"));
        let id4 = db.legs(a).unwrap()[0].id;
        assert!(db.delete_leg(a, id4).unwrap());
        assert!(!cache_row(&db, a).unwrap().contains("NH444"));
        assert_eq!(db.data_json(a).unwrap(), cache_row(&db, a).unwrap());
    }

    #[test]
    fn stale_cache_version_rebuilds() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        db.add_leg(a, &leg("2026-01-01", "NH111", "HND", "LHR")).unwrap().unwrap();
        let fresh = db.data_json(a).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute("UPDATE data_cache SET json='{\"stale\":1}', version=0 WHERE user_id=?1", [a])
            .unwrap();
        assert_eq!(db.data_json(a).unwrap(), fresh);
        assert_eq!(cache_row(&db, a).unwrap(), fresh);
        // missing row is also rebuilt
        db.conn.lock().unwrap().execute("DELETE FROM data_cache", []).unwrap();
        assert_eq!(db.data_json(a).unwrap(), fresh);
    }

    #[test]
    fn failed_replace_import_rolls_back() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        db.add_leg(a, &leg("2026-01-01", "NH111", "HND", "LHR")).unwrap().unwrap();
        let before = cache_row(&db, a).unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "CREATE TRIGGER boom BEFORE INSERT ON legs WHEN NEW.flight='BAD' BEGIN SELECT RAISE(ABORT,'boom'); END;",
            )
            .unwrap();
        let new = vec![leg("2026-05-05", "NH9", "HND", "SFO"), leg("2026-05-06", "BAD", "HND", "SFO")];
        assert!(db.import(a, &new, ImportMode::Replace).is_err());
        let ls = db.legs(a).unwrap();
        assert_eq!(ls.len(), 1);
        assert_eq!(ls[0].flight, "NH111");
        assert_eq!(cache_row(&db, a).unwrap(), before);
    }

    fn preload_row_count(db: &Db) -> i64 {
        count(db, "invite_preload")
    }

    #[test]
    fn preload_imported_on_redeem() {
        let (db, _) = mk();
        let tok = db.create_invite("carol", InviteKind::Invite).unwrap();
        let legs = vec![
            leg("2026-01-01", "NH1", "HND", "LHR"),
            leg("2026-02-01", "NH2", "HND", "SFO"),
            leg("2026-03-01", "NH3", "HND", "JFK"),
        ];
        assert_eq!(db.preload_invite("carol", &legs).unwrap(), Ok(3));
        assert_eq!(preload_row_count(&db), 1);
        let uid = db.redeem_invite(&tok, "carol", "HASH").unwrap();
        assert_eq!(db.legs(uid).unwrap().len(), 3);
        assert!(cache_row(&db, uid).unwrap().contains("NH2"));
        assert_eq!(preload_row_count(&db), 0);
    }

    #[test]
    fn preload_replaces_previous() {
        let (db, _) = mk();
        let tok = db.create_invite("carol", InviteKind::Invite).unwrap();
        db.preload_invite("carol", &[leg("2026-01-01", "OLD1", "HND", "LHR")]).unwrap().unwrap();
        db.preload_invite("carol", &[leg("2026-02-01", "NEW1", "HND", "SFO"), leg("2026-02-02", "NEW2", "SFO", "HND")])
            .unwrap()
            .unwrap();
        assert_eq!(preload_row_count(&db), 1);
        let uid = db.redeem_invite(&tok, "carol", "HASH").unwrap();
        let ls = db.legs(uid).unwrap();
        assert_eq!(ls.len(), 2);
        assert!(ls.iter().all(|l| l.flight.starts_with("NEW")));
    }

    #[test]
    fn preload_no_open_invite() {
        let (db, t) = mk();
        let l = [leg("2026-01-01", "NH1", "HND", "LHR")];
        assert_eq!(db.preload_invite("nobody", &l).unwrap(), Err(PreloadError::NoOpenInvite));
        // used
        let tok = db.create_invite("used", InviteKind::Invite).unwrap();
        db.redeem_invite(&tok, "usedone", "HASH").unwrap();
        assert_eq!(db.preload_invite("used", &l).unwrap(), Err(PreloadError::NoOpenInvite));
        // reset
        let a = user(&db, "alice");
        db.create_invite("alice", InviteKind::Reset { user_id: a }).unwrap();
        assert_eq!(db.preload_invite("alice", &l).unwrap(), Err(PreloadError::NoOpenInvite));
        // expired
        db.create_invite("old", InviteKind::Invite).unwrap();
        t.fetch_add(15 * DAY, Ordering::SeqCst);
        assert_eq!(db.preload_invite("old", &l).unwrap(), Err(PreloadError::NoOpenInvite));
        assert_eq!(preload_row_count(&db), 0);
    }

    #[test]
    fn preload_ambiguous_label() {
        let (db, _) = mk();
        db.create_invite("dup", InviteKind::Invite).unwrap();
        db.create_invite("dup", InviteKind::Invite).unwrap();
        let l = [leg("2026-01-01", "NH1", "HND", "LHR")];
        assert_eq!(db.preload_invite("dup", &l).unwrap(), Err(PreloadError::Ambiguous));
        assert_eq!(preload_row_count(&db), 0);
    }

    #[test]
    fn preload_ignores_used_duplicate_label() {
        let (db, _) = mk();
        let t1 = db.create_invite("dup", InviteKind::Invite).unwrap();
        db.redeem_invite(&t1, "firstone", "HASH").unwrap();
        let t2 = db.create_invite("dup", InviteKind::Invite).unwrap();
        assert_eq!(db.preload_invite("dup", &[leg("2026-01-01", "NH1", "HND", "LHR")]).unwrap(), Ok(1));
        let uid = db.redeem_invite(&t2, "secondone", "HASH").unwrap();
        assert_eq!(db.legs(uid).unwrap().len(), 1);
    }

    #[test]
    fn reset_redeem_ignores_preload() {
        // reset invites cannot carry a preload; even a hand-planted row is not imported on reset
        let (db, _) = mk();
        let a = user(&db, "alice");
        let tok = db.create_invite("alice", InviteKind::Reset { user_id: a }).unwrap();
        assert_eq!(db.preload_invite("alice", &[leg("2026-01-01", "NH1", "HND", "LHR")]).unwrap(), Err(PreloadError::NoOpenInvite));
        db.conn
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO invite_preload(invite_hash,legs_json) SELECT token_hash,'[]' FROM invites WHERE reset_user_id IS NOT NULL",
                [],
            )
            .unwrap();
        db.redeem_invite(&tok, "", "NEWHASH").unwrap();
        assert_eq!(db.legs(a).unwrap().len(), 0);
    }

    #[test]
    fn failed_preload_redeem_rolls_back() {
        let (db, _) = mk();
        let tok = db.create_invite("carol", InviteKind::Invite).unwrap();
        db.preload_invite("carol", &[leg("2026-01-01", "BAD", "HND", "LHR")]).unwrap().unwrap();
        db.conn
            .lock()
            .unwrap()
            .execute_batch("CREATE TRIGGER boom BEFORE INSERT ON legs WHEN NEW.flight='BAD' BEGIN SELECT RAISE(ABORT,'boom'); END;")
            .unwrap();
        assert!(matches!(db.redeem_invite(&tok, "carol", "HASH"), Err(RedeemError::Db(_))));
        assert_eq!(db.user_by_name("carol").unwrap(), None);
        assert_eq!(db.invite_kind(&tok).unwrap(), Some(InviteKind::Invite));
        assert_eq!(preload_row_count(&db), 1);
    }

    #[test]
    fn preload_migration_upgrades_v2_db_in_place() {
        let dir = std::env::temp_dir().join(format!("tt-mig-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let p = path.to_str().unwrap();
        {
            let db = Db::open(p).unwrap();
            let tok = db.create_invite("keep", InviteKind::Invite).unwrap();
            db.redeem_invite(&tok, "keeper", "HASH").unwrap();
            let c = db.conn.lock().unwrap();
            c.execute_batch("ALTER TABLE users DROP COLUMN guide_seen; DROP TABLE stampbook; DROP TABLE book_shares; DROP TABLE stampbook_img; DROP TABLE requests; DROP TABLE invite_preload; ALTER TABLE legs DROP COLUMN seat; ALTER TABLE legs DROP COLUMN cabin; PRAGMA user_version=2;")
                .unwrap();
        }
        let db = Db::open(p).unwrap();
        assert!(db.user_by_name("keeper").unwrap().is_some());
        db.create_invite("next", InviteKind::Invite).unwrap();
        assert_eq!(db.preload_invite("next", &[leg("2026-01-01", "NH1", "HND", "LHR")]).unwrap(), Ok(1));
        let v: i64 = db.conn.lock().unwrap().query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 8);
        drop(db);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn requests_dedup_cap_list_delete_cascade() {
        let (db, _) = mk();
        let a = user(&db, "alice");
        let b = user(&db, "bob");
        assert_eq!(db.add_request(a, "model", "Boeing 727", "Delta", "my first flight").unwrap(), Ok(true));
        assert_eq!(db.add_request(a, "model", "Boeing 727", "Delta", "again").unwrap(), Ok(false));
        assert_eq!(db.add_request(b, "model", "Boeing 727", "Delta", "").unwrap(), Ok(true));
        let all = db.requests(0).unwrap();
        assert_eq!(all.iter().map(|r| (r.username.as_str(), r.note.as_str())).collect::<Vec<_>>(), [("alice", "my first flight"), ("bob", "")]);
        assert_eq!(db.requests(all[0].id).unwrap().len(), 1);
        for i in 1..MAX_REQUESTS {
            assert_eq!(db.add_request(a, "livery", &format!("T{i}"), "X", "").unwrap(), Ok(true));
        }
        assert_eq!(db.add_request(a, "livery", "one more", "X", "").unwrap(), Err(()));
        assert!(db.delete_request(all[1].id).unwrap() && !db.delete_request(all[1].id).unwrap());
        db.delete_user("alice").unwrap();
        assert!(db.requests(0).unwrap().is_empty());
    }

    #[test]
    fn seat_migration_keeps_legs_and_old_preloads() {
        let dir = std::env::temp_dir().join(format!("tt-mig-{}-{}", std::process::id(), line!()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.db");
        let p = path.to_str().unwrap();
        let tok;
        {
            let db = Db::open(p).unwrap();
            let t = db.create_invite("old", InviteKind::Invite).unwrap();
            let uid = db.redeem_invite(&t, "olduser", "HASH").unwrap();
            db.add_leg(uid, &leg("2025-01-01", "NH1", "HND", "LHR")).unwrap().unwrap();
            tok = db.create_invite("pre", InviteKind::Invite).unwrap();
            let c = db.conn.lock().unwrap();
            // a v3 database: no seat columns, a preload written before Leg had seat/cabin
            c.execute_batch(
                "ALTER TABLE users DROP COLUMN guide_seen; DROP TABLE stampbook; DROP TABLE book_shares; DROP TABLE stampbook_img; DROP TABLE requests; ALTER TABLE legs DROP COLUMN seat; ALTER TABLE legs DROP COLUMN cabin; PRAGMA user_version=3;
                 INSERT INTO invite_preload(invite_hash,legs_json) SELECT token_hash,
                   '[{\"id\":0,\"date\":\"2025-02-02\",\"flight\":\"JL5\",\"airline\":\"JAL\",\"from\":\"JFK\",\"to\":\"HND\",\"aircraft\":\"\",\"status\":\"flown\",\"trip\":null}]'
                   FROM invites WHERE label='pre';",
            )
            .unwrap();
        }
        let db = Db::open(p).unwrap();
        let uid = db.user_by_name("olduser").unwrap().unwrap().id;
        let mut l = db.legs(uid).unwrap().remove(0);
        assert_eq!((l.seat.as_deref(), l.cabin.as_deref()), (None, None));
        l.seat = Some("23A".into());
        l.cabin = Some("J".into());
        assert!(db.update_leg(uid, &l).unwrap());
        assert_eq!(db.legs(uid).unwrap(), vec![l]);
        assert!(db.data_json(uid).unwrap().contains(r#""seat":"23A""#));
        let nu = db.redeem_invite(&tok, "newuser", "HASH").unwrap();
        let pre = db.legs(nu).unwrap();
        assert_eq!((pre.len(), pre[0].seat.as_deref()), (1, None));
        drop(db);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
