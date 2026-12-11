//! Opaque tokens: 32 random bytes, base64url without padding. Only the SHA-256 hex is stored.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{rngs::OsRng, RngCore};
use sha2::{Digest, Sha256};

/// Returns (plain token, sha256 hex of the plain token string).
pub fn new() -> (String, String) {
    let mut b = [0u8; 32];
    OsRng.fill_bytes(&mut b);
    let plain = URL_SAFE_NO_PAD.encode(b);
    let h = hash(&plain);
    (plain, h)
}

pub fn hash(token: &str) -> String {
    let d = Sha256::digest(token.as_bytes());
    d.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn format() {
        let (p, h) = new();
        assert_eq!(p.len(), 43);
        assert!(p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_eq!(h.len(), 64);
        assert_eq!(hash(&p), h);
        assert_ne!(new().0, p);
        assert_eq!(hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
