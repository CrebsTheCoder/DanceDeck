#[cfg(windows)]
mod background;
#[cfg(windows)]
mod ffmpeg;
#[cfg(any(windows, test))]
mod stripes;

#[cfg(windows)]
fn main() {
    if let Err(error) = run() {
        eprintln!("{error:#}");
        std::process::exit(1);
    }
}

#[cfg(windows)]
fn run() -> anyhow::Result<()> {
    use anyhow::Context;
    use std::{
        env,
        io::{self, Write},
    };
    let mut args = env::args().skip(1);
    let mode = args.next().context("Expected a media command.")?;
    let exe = env::current_exe()?;
    let root = exe.parent().context("Could not locate the media worker.")?;
    match mode.as_str() {
        "background" => {
            let options = serde_json::from_str(&args.next().context("Expected export options.")?)?;
            background::run(root, options, |state| {
                let mut output = io::stdout().lock();
                writeln!(output, "{state}")?;
                output.flush()?;
                Ok(())
            })
        }
        _ => anyhow::bail!("Unknown media command."),
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The Dance Deck media worker requires Windows.");
    std::process::exit(1);
}
