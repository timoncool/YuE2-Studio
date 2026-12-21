//! HoppouAI ACE Music v1 Flash LM LoRA v3 to HOT-Step's native LM layout.
use anyhow::{Context, ensure};
use serde::Deserialize;
use serde::de::{DeserializeSeed, Deserializer, MapAccess, Visitor};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::ops::Range;
use std::path::Path;

const RANK: u64 = 64;
const ROW_BYTES: usize = RANK as usize * 4;
pub(super) const PAYLOAD: u64 = 250_085_376;

const MLP: &[(&str, &str, u64, u64)] = &[
    ("mlp/gate_proj", "ffn_gate", 2048, 6144),
    ("mlp/up_proj", "ffn_up", 2048, 6144),
    ("mlp/down_proj", "ffn_down", 6144, 2048),
];
const SELF_ATTN: &[(&str, &str, u64, u64)] = &[
    ("self_attn/q_proj", "attn_q", 2048, 4096),
    ("self_attn/k_proj", "attn_k", 2048, 512),
    ("self_attn/v_proj", "attn_v", 2048, 512),
    ("self_attn/o_proj", "attn_output", 2048, 2048),
];
const LINEAR_ATTN: &[(&str, &str, u64, u64)] = &[
    ("linear_attn/out_proj", "ssm_out", 2048, 2048),
    ("linear_attn/in_proj_qkv", "attn_qkv_gate", 2048, 6144),
];

struct Pair {
    a: u64,
    b: u64,
    input: u64,
    output: u64,
}

struct Site {
    base: String,
    main: Pair,
    gate: Option<Pair>,
}

pub(crate) fn validate(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<()> {
    layout(tensors, payload).map(drop)
}

fn layout(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<Vec<Site>> {
    ensure!(payload == PAYLOAD && tensors.len() == 301, "Invalid Hoppou v3 size or tensor count");
    let meta = tensors.get("__metadata__").context("Missing Hoppou metadata")?;
    ensure!(
        meta["base"] == "ACE Music v1 Flash lm" && meta["rank"] == "64" && meta["alpha"] == "64.0"
            && meta.as_object().is_some_and(|fields| fields.values().all(Value::is_string)),
        "Invalid Hoppou v3 metadata"
    );

    let mut ranges = Vec::new();
    let mut sites = Vec::new();
    for layer in 0..24 {
        let block = if layer < 16 { layer } else { layer + 16 };
        let mut pair = |module: &str, input, output| -> anyhow::Result<Pair> {
            let mut factor = |side: &str, rows: u64, cols: u64| -> anyhow::Result<u64> {
                let name = format!("{layer}/{module}/{side}");
                let tensor = tensors.get(&name).with_context(|| format!("Missing {name}"))?;
                ensure!(
                    tensor.as_object().is_some_and(|fields| fields.len() == 3)
                        && tensor["dtype"] == "F32" && tensor["shape"] == json!([rows, cols]),
                    "Invalid Hoppou tensor: {name}"
                );
                let [start, end] = <[u64; 2]>::deserialize(&tensor["data_offsets"])?;
                ensure!(
                    end <= payload && end.checked_sub(start) == Some(rows * cols * 4),
                    "Invalid Hoppou offsets: {name}"
                );
                ranges.push((start, end));
                Ok(start)
            };
            Ok(Pair {
                a: factor("A", RANK, input)?,
                b: factor("B", output, RANK)?,
                input,
                output,
            })
        };
        let attention = if layer % 4 == 3 { SELF_ATTN } else { LINEAR_ATTN };
        for &(module, slot, input, output) in MLP.iter().chain(attention) {
            let main = pair(module, input, output)?;
            let gate = if slot == "attn_qkv_gate" {
                Some(pair("linear_attn/in_proj_z", input, 2048)?)
            } else {
                None
            };
            sites.push(Site { base: format!("blk.{block}.{slot}"), main, gate });
        }
    }
    ranges.sort_unstable();
    let mut cursor = 0;
    for (start, end) in ranges {
        ensure!(start == cursor, "Gap or overlap in Hoppou payload");
        cursor = end;
    }
    ensure!(cursor == payload, "Incomplete Hoppou payload");
    Ok(sites)
}

fn native_header(sites: &[Site]) -> anyhow::Result<Vec<u8>> {
    let mut tensors = BTreeMap::new();
    tensors.insert("__metadata__".to_owned(), json!({"format":"flash-lm-lora-v1"}));
    tensors.insert("lora.scale".to_owned(), json!({"shape":[1],"dtype":"F32","data_offsets":[0,4]}));
    let mut offset = 4;
    for site in sites {
        let (rank, output) = match &site.gate {
            Some(gate) => (2 * RANK, site.main.output + gate.output),
            None => (RANK, site.main.output),
        };
        for (side, rows, cols) in [("lora_a", rank, site.main.input), ("lora_b", output, rank)] {
            let end = offset + rows * cols * 4;
            tensors.insert(format!("{}.{side}", site.base),
                json!({"shape":[rows,cols],"dtype":"F32","data_offsets":[offset,end]}));
            offset = end;
        }
    }
    let mut header = serde_json::to_vec(&tensors)?;
    header.resize(header.len().next_multiple_of(8), b' ');
    ensure!(header.len() as u64 <= super::MAX_HEADER_BYTES, "Native Flash header too large");
    Ok(header)
}

fn write_native(
    source: &mut (impl Read + Seek),
    payload_start: u64,
    target: &mut impl Write,
    sites: &[Site],
) -> anyhow::Result<()> {
    let header = native_header(sites)?;
    target.write_all(&(header.len() as u64).to_le_bytes())?;
    target.write_all(&header)?;
    target.write_all(&1.0f32.to_le_bytes())?;

    enum Block { Dense, Qkv, Gate }
    let mut buffer = [0u8; ROW_BYTES * 256];
    let zeros = [0u8; ROW_BYTES];
    let mut copy = |offset, count: u64, block: Block| -> anyhow::Result<()> {
        source.seek(SeekFrom::Start(payload_start + offset))?;
        let mut remaining = count as usize * ROW_BYTES;
        while remaining > 0 {
            let len = remaining.min(buffer.len());
            let bytes = &mut buffer[..len];
            source.read_exact(bytes)?;
            ensure!(
                bytes.chunks_exact(4).all(|v| f32::from_le_bytes(v.try_into().unwrap()).is_finite()),
                "Non-finite Hoppou weight"
            );
            match block {
                Block::Dense => target.write_all(bytes)?,
                Block::Qkv | Block::Gate => {
                    for row in bytes.chunks_exact(ROW_BYTES) {
                        if matches!(block, Block::Gate) {
                            target.write_all(&zeros)?;
                        }
                        target.write_all(row)?;
                        if matches!(block, Block::Qkv) {
                            target.write_all(&zeros)?;
                        }
                    }
                }
            }
            remaining -= len;
        }
        Ok(())
    };
    for site in sites {
        let main = &site.main;
        copy(main.a, main.input, Block::Dense)?;
        if let Some(gate) = &site.gate {
            // Independent projections require [A_qkv; A_z] and diag(B_qkv, B_z).
            copy(gate.a, gate.input, Block::Dense)?;
            copy(main.b, main.output, Block::Qkv)?;
            copy(gate.b, gate.output, Block::Gate)?;
        } else {
            copy(main.b, main.output, Block::Dense)?;
        }
    }
    target.flush()?;
    Ok(())
}

// A plain JSON map would silently keep only the last occurrence of a tensor or field.
enum HeaderMap {
    Root,
    Metadata,
    Tensor,
}

impl<'de> DeserializeSeed<'de> for HeaderMap {
    type Value = BTreeMap<String, Value>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for HeaderMap {
    type Value = BTreeMap<String, Value>;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a safetensors object with unique keys")
    }

    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
        let mut fields = BTreeMap::new();
        while let Some(key) = map.next_key::<String>()? {
            let value = match self {
                Self::Root => {
                    if fields.len() >= 301 {
                        return Err(serde::de::Error::custom("Too many Hoppou tensors"));
                    }
                    let kind = if key == "__metadata__" { Self::Metadata } else { Self::Tensor };
                    let tensor = map.next_value_seed(kind)?;
                    Value::Object(tensor.into_iter().collect())
                }
                Self::Metadata => Value::String(map.next_value::<String>()?),
                Self::Tensor => match key.as_str() {
                    "dtype" => Value::String(map.next_value::<String>()?),
                    "shape" | "data_offsets" => {
                        let pair = map.next_value::<[u64; 2]>()?;
                        json!(pair)
                    }
                    _ => return Err(serde::de::Error::custom("Unknown Hoppou tensor field")),
                },
            };
            if fields.insert(key, value).is_some() {
                return Err(serde::de::Error::custom("Duplicate Hoppou header key"));
            }
        }
        Ok(fields)
    }
}

fn check_path(path: &Path) -> anyhow::Result<()> {
    for component in path.ancestors().filter(|p| !p.as_os_str().is_empty()) {
        let metadata = component.symlink_metadata()?;
        ensure!(!metadata.is_symlink(), "Links are not allowed in Hoppou paths");
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            ensure!(metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                "Reparse points are not allowed in Hoppou paths");
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn open_component(
    parent: Option<&File>,
    component: std::path::Component<'_>,
    directory: bool,
) -> std::io::Result<File> {
    use std::ffi::CString;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;

    let name = CString::new(component.as_os_str().as_bytes())?;
    let dir = parent.map_or(libc::AT_FDCWD, AsRawFd::as_raw_fd);
    let flags = if directory {
        libc::O_PATH | libc::O_DIRECTORY
    } else {
        libc::O_RDONLY | libc::O_NONBLOCK
    };
    // Each lookup is one component relative to a live descriptor, never a re-resolved prefix.
    let fd = unsafe { libc::openat(dir, name.as_ptr(), flags | libc::O_CLOEXEC | libc::O_NOFOLLOW) };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // A successful openat returns a new descriptor owned solely by this File.
    Ok(unsafe { File::from_raw_fd(fd) })
}

#[cfg(target_os = "linux")]
fn open_source_file(path: &Path) -> anyhow::Result<File> {
    let mut components = path.components();
    let leaf = components.next_back().context("Missing Hoppou filename")?;
    let mut parent = None;
    for component in components {
        parent = Some(open_component(parent.as_ref(), component, true)?);
    }
    Ok(open_component(parent.as_ref(), leaf, false)?)
}

#[cfg(windows)]
fn pin_directories(path: &Path) -> anyhow::Result<Vec<File>> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_SHARE_READ,
    };

    // Keep each checked prefix open without write/delete sharing until the leaf is open.
    let parents: Vec<_> = path.ancestors().skip(1).collect();
    let mut guards = Vec::new();
    for parent in parents.into_iter().rev() {
        let directory = File::options().read(true).share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(parent)?;
        let metadata = directory.metadata()?;
        ensure!(metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Invalid or linked Hoppou directory");
        guards.push(directory);
    }
    Ok(guards)
}

#[cfg(windows)]
fn open_source_file(path: &Path) -> anyhow::Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ};

    let absolute = std::path::absolute(path)?;
    let _directories = pin_directories(&absolute)?;
    Ok(File::options().read(true).share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(absolute)?)
}

#[cfg(target_os = "macos")]
fn open_source_file(path: &Path) -> anyhow::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;
    const O_NOFOLLOW_ANY: i32 = 0x20000000;
    const O_NONBLOCK: i32 = 0x0004;
    Ok(File::options().read(true).custom_flags(O_NOFOLLOW_ANY | O_NONBLOCK).open(path)?)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn open_source_file(_: &Path) -> anyhow::Result<File> {
    anyhow::bail!("Cannot securely open a Hoppou source without following links on this platform")
}

fn open_source(path: &Path) -> anyhow::Result<File> {
    let file = open_source_file(path)?;
    let metadata = file.metadata()?;
    ensure!(metadata.is_file(), "Expected a regular Hoppou file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(metadata.nlink() == 1, "Linked Hoppou file");
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, GetFileInformationByHandle,
        };
        let mut info = std::mem::MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
        // The handle stays open and the API initializes the entire structure on success.
        let info = unsafe {
            if GetFileInformationByHandle(file.as_raw_handle(), info.as_mut_ptr()) == 0 {
                return Err(std::io::Error::last_os_error().into());
            }
            info.assume_init()
        };
        ensure!(info.nNumberOfLinks == 1 && info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "Linked Hoppou file");
    }
    Ok(file)
}

fn read_source(source: &Path) -> anyhow::Result<(File, Range<u64>, Vec<Site>)> {
    let mut file = open_source(source)?;
    let mut bytes = [0; 8];
    file.read_exact(&mut bytes)?;
    let size = u64::from_le_bytes(bytes);
    ensure!((2..=super::MAX_HEADER_BYTES).contains(&size), "Invalid Hoppou header length");
    let payload = (8 + size)..file.metadata()?.len();
    ensure!(payload.end == payload.start + PAYLOAD, "Invalid Hoppou file length");
    let mut header = vec![0; size as usize];
    file.read_exact(&mut header)?;
    let sites = parse_header(&header)?;
    Ok((file, payload, sites))
}

fn parse_header(header: &[u8]) -> anyhow::Result<Vec<Site>> {
    ensure!(header.first() == Some(&b'{'), "Invalid Hoppou header start");
    let mut decoder = serde_json::Deserializer::from_slice(header);
    let tensors = HeaderMap::Root.deserialize(&mut decoder)?;
    decoder.end()?;
    layout(&tensors, PAYLOAD)
}

pub(super) fn inspect(source: &Path) -> anyhow::Result<()> {
    read_source(source).map(drop)
}

/// The caller owns the private temporary directory containing `target`.
pub(crate) fn convert(source: &Path, target: &Path) -> anyhow::Result<()> {
    let (mut file, payload, sites) = read_source(source)?;
    create_native(&mut file, payload, target, &sites)
}

fn create_native(file: &mut File, payload: Range<u64>, target: &Path, sites: &[Site]) -> anyhow::Result<()> {
    check_path(target.parent().context("Missing Hoppou target directory")?)?;
    let output = File::create_new(target)?;
    let result = (|| -> anyhow::Result<()> {
        write_native(file, payload.start, &mut BufWriter::new(output), sites)?;
        ensure!(file.metadata()?.len() == payload.end, "Hoppou file length changed");
        let adapter = super::inspect(target)?;
        ensure!(!adapter.hoppou && !adapter.dit && adapter.kind == super::Kind::Lora,
            "Expected a native Flash LM LoRA adapter");
        Ok(())
    })();
    if let Err(error) = result {
        std::fs::remove_file(target)
            .with_context(|| format!("Failed to remove incomplete Flash adapter after: {error}"))?;
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::music_recipes::adapter as native;
    use std::env::temp_dir;
    use std::fs;

    fn fixture_dir(root: &Path) -> tempfile::TempDir {
        tempfile::tempdir_in(root.canonicalize().unwrap()).unwrap()
    }

    fn source_header() -> BTreeMap<String, Value> {
        let mut tensors = BTreeMap::new();
        tensors.insert("__metadata__".into(), json!({
            "base": "ACE Music v1 Flash lm", "rank": "64", "alpha": "64.0"
        }));
        let mut end = PAYLOAD;
        for layer in 0..24 {
            let mut pair = |module: &str, input: u64, output: u64| {
                for (side, rows, cols) in [("A", 64, input), ("B", output, 64)] {
                    let start = end - rows * cols * 4;
                    tensors.insert(format!("{layer}/{module}/{side}"),
                        json!({"shape":[rows,cols],"dtype":"F32","data_offsets":[start,end]}));
                    end = start;
                }
            };
            pair("mlp/gate_proj", 2048, 6144);
            pair("mlp/down_proj", 6144, 2048);
            pair("mlp/up_proj", 2048, 6144);
            if layer % 4 == 3 {
                pair("self_attn/q_proj", 2048, 4096);
                pair("self_attn/k_proj", 2048, 512);
                pair("self_attn/v_proj", 2048, 512);
                pair("self_attn/o_proj", 2048, 2048);
            } else {
                pair("linear_attn/in_proj_z", 2048, 2048);
                pair("linear_attn/in_proj_qkv", 2048, 6144);
                pair("linear_attn/out_proj", 2048, 2048);
            }
        }
        assert_eq!(end, 0);
        tensors
    }

    #[test]
    fn full_v3_layout_remaps_physical_blocks_and_only_fuses_linear_inputs() {
        let bytes = serde_json::to_vec(&source_header()).unwrap();
        let mut decoder = serde_json::Deserializer::from_slice(&bytes);
        let tensors = HeaderMap::Root.deserialize(&mut decoder).unwrap();
        decoder.end().unwrap();
        validate(&tensors, PAYLOAD).unwrap();
        assert!(!native::validate(&tensors, PAYLOAD).unwrap());
        assert!(native::classify_native(&tensors, PAYLOAD).is_err());
        let sites = layout(&tensors, PAYLOAD).unwrap();
        assert_eq!(sites.len(), 132);
        assert_eq!(sites.iter().filter(|s| s.gate.is_some()).count(), 18);
        let header = native_header(&sites).unwrap();
        assert_eq!(header.len() % 8, 0);
        let output: BTreeMap<String, Value> = serde_json::from_slice(&header).unwrap();
        assert!(!native::validate(&output, 287_834_116).unwrap());
        assert!(validate(&output, 287_834_116).is_err());
        assert_eq!(output["__metadata__"]["format"], "flash-lm-lora-v1");
        assert_eq!(output["blk.15.attn_q.lora_b"]["shape"], json!([4096,64]));
        assert_eq!(output["blk.32.attn_qkv_gate.lora_a"]["shape"], json!([128,2048]));
        assert_eq!(output["blk.32.attn_qkv_gate.lora_b"]["shape"], json!([8192,128]));
        assert_eq!(output["blk.32.ssm_out.lora_a"]["shape"], json!([64,2048]));
        assert_eq!(output["blk.39.attn_k.lora_b"]["shape"], json!([512,64]));
        assert!(!output.contains_key("blk.16.ffn_gate.lora_a"));
        for (block, slot, layer, module) in [
            (15, "attn_output", 15, "self_attn/o_proj"),
            (32, "ffn_up", 16, "mlp/up_proj"),
            (39, "ffn_down", 23, "mlp/down_proj"),
        ] {
            let site = sites.iter().find(|s| s.base == format!("blk.{block}.{slot}")).unwrap();
            let b = format!("{layer}/{module}/B");
            assert_eq!(tensors[&b]["data_offsets"][0], site.main.b);
        }
    }

    #[test]
    fn hub_requires_flash_corpus_for_hoppou_even_without_dit() {
        use crate::music_recipes::{Profile, Recipe, components, hotstep_cover};

        let engine = hotstep_cover::ENGINE;
        let table = serde_json::from_str(include_str!("../../../../../distribution/components-src/ace-music.json")).unwrap();
        let snapshot = components::ModelSets::fixture(engine, table);
        let set = snapshot.sets().unwrap()[0].clone();
        let mut recipe = Recipe::decode(engine, &set, set.recipe.as_ref().unwrap()).unwrap();
        recipe.dit_adapter_format = None;
        recipe.adapter_kinds.clear();
        let mut profiles = [Profile { engine, set, recipe, snapshot }];
        let adapter = native::classify(&source_header(), PAYLOAD).unwrap();
        assert!(adapter.hoppou);
        assert_eq!(adapter.for_hub(&profiles).unwrap(), ("lora", false));
        for dit in [false, true] {
            assert!(adapter.supported_by(dit, &[], true));
            assert!(!adapter.supported_by(dit, &[], false));
        }
        profiles[0].recipe.adapter_runtime = None;
        assert!(adapter.for_hub(&profiles).is_err());
        profiles[0].recipe.adapter_runtime = Some("other".into());
        assert!(adapter.for_hub(&profiles).is_err());
    }

    #[test]
    fn strict_source_header_rejects_ambiguous_bytes_and_mixed_layouts() {
        let mut tensors = source_header();
        let header = serde_json::to_string(&tensors).unwrap();
        parse_header(header.as_bytes()).unwrap();
        let dtype = r#""dtype":"F32""#;
        for bad in [
            format!(" {header}"),
            format!("{header}{{}}"),
            header.replacen(dtype, &format!("{dtype},{dtype}"), 1),
        ] {
            assert!(parse_header(bad.as_bytes()).is_err());
        }
        let a = tensors.remove("0/mlp/gate_proj/A").unwrap();
        tensors.insert("blk.0.ffn_gate.lora_a".into(), a);
        assert!(native::classify(&tensors, PAYLOAD).is_err());
        assert!(parse_header(&serde_json::to_vec(&tensors).unwrap()).is_err());
        tensors.insert("lora.scale".into(), json!({"shape":[1],"dtype":"F32","data_offsets":[0,4]}));
        assert!(native::classify(&tensors, PAYLOAD).is_err());
    }

    #[test]
    fn native_render_keeps_the_original_path_and_slot() {
        let dir = fixture_dir(&temp_dir());
        let source = dir.path().join("hoppou.safetensors");
        let work = fixture_dir(dir.path());
        for (site, dit) in [("blk.0.attn_q", false), ("backbone.layer.0.attn.q", true)] {
            let (tensors, size) = native::fixtures::header(&[(site, native::fixtures::LORA)]);
            let header = serde_json::to_vec(&tensors).unwrap();
            let mut data = (header.len() as u64).to_le_bytes().to_vec();
            data.extend(header);
            data.resize(data.len() + size as usize, 0);
            fs::write(&source, &data).unwrap();
            assert_eq!(native::compatible(&source, true, &[]).unwrap(), if dit { "dit" } else { "lm" });
            assert_eq!(native::prepare_for_render(source.clone(), work.path()).unwrap(), (source.clone(), dit));
            assert_eq!(fs::read(&source).unwrap(), data);
            assert!(fs::read_dir(work.path()).unwrap().next().is_none());
        }
    }

    #[test]
    fn header_parser_rejects_nested_fields_before_reading_the_array_tail() {
        let mut header = String::from(r#"{"x":{"data_offsets":["#);
        header.push_str(&r#"{"n":0},"#.repeat(4096));
        header.push_str("0]}}");
        let mut decoder = serde_json::Deserializer::from_str(&header);
        let error = HeaderMap::Root.deserialize(&mut decoder).unwrap_err();
        assert!(error.column() < 64, "{error}");

        for header in [
            r#"{"x":{"data_offsets":[0,4,8]}}"#,
            r#"{"x":{"shape":[64]}}"#,
            r#"{"x":{"shape":[64,{}]}}"#,
            r#"{"x":{"dtype":["F32"]}}"#,
            r#"{"x":{"other":[]}}"#,
            r#"{"__metadata__":{"base":{}}}"#,
        ] {
            let mut decoder = serde_json::Deserializer::from_str(header);
            assert!(HeaderMap::Root.deserialize(&mut decoder).is_err(), "{header}");
        }
    }

    #[test]
    fn refuses_foreign_incomplete_overlapping_or_malformed_tensors() {
        let tensors = source_header();
        assert!(validate(&tensors, PAYLOAD - 1).is_err());
        assert!(validate(&tensors, PAYLOAD + 1).is_err());
        let name = "0/linear_attn/in_proj_z/A";
        for (key, field, value) in [
            ("__metadata__", "base", json!("ACE Music v1 Flash dit")),
            ("__metadata__", "alpha", json!("32.0")),
            ("__metadata__", "rank", json!(64)),
            (name, "dtype", json!("BF16")),
            (name, "shape", json!([2048,64])),
            (name, "shape", json!([64,u64::MAX])),
            (name, "data_offsets", json!([0,524288])),
            (name, "data_offsets", json!([0,524287])),
            (name, "data_offsets", json!([u64::MAX,0])),
        ] {
            let mut bad = tensors.clone();
            bad.get_mut(key).unwrap()[field] = value;
            assert!(validate(&bad, PAYLOAD).is_err(), "{key} {field}");
            assert!(native::classify(&bad, PAYLOAD).is_err(), "{key} {field}");
        }
        let mut bad = tensors.clone();
        let descriptor = bad.remove(name).unwrap();
        assert!(validate(&bad, PAYLOAD).is_err());
        bad.insert("0/self_attn/q_proj/A".into(), descriptor);
        assert!(validate(&bad, PAYLOAD).is_err());
        for bytes in [r#"{"x":{},"x":{}}"#, r#"{"x":{"dtype":"F16","dtype":"F32"}}"#] {
            let mut decoder = serde_json::Deserializer::from_str(bytes);
            assert!(HeaderMap::Root.deserialize(&mut decoder).is_err());
        }
    }

    fn project(a: &[f32], b: &[f32], x: &[f32]) -> Vec<f32> {
        let rank = a.len() / x.len();
        b.chunks_exact(rank).map(|row| {
            let mut result = 0.0;
            for (column, input) in x.iter().enumerate() {
                let weight: f32 = row.iter().enumerate()
                    .map(|(k, value)| value * a[k * x.len() + column]).sum();
                result += weight * input;
            }
            result
        }).collect()
    }

    #[test]
    fn serialized_fusion_preserves_both_projections_and_dense_bytes() {
        let dir = fixture_dir(&temp_dir());
        let source = dir.path().join("input");
        let work = fixture_dir(dir.path());
        let a: Vec<f32> = (0..128).map(|i| (i % 7) as f32 - 2.0).collect();
        let z: Vec<f32> = (0..128).map(|i| (i % 5) as f32 - 1.0).collect();
        let b: Vec<f32> = (0..128).map(|i| (i % 3) as f32 - 1.0).collect();
        let gate: Vec<f32> = (0..64).map(|i| (i % 4) as f32).collect();
        let mut bytes = vec![0; 8];
        let mut append = |values: &[f32]| {
            let offset = bytes.len() as u64 - 8;
            bytes.extend(values.iter().flat_map(|v| v.to_le_bytes()));
            offset
        };
        let gate_b = append(&gate);
        let main_a = append(&a);
        let gate_a = append(&z);
        let main_b = append(&b);
        let sites = [
            Site {
                base: "blk.0.attn_qkv_gate".into(),
                main: Pair { a: main_a, b: main_b, input: 2, output: 2 },
                gate: Some(Pair { a: gate_a, b: gate_b, input: 2, output: 1 }),
            },
            Site {
                base: "blk.0.ssm_out".into(),
                main: Pair { a: main_a, b: main_b, input: 2, output: 2 },
                gate: None,
            },
        ];
        fs::write(&source, &bytes).unwrap();
        let payload = 8..bytes.len() as u64;
        let adapter = native::classify(&source_header(), PAYLOAD).unwrap();
        let (target, dit) = adapter.prepare(source.clone(), work.path(), |input, output| {
            create_native(&mut open_source(input)?, payload.clone(), output, &sites)
        }).unwrap();
        assert!(!dit);
        assert_eq!(target.parent(), Some(work.path()));
        assert!(!native::check(&target).unwrap());
        assert_eq!(fs::read(&source).unwrap(), bytes);
        let output = fs::read(&target).unwrap();
        let mut file = open_source(&source).unwrap();
        assert!(create_native(&mut file, payload, &target, &sites).is_err());
        assert_eq!(fs::read(&target).unwrap(), output);
        drop(work);
        assert!(!target.exists());
        let start = 8 + u64::from_le_bytes(output[..8].try_into().unwrap()) as usize;
        assert_eq!(start % 8, 0);
        let tensors: BTreeMap<String, Value> = serde_json::from_slice(&output[8..start]).unwrap();
        let data = |key: &str| {
            let [lo, hi] = <[usize; 2]>::deserialize(&tensors[key]["data_offsets"]).unwrap();
            &output[start + lo..start + hi]
        };
        assert_eq!(data("lora.scale"), 1f32.to_le_bytes());
        for (name, offset) in [("lora_a", main_a), ("lora_b", main_b)] {
            let pos = 8 + offset as usize;
            assert_eq!(data(&format!("blk.0.ssm_out.{name}")), &bytes[pos..pos + 512]);
        }
        let floats = |name| data(name).chunks_exact(4)
            .map(|v| f32::from_le_bytes(v.try_into().unwrap())).collect::<Vec<_>>();
        let fused_a = floats("blk.0.attn_qkv_gate.lora_a");
        let fused_b = floats("blk.0.attn_qkv_gate.lora_b");
        for x in [[1.0, 0.0], [0.0, 1.0], [-2.0, 3.0]] {
            let expected = [project(&a, &b, &x), project(&z, &gate, &x)].concat();
            assert_eq!(project(&fused_a, &fused_b, &x), expected);
        }
    }

    #[test]
    fn rejects_growth_after_layout_validation_and_removes_output() {
        let dir = fixture_dir(&temp_dir());
        let target = dir.path().join("output");
        let mut file = tempfile::tempfile_in(dir.path()).unwrap();
        file.write_all(&[0; 512]).unwrap();
        let payload = 0..file.metadata().unwrap().len();
        file.write_all(&[0; 4]).unwrap();
        let sites = [Site {
            base: "blk.0.ssm_out".into(),
            main: Pair { a: 0, b: 256, input: 1, output: 1 },
            gate: None,
        }];
        let error = create_native(&mut file, payload, &target, &sites).unwrap_err();
        assert_eq!(error.to_string(), "Hoppou file length changed");
        assert!(!target.exists());
    }

    #[cfg(windows)]
    #[test]
    fn pinned_source_directories_prevent_replacement_and_reject_junctions() {
        let dir = fixture_dir(&temp_dir());
        let parent = dir.path().join("parent");
        let moved = dir.path().join("moved");
        fs::create_dir_all(parent.join("child")).unwrap();
        let source = parent.join("child").join("input");
        fs::write(&source, b"original").unwrap();
        let guards = pin_directories(&std::path::absolute(&source).unwrap()).unwrap();
        assert!(fs::rename(&parent, &moved).is_err());
        drop(guards);
        fs::rename(&parent, &moved).unwrap();
        junction::create(&moved, &parent).unwrap();
        assert!(open_source(&source).is_err());
        fs::remove_dir(&parent).unwrap();
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn source_lookup_stays_relative_to_the_open_directory_after_replacement() {
        let dir = fixture_dir(&temp_dir());
        let parent = dir.path().join("parent");
        let other = dir.path().join("other");
        fs::create_dir(&parent).unwrap();
        fs::create_dir(&other).unwrap();
        let source = parent.join("input");
        fs::write(&source, b"original").unwrap();
        fs::write(other.join("input"), b"replacement").unwrap();
        let pinned = File::open(&parent).unwrap();
        fs::rename(&parent, dir.path().join("moved")).unwrap();
        std::os::unix::fs::symlink(&other, &parent).unwrap();
        let leaf = source.components().next_back().unwrap();
        let mut file = open_component(Some(&pinned), leaf, false).unwrap();
        let mut contents = String::new();
        file.read_to_string(&mut contents).unwrap();
        assert_eq!(contents, "original");
        assert!(open_source(&source).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn fixtures_resolve_the_temp_root_but_sources_cannot_follow_it() {
        let dir = fixture_dir(&temp_dir());
        let root = dir.path().join("root");
        let alias = dir.path().join("alias");
        fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let fixture = fixture_dir(&alias);
        let source = fixture.path().join("input");
        fs::write(&source, b"input").unwrap();
        open_source(&source).unwrap();
        let linked = alias.join(fixture.path().file_name().unwrap()).join("input");
        assert!(open_source(&linked).is_err());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn fifo_without_a_writer_is_rejected_without_blocking() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        use std::time::Duration;

        #[cfg(target_os = "linux")]
        use libc::mkfifo;
        #[cfg(target_os = "macos")]
        unsafe extern "C" {
            fn mkfifo(path: *const std::ffi::c_char, mode: u16) -> std::ffi::c_int;
        }

        let dir = fixture_dir(&temp_dir());
        let fifo = dir.path().join("fifo");
        let name = CString::new(fifo.as_os_str().as_bytes()).unwrap();
        // The C string remains live throughout mkfifo.
        assert_eq!(unsafe { mkfifo(name.as_ptr(), 0o600) }, 0);
        let (send, receive) = std::sync::mpsc::channel();
        let lookup = std::thread::spawn(move || send.send(open_source(&fifo)).unwrap());
        let error = receive.recv_timeout(Duration::from_secs(5)).unwrap().unwrap_err();
        lookup.join().unwrap();
        assert_eq!(error.to_string(), "Expected a regular Hoppou file");
    }

    #[test]
    fn rejects_bad_lengths_links_and_incomplete_writes() {
        let dir = fixture_dir(&temp_dir());
        let source = dir.path().join("input");
        let target = dir.path().join("output");
        for size in [1, 1024, native::MAX_HEADER_BYTES + 1, u64::MAX] {
            fs::write(&source, size.to_le_bytes()).unwrap();
            assert!(convert(&source, &target).is_err());
            assert!(!target.exists());
        }
        let sites = [Site {
            base: "blk.0.ssm_out".into(),
            main: Pair { a: 0, b: 256, input: 1, output: 1 },
            gate: None,
        }];
        for mut bytes in [vec![0; 511], vec![0; 512]] {
            if bytes.len() == 512 {
                bytes[..4].copy_from_slice(&f32::NAN.to_le_bytes());
            }
            fs::write(&source, &bytes).unwrap();
            let mut file = open_source(&source).unwrap();
            assert!(create_native(&mut file, 0..bytes.len() as u64, &target, &sites).is_err());
            assert!(!target.exists());
            assert_eq!(fs::read(&source).unwrap(), bytes);
        }
        fs::hard_link(&source, dir.path().join("link")).unwrap();
        assert!(open_source(&source).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&source, &target).unwrap();
            assert!(check_path(&target).is_err());
        }
    }
}
