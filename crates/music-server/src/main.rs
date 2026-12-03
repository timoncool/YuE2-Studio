//! Standalone entry point for the studio service.
//!
//! The desktop application embeds `music_server::serve_on_port` directly; this binary
//! exists for development and for headless use.

use std::ffi::OsStr;

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(OsStr::new("--lyrics-worker")) {
        return music_server::run_lyrics_worker(args);
    }

    if !music_engine::process_group::bind_children_to_this_process() {
        eprintln!("this process could not create its own job object; the engine is stopped by the supervisor only");
    }
    // the port is decided before the async workers start: deciding it can wait on netsh
    music_engine::yue_server::engine_port();
    let served = tokio::runtime::Builder::new_multi_thread().enable_all().build()?.block_on(music_server::serve());
    music_engine::process_group::terminate_group_members();
    served
}
