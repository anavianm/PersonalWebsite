# tomotravel

Rust (axum + SQLite) app for friends' travel dashboards. Private per-friend data; never commit real flight data.

- `tools/make_airports.py` regenerates `data/airports.tsv` (public OurAirports data, no header; columns `IATA lat lon city country`).
- Build/test on a machine with Rust, not the home box: `cargo test`; static build: `cargo build --release --target x86_64-unknown-linux-musl`.
