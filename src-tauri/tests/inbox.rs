//! Inbox folder (Eingangsordner): which files a pass picks up and where a
//! consumed file ends up. The Tauri commands `inbox_list` / `inbox_move` are
//! thin wrappers over these two helpers.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use clankbook_lib::{inbox_file_into, inbox_files};

fn scratch_dir(test_name: &str) -> PathBuf {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("target")
        .join("test-artifacts")
        .join("inbox")
        .join(test_name);
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create scratch dir");
    dir
}

#[test]
fn lists_only_settled_receipts_in_the_folder_itself() {
    let dir = scratch_dir("list");
    for name in [
        "a.pdf",
        "B.PDF",
        "scan.jpeg",
        "x.xml",
        "notes.txt",
        ".hidden.pdf",
        "noext",
    ] {
        fs::write(dir.join(name), b"x").unwrap();
    }
    fs::create_dir_all(dir.join("verarbeitet")).unwrap();
    fs::write(dir.join("verarbeitet").join("done.pdf"), b"x").unwrap();
    fs::create_dir_all(dir.join("ordner.pdf")).unwrap(); // a directory named like a receipt

    let mut names = inbox_files(&dir, Duration::ZERO).unwrap();
    names.sort();
    assert_eq!(names, ["B.PDF", "a.pdf", "scan.jpeg", "x.xml"]);

    // Just written: a pass with a settle window leaves them alone.
    assert!(inbox_files(&dir, Duration::from_secs(3600))
        .unwrap()
        .is_empty());
}

#[cfg(unix)]
#[test]
fn does_not_follow_symlinks() {
    let dir = scratch_dir("symlink");
    let outside = scratch_dir("symlink-outside").join("secret.pdf");
    fs::write(&outside, b"x").unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("link.pdf")).unwrap();
    assert!(inbox_files(&dir, Duration::ZERO).unwrap().is_empty());
}

#[test]
fn missing_folder_is_an_error() {
    assert!(inbox_files(Path::new("/nonexistent/clankbook-inbox"), Duration::ZERO).is_err());
}

#[test]
fn files_into_subfolder_without_overwriting() {
    let dir = scratch_dir("move");
    for content in ["one", "two", "three"] {
        fs::write(dir.join("rechnung.pdf"), content).unwrap();
        inbox_file_into(&dir, "rechnung.pdf", "verarbeitet").unwrap();
    }
    let done = dir.join("verarbeitet");
    assert_eq!(
        fs::read_to_string(done.join("rechnung.pdf")).unwrap(),
        "one"
    );
    assert_eq!(
        fs::read_to_string(done.join("rechnung-2.pdf")).unwrap(),
        "two"
    );
    assert_eq!(
        fs::read_to_string(done.join("rechnung-3.pdf")).unwrap(),
        "three"
    );
    assert!(!dir.join("rechnung.pdf").exists());

    // The other subfolders work the same; a dotted name keeps its last extension.
    for _ in 0..2 {
        fs::write(dir.join("re.2026.pdf"), "x").unwrap();
        inbox_file_into(&dir, "re.2026.pdf", "doppelt").unwrap();
    }
    assert!(dir.join("doppelt").join("re.2026.pdf").exists());
    assert!(dir.join("doppelt").join("re.2026-2.pdf").exists());
}

#[test]
fn refuses_to_leave_the_inbox_folder() {
    let dir = scratch_dir("escape");
    let outside = scratch_dir("escape-outside");
    fs::write(dir.join("a.pdf"), b"x").unwrap();
    fs::write(outside.join("b.pdf"), b"x").unwrap();

    for sub in ["..", "../escape-outside", "", "anderswo", "verarbeitet/.."] {
        assert!(inbox_file_into(&dir, "a.pdf", sub).is_err(), "sub {sub:?}");
    }
    for name in [
        "../escape-outside/b.pdf",
        "..",
        ".",
        "",
        "verarbeitet/a.pdf",
        "/etc/hosts",
    ] {
        assert!(
            inbox_file_into(&dir, name, "verarbeitet").is_err(),
            "name {name:?}"
        );
    }
    assert!(dir.join("a.pdf").exists());
    assert!(outside.join("b.pdf").exists());
    // A file that is not there fails instead of creating something.
    assert!(inbox_file_into(&dir, "missing.pdf", "fehler").is_err());
}
