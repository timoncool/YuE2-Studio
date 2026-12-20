use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use zip::read::{ArchiveOffset, Config};
use zip::unstable::format::blocks::{
    Zip32CentralDirectoryEnd, Zip64CentralDirectoryEndLocator, ZipCentralEntryBlock,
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
    Batch::new(reader)?.read(index)
}

pub(super) struct Batch<R> {
    zip: ZipArchive<R>,
    songs: Vec<(Item, usize)>,
}

impl<R: Read + Seek> Batch<R> {
    pub(super) fn new(reader: R) -> Result<Self> {
        let mut zip = open(reader)?;
        let songs = scan(&mut zip)?;
        Ok(Self { zip, songs })
    }

    pub(super) fn len(&self) -> usize {
        self.songs.len()
    }

    pub(super) fn read(&mut self, index: usize) -> Result<(Item, Vec<u8>)> {
        let (item, entry) = self.songs.get(index).context("Invalid song index")?;
        let audio = read_entry(&mut self.zip, *entry, item.bytes)?;
        Ok((item.clone(), audio))
    }
}

struct Directory {
    start: u64,
    size: u64,
    count: u64,
}

fn directory_bounds(reader: &mut (impl Read + Seek)) -> Result<Directory> {
    const END: usize = 22;
    const LOCATOR: usize = 20;
    const WINDOW: usize = END + u16::MAX as usize + LOCATOR;
    let length = reader.seek(SeekFrom::End(0))?;
    let start = length.saturating_sub(WINDOW as u64);
    reader.seek(SeekFrom::Start(start))?;
    let mut tail = vec![0; (length - start) as usize];
    reader.read_exact(&mut tail)?;

    // zip searches backwards and can accept trailing bytes. Require its last
    // complete candidate to terminate exactly at EOF, including the comment.
    let index = tail
        .windows(END)
        .enumerate()
        .rev()
        .find_map(|(index, bytes)| {
            let comment = usize::from(u16::from_le_bytes([bytes[20], bytes[21]]));
            (bytes.starts_with(b"PK\x05\x06") && index + END + comment <= tail.len())
                .then_some(index)
        })
        .context("Missing ZIP end record")?;
    let mut suffix = &tail[index..];
    let end = Zip32CentralDirectoryEnd::parse(&mut suffix)?;
    ensure!(
        suffix.is_empty()
            && end.disk_number == 0
            && end.disk_with_central_directory == 0
            && end.number_of_files_on_this_disk == end.number_of_files,
        "Invalid ZIP end record"
    );

    let (directory, boundary) = if end.may_be_zip64() {
        let at = index.checked_sub(LOCATOR).context("Missing ZIP64 locator")?;
        let locator = Zip64CentralDirectoryEndLocator::parse(&mut &tail[at..index])?;
        let offset = locator.end_of_central_directory_offset;
        let span = (start + at as u64)
            .checked_sub(offset)
            .context("Invalid ZIP64 offset")?;
        ensure!(span <= 56 + MIB, "ZIP64 extensible metadata too large");
        ensure!(
            span >= 56 && locator.disk_with_central_directory == 0 && locator.number_of_disks == 1,
            "Invalid ZIP64 locator"
        );
        reader.seek(SeekFrom::Start(offset))?;
        let mut record = [0; 56];
        reader.read_exact(&mut record)?;
        let count = u64::from_le_bytes(record[32..40].try_into()?);
        let size = u64::from_le_bytes(record[40..48].try_into()?);
        let position = u64::from_le_bytes(record[48..56].try_into()?);
        ensure!(
            record.starts_with(b"PK\x06\x06")
                && u64::from_le_bytes(record[4..12].try_into()?) == span - 12
                && record[16..24] == [0; 8]
                && record[24..32] == record[32..40]
                && (end.number_of_files == u16::MAX || u64::from(end.number_of_files) == count)
                && (end.central_directory_size == u32::MAX
                    || u64::from(end.central_directory_size) == size)
                && (end.central_directory_offset == u32::MAX
                    || u64::from(end.central_directory_offset) == position),
            "Inconsistent ZIP64 end record"
        );
        (
            Directory {
                start: position,
                size,
                count,
            },
            offset,
        )
    } else {
        (
            Directory {
                start: u64::from(end.central_directory_offset),
                size: u64::from(end.central_directory_size),
                count: u64::from(end.number_of_files),
            },
            start + index as u64,
        )
    };
    ensure!((1..=6144).contains(&directory.count), "Invalid ZIP file count");
    ensure!(directory.size <= 16 * MIB, "ZIP directory too large");
    ensure!(
        directory.start.checked_add(directory.size) == Some(boundary),
        "Wrong ZIP directory size"
    );
    Ok(directory)
}

fn open<R: Read + Seek>(mut reader: R) -> Result<ZipArchive<R>> {
    let directory = directory_bounds(&mut reader)?;
    reader.seek(SeekFrom::Start(directory.start))?;
    let mut remaining = directory.size;
    let mut original_names = Vec::new();
    for _ in 0..directory.count {
        remaining = remaining.checked_sub(46).context("Truncated ZIP directory")?;
        let header = ZipCentralEntryBlock::parse(&mut reader)?;
        let skip = u64::from(header.extra_field_length) + u64::from(header.file_comment_length);
        remaining = remaining
            .checked_sub(u64::from(header.file_name_length) + skip)
            .context("ZIP entry exceeds directory bounds")?;
        let mut name = vec![0; usize::from(header.file_name_length)];
        reader.read_exact(&mut name)?;
        original_names.push(name);
        reader.seek(SeekFrom::Current(skip as i64))?;
    }
    ensure!(remaining == 0, "Unexpected data after ZIP directory entries");

    // The validated directory abuts its end record. Pin the same offsets so
    // the reader cannot search for another ZIP64 record in the payload.
    let config = Config {
        archive_offset: ArchiveOffset::Known(0),
    };
    let zip = ZipArchive::with_config(config, reader)?;
    // name_raw() already includes Unicode Path overrides in zip 9.
    ensure!(
        zip.file_names_raw().eq(original_names.iter().map(Vec::as_slice)),
        "Duplicate or overridden ZIP name"
    );
    ensure!(
        zip.len() as u64 == directory.count && zip.central_directory_start() == directory.start,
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
    // Allow 1% overhead for DEFLATE blocks, including incompressible input.
    const COMPRESSED_LIMIT: u64 = MIB + MIB / 100;
    let mut compressed_remaining = 16 * COMPRESSED_LIMIT;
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
                let compressed = file.compressed_size();
                ensure!(
                    compressed <= COMPRESSED_LIMIT && compressed <= compressed_remaining,
                    "Compressed song metadata too large"
                );
                compressed_remaining -= compressed;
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
