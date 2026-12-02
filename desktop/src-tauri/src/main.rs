fn main() {
    if let Some(result) = music_server::run_worker() {
        if let Err(error) = result {
            eprintln!("{error:#}");
            std::process::exit(1);
        }
        return;
    }
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--lyrics-worker")) {
        if let Err(error) = music_server::run_lyrics_worker(args) {
            eprintln!("[ERROR] {error:#}");
            std::process::exit(1);
        }
        return;
    }
    yue2_studio_desktop::run();
}
