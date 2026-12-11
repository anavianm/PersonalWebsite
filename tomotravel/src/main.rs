use clap::Parser;
use std::io::Write;

fn main() {
    match tomotravel::cli::run(tomotravel::cli::Cli::parse()) {
        Ok(out) => {
            let _ = std::io::stdout().write_all(out.as_bytes());
        }
        Err(m) => {
            eprintln!("{m}");
            std::process::exit(1);
        }
    }
}
