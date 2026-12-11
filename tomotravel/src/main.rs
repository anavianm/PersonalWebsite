use clap::Parser;
use std::io::Write;
use tomotravel::cli::{Cli, Cmd};

fn main() {
    let cli = Cli::parse();
    let res = match &cli.cmd {
        Cmd::Serve { listen, shell } => tomotravel::web::serve(&cli.db, &cli.base_url, listen, shell.clone()).map(|_| String::new()),
        _ => tomotravel::cli::run(cli),
    };
    match res {
        Ok(out) => {
            let _ = std::io::stdout().write_all(out.as_bytes());
        }
        Err(m) => {
            eprintln!("{m}");
            std::process::exit(1);
        }
    }
}
