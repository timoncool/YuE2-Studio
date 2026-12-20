use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use zip::unstable::{
    format::blocks::{Zip32CentralDirectoryEnd, ZipCentralEntryBlock},
    read::ZipIterable,
};
use zip::{CompressionMethod, ZipArchive};

pub(super) const FORMAT: &str = "ums-song-v1";
const MIB: u64 = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub(crate) struct Item {
    pub index: usize,
    pub song_id: String,
    pub title: String,
    pub caption: String,
    pub lyrics: String,
    pub extension: String,
    pub bytes: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    song_id: String,
    title: String,
    caption: String,
    lyrics: String,
    audio: String,
}

pub(crate) fn inspect(reader: impl Read + Seek) -> Result<Vec<Item>> {
    let mut zip = open(reader)?;
    Ok(scan(&mut zip)?.into_iter().map(|(item, _)| item).collect())
}

pub(crate) fn read(reader: impl Read + Seek, index: usize) -> Result<(Item, Vec<u8>)> {
    let mut zip = open(reader)?;
    let (item, entry) = scan(&mut zip)?
        .into_iter()
        .nth(index)
        .context("Invalid song index")?;
    let audio = read_entry(&mut zip, entry, item.bytes)?;
    Ok((item, audio))
}

fn bound_zip64_metadata(reader: &mut (impl Read + Seek)) -> Result<()> {
    // Both zip readers can try earlier end records if a later candidate fails.
    // A ZIP64 record must end at its locator, even with a prepended archive offset.
    const LOCATOR: usize = 20;
    const WINDOW: usize = LOCATOR + size_of::<Zip32CentralDirectoryEnd>() + 4 + (1 << 16);
    let length = reader.seek(SeekFrom::End(0))?;
    let start = length.saturating_sub(WINDOW as u64);
    reader.seek(SeekFrom::Start(start))?;
    let mut tail = vec![0; (length - start) as usize];
    reader.read_exact(&mut tail)?;
    for (index, candidate) in tail.windows(LOCATOR + 4).enumerate() {
        if candidate.starts_with(b"PK\x06\x07") && candidate.ends_with(b"PK\x05\x06") {
            let offset = u64::from_le_bytes(candidate[8..16].try_into()?);
            let locator = start + index as u64;
            ensure!(
                locator.saturating_sub(offset) <= 56 + MIB,
                "ZIP64 extensible metadata too large"
            );
        }
    }
    Ok(())
}

fn open<R: Read + Seek>(mut reader: R) -> Result<ZipArchive<R>> {
    bound_zip64_metadata(&mut reader)?;
    // Bound the raw entry count before ZipArchive builds its in-memory index.
    let mut directory = ZipIterable::try_new(&mut reader, Default::default())?;
    let count = directory.len();
    ensure!((1..=6144).contains(&count), "Invalid ZIP file count");
    // Both ZIP readers stop at the declared count, even if more records follow.
    let cursor = directory.files()?.reader_mut();
    let start = cursor.stream_position()?;
    let mut original_names = Vec::new();
    for _ in 0..count {
        let header = ZipCentralEntryBlock::parse(cursor)?;
        let mut name = vec![0; usize::from(header.file_name_length)];
        cursor.read_exact(&mut name)?;
        original_names.push(name);
        let variable = i64::from(header.extra_field_length) + i64::from(header.file_comment_length);
        cursor.seek(SeekFrom::Current(variable))?;
    }
    let end = cursor.stream_position()?;
    let mut signature = [0; 4];
    cursor.read_exact(&mut signature)?;
    let (size, footer_len) = match &signature {
        b"PK\x05\x06" => {
            cursor.seek(SeekFrom::Current(8))?;
            let mut size = [0; 4];
            cursor.read_exact(&mut size)?;
            (u64::from(u32::from_le_bytes(size)), 22)
        }
        b"PK\x06\x06" => {
            let mut record = [0; 8];
            cursor.read_exact(&mut record)?;
            cursor.seek(SeekFrom::Current(28))?;
            let mut size = [0; 8];
            cursor.read_exact(&mut size)?;
            // ZIP64 record prefix, locator, and classic end record.
            let footer = u64::from_le_bytes(record)
                .checked_add(12 + 20 + 22)
                .context("Invalid ZIP64 footer length")?;
            (u64::from_le_bytes(size), footer)
        }
        _ => anyhow::bail!("Unexpected data after ZIP directory entries"),
    };
    ensure!(
        start.checked_add(size) == Some(end),
        "Wrong ZIP directory size"
    );
    let file_len = cursor.seek(SeekFrom::End(0))?;
    let zip = ZipArchive::new(reader)?;
    // name_raw() already includes Unicode Path overrides in zip 9.
    ensure!(
        zip.file_names_raw().eq(original_names.iter().map(Vec::as_slice)),
        "Duplicate or overridden ZIP name"
    );
    ensure!(
        zip.len() == count
            && zip.central_directory_start() == start
            && end.checked_add(footer_len)
                .and_then(|offset| offset.checked_add(zip.comment().len() as u64))
                == Some(file_len),
        "Inconsistent ZIP directory"
    );
    Ok(zip)
}

fn read_entry(
    zip: &mut ZipArchive<impl Read + Seek>,
    entry: usize,
    expected: u64,
) -> Result<Vec<u8>> {
    // Read through EOF for CRC verification, but stop on the first excess byte.
    let mut bytes = Vec::new();
    zip.by_index(entry)?
        .take(expected + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 == expected, "Wrong ZIP entry length");
    Ok(bytes)
}

fn scan(zip: &mut ZipArchive<impl Read + Seek>) -> Result<Vec<(Item, usize)>> {
    let mut folders = HashMap::new();
    let mut manifests = Vec::new();
    let mut remaining = 16 * MIB;
    for entry in 0..zip.len() {
        let file = zip.by_index_data(entry)?;
        ensure!(file.is_file() && !file.encrypted(), "Expected a plain file");
        let path = std::str::from_utf8(file.name_raw())?;
        ensure!(
            file.name()? == path
                && !path.contains(['\\', ':'])
                && !path.chars().any(char::is_control),
            "Unsafe ZIP name"
        );
        let (folder, name) = path.split_once('/').context("Missing song folder")?;
        ensure!(
            !folder.is_empty() && !folder.ends_with(['.', ' ']) && !name.contains('/'),
            "Invalid song folder"
        );
        let audio = folders.entry(folder.to_owned()).or_insert(None);
        let size = file.size();
        match name {
            "settings.txt" | "score.abc" | "score.mid" | "transcription.mid" => {}
            "song.json" => {
                ensure!(manifests.len() < 1024, "Too many songs");
                ensure!(size <= MIB && size <= remaining, "Song metadata too large");
                remaining -= size;
                manifests.push((folder.to_owned(), entry, size));
            }
            _ => {
                let extension = name.strip_prefix("audio.").context("Unexpected song file")?;
                ensure!(
                    (1..=8).contains(&extension.len())
                        && extension.bytes().all(|byte| byte.is_ascii_alphanumeric()),
                    "Invalid audio extension"
                );
                ensure!(audio.is_none(), "Multiple audio files in song folder");
                ensure!(
                    file.compression() == CompressionMethod::Stored
                        && file.compressed_size() == size
                        && (1..=512 * MIB).contains(&size),
                    "Invalid audio storage or size"
                );
                *audio = Some((entry, extension.to_owned(), size));
            }
        }
        ensure!(folders.len() <= 1024, "Too many song folders");
    }

    // Check local headers and duplicates before reading any entry contents.
    zip.validate_header_consistency()?;
    let mut ids = HashSet::new();
    let mut songs = Vec::new();
    for (folder, entry, size) in manifests {
        let (audio, extension, bytes) = folders
            .remove(&folder)
            .flatten()
            .context("Missing song audio")?;
        let data = read_entry(zip, entry, size)?;
        ensure!(
            data.trim_ascii_start().starts_with(b"{"),
            "Expected song object"
        );
        let song: Manifest = serde_json::from_slice(&data)?;
        ensure!(song.format == FORMAT, "Unsupported song format");
        ensure!(song.audio == format!("audio.{extension}"), "Wrong song audio");
        ensure!(
            !song.song_id.trim().is_empty() && ids.insert(song.song_id.clone()),
            "Missing or duplicate song ID"
        );
        let item = Item {
            index: songs.len(),
            song_id: song.song_id,
            title: song.title,
            caption: song.caption,
            lyrics: song.lyrics,
            extension,
            bytes,
        };
        songs.push((item, audio));
    }
    ensure!(folders.is_empty() && !songs.is_empty(), "Missing song.json");
    Ok(songs)
}
