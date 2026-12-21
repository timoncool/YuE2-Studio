use axum::{extract::Path, http::StatusCode, Json};
use serde::Serialize;
use serde_json::value::RawValue;
use std::{
    collections::BTreeMap,
    fs::{self, File, Metadata, OpenOptions},
    io::Read,
    path::{Path as FsPath, PathBuf},
};

const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Serialize)]
pub(crate) struct Locale {
    language: String,
    strings: BTreeMap<String, String>,
}

pub(crate) async fn read(Path(language): Path<String>) -> Result<Json<Locale>, StatusCode> {
    tokio::task::spawn_blocking(move || load(crate::studio_data_root().as_deref(), language))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

fn load(root: Option<&FsPath>, language: String) -> Result<Json<Locale>, StatusCode> {
    if !matches!(
        language.as_str(),
        "en" | "zh" | "ja" | "ko" | "ru" | "pt" | "hu" | "de" | "sl"
    ) {
        return Err(StatusCode::NOT_FOUND);
    }

    let strings = root
        .and_then(|root| read_strings(root, &language))
        .unwrap_or_else(BTreeMap::new);
    Ok(Json(Locale { language, strings }))
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.is_symlink()
    }
}

fn valid_file(metadata: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return false;
        }
    }
    !is_link(metadata) && metadata.is_file() && metadata.len() <= MAX_BYTES
}

#[cfg(windows)]
fn pin_directory(path: &FsPath) -> Option<(File, PathBuf)> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
    };

    // Deny write/delete sharing until the child is open, including junction changes.
    let directory = File::options()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let metadata = directory.metadata().ok()?;
    if !metadata.is_dir() || is_link(&metadata) {
        return None;
    }
    Some((directory, path.to_owned()))
}

#[cfg(target_os = "linux")]
fn pin_directory(path: &FsPath) -> Option<(File, PathBuf)> {
    use std::os::{fd::AsRawFd, unix::fs::OpenOptionsExt};

    let directory = File::options()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    // Resolve children relative to the open directory even if its name is replaced.
    let pinned = PathBuf::from(format!("/proc/self/fd/{}", directory.as_raw_fd()));
    Some((directory, pinned))
}

fn open_locale(directory: &FsPath, language: &str) -> Option<File> {
    let path = directory.join(format!("{language}.json"));
    if !valid_file(&fs::symlink_metadata(&path).ok()?) {
        return None;
    }

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        options
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW_ANY: i32 = 0x20000000;
        const O_NONBLOCK: i32 = 0x0004;
        options.custom_flags(O_NOFOLLOW_ANY | O_NONBLOCK);
    }
    let file = options.open(path).ok()?;
    if !valid_file(&file.metadata().ok()?) {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };

        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file keeps the handle live and info is a valid writable output buffer.
        let result = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
        if result == 0 || info.nNumberOfLinks != 1 {
            return None;
        }
    }
    Some(file)
}

fn read_strings(root: &FsPath, language: &str) -> Option<BTreeMap<String, String>> {
    #[cfg(any(windows, target_os = "linux"))]
    let file = {
        let (_root_handle, root) = pin_directory(root)?;
        let (_directory_handle, directory) = pin_directory(&root.join("locales"))?;
        open_locale(&directory, language)?
    };
    #[cfg(not(any(windows, target_os = "linux")))]
    let file = {
        let directory = root.join("locales");
        for path in [root, directory.as_path()] {
            let metadata = fs::symlink_metadata(path).ok()?;
            if is_link(&metadata) || !metadata.is_dir() {
                return None;
            }
        }
        open_locale(&directory, language)?
    };
    // The file can grow after the metadata check. Read one byte past the limit.
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_BYTES {
        return None;
    }
    // Borrow raw values so an arbitrarily deep non-string never enters the recursive decoder.
    let document: BTreeMap<String, &RawValue> = serde_json::from_slice(&bytes).ok()?;
    let declared: String = serde_json::from_str(document.get("language")?.get()).ok()?;
    if document.len() != 2 || declared != language {
        return None;
    }
    let entries: BTreeMap<String, &RawValue> =
        serde_json::from_str(document.get("strings")?.get()).ok()?;
    let mut strings = BTreeMap::new();
    for (key, value) in entries {
        let Ok(text) = serde_json::from_str::<String>(value.get()) else {
            continue;
        };
        if !key.trim().is_empty()
            && !matches!(key.as_str(), "__proto__" | "prototype" | "constructor")
            && !text.trim().is_empty()
            && text.encode_utf16().count() <= 4096
            && !text.as_bytes().windows(2).any(|pair| {
                pair[0] == b'<' && (pair[1].is_ascii_alphabetic() || b"/!?".contains(&pair[1]))
            })
        {
            strings.insert(key, text);
        }
    }
    Some(strings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tempfile::{tempdir, TempDir};

    const RUSSIAN: &str = r#"{"language":"ru","strings":{"someKey":"значение"}}"#;

    fn locale_path() -> (TempDir, PathBuf) {
        let root = tempdir().unwrap();
        let directory = root.path().join("locales");
        fs::create_dir(&directory).unwrap();
        (root, directory.join("ru.json"))
    }

    fn response(root: &TempDir, language: &str) -> Value {
        let Json(locale) = load(Some(root.path()), language.to_owned()).unwrap();
        serde_json::to_value(locale).unwrap()
    }

    #[test]
    fn reads_russian_again_after_an_edit() {
        let (root, path) = locale_path();
        fs::write(&path, RUSSIAN).unwrap();
        assert_eq!(response(&root, "ru"), serde_json::from_str::<Value>(RUSSIAN).unwrap());
        let edited = json!({"language":"ru","strings":{"someKey":"новый текст"}});
        fs::write(path, edited.to_string()).unwrap();
        assert_eq!(response(&root, "ru"), edited);
    }

    #[test]
    fn missing_locales_are_empty_and_not_created() {
        let root = tempdir().unwrap();
        for language in ["en", "zh", "ja", "ko", "ru", "pt", "hu", "de", "sl"] {
            assert_eq!(
                response(&root, language),
                json!({"language":language,"strings":{}})
            );
        }
        assert!(!root.path().join("locales").exists());
        let (root, path) = locale_path();
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
        assert!(!path.exists());
    }

    #[test]
    fn rejects_unknown_languages_and_traversal() {
        let (root, _) = locale_path();
        for language in ["", "fr", "RU", "ru.json", "..", "../ru", r"..\ru", "/ru"] {
            assert!(matches!(
                load(Some(root.path()), language.to_owned()),
                Err(StatusCode::NOT_FOUND)
            ));
        }
    }

    #[test]
    fn invalid_documents_do_not_disclose_contents() {
        let (root, path) = locale_path();
        for document in [
            "{",
            r#"{"language":"en","strings":{"someKey":"private"}}"#,
            r#"{"token":"private"}"#,
            r#"["ru",{"someKey":"private"}]"#,
            r#"{"language":"ru","strings":["private"]}"#,
            r#"{"language":"ru","strings":{"someKey":"private"},"token":"private"}"#,
        ] {
            fs::write(&path, document).unwrap();
            assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
        }
    }

    #[test]
    fn keeps_valid_siblings_of_invalid_strings() {
        let (root, path) = locale_path();
        let document = json!({"language":"ru","strings":{
            "someKey":"значение", "count":"Песен: {count}", "empty":"  ",
            "number":42, "nested":{"token":"private"}, "list":["private"],
            "html":"<b>текст</b>", "long":"я".repeat(4097),
            "__proto__":"private", "constructor":"private", "prototype":"private"
        }});
        fs::write(path, document.to_string()).unwrap();
        assert_eq!(
            response(&root, "ru"),
            json!({"language":"ru","strings":{"someKey":"значение","count":"Песен: {count}"}})
        );
    }

    #[test]
    fn skips_deep_non_strings_without_losing_siblings() {
        let (root, path) = locale_path();
        let nested = format!("{}0{}", "[".repeat(512), "]".repeat(512));
        let document = format!(
            r#"{{"language":"ru","strings":{{"invalid":{nested},"someKey":"значение"}}}}"#
        );
        fs::write(path, document).unwrap();
        assert_eq!(
            response(&root, "ru"),
            serde_json::from_str::<Value>(RUSSIAN).unwrap()
        );
    }

    #[test]
    fn limits_the_entire_file_in_bytes() {
        let (root, path) = locale_path();
        let mut bytes = RUSSIAN.as_bytes().to_vec();
        bytes.resize(MAX_BYTES as usize, b' ');
        fs::write(&path, &bytes).unwrap();
        assert_eq!(response(&root, "ru"), serde_json::from_str::<Value>(RUSSIAN).unwrap());
        bytes.push(b' ');
        fs::write(path, bytes).unwrap();
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
    }

    #[test]
    fn refuses_a_directory_in_place_of_a_file() {
        let (root, path) = locale_path();
        fs::create_dir(path).unwrap();
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn refuses_a_hard_linked_file() {
        let (root, path) = locale_path();
        let target = root.path().join("other.json");
        fs::write(&target, RUSSIAN).unwrap();
        fs::hard_link(target, path).unwrap();
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[test]
    fn replacement_cannot_redirect_a_pinned_directory() {
        let (root, _) = locale_path();
        let directory = root.path().join("locales");
        let moved = root.path().join("old");
        let (_handle, pinned) = pin_directory(&directory).unwrap();
        #[cfg(windows)]
        assert!(fs::rename(&directory, moved).is_err());
        #[cfg(target_os = "linux")]
        {
            fs::rename(&directory, moved).unwrap();
            let outside = root.path().join("outside");
            fs::create_dir(&outside).unwrap();
            fs::write(outside.join("ru.json"), RUSSIAN).unwrap();
            std::os::unix::fs::symlink(outside, directory).unwrap();
        }
        assert!(open_locale(&pinned, "ru").is_none());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn refuses_a_linked_locales_directory() {
        let root = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("ru.json"), RUSSIAN).unwrap();
        let link = root.path().join("locales");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), link).unwrap();
        #[cfg(windows)]
        junction::create(outside.path(), link).unwrap();
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn refuses_a_linked_file() {
        let (root, path) = locale_path();
        let target = root.path().join("other.json");
        fs::write(&target, RUSSIAN).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, path).unwrap();
        #[cfg(windows)]
        if let Err(error) = std::os::windows::fs::symlink_file(target, path) {
            // Creating symbolic links can require SeCreateSymbolicLinkPrivilege.
            assert_eq!(error.raw_os_error(), Some(1314), "{error}");
            return;
        }
        assert_eq!(response(&root, "ru"), json!({"language":"ru","strings":{}}));
    }
}
