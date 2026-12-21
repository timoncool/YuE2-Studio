//! Windows release gate. Read the actual ZIPs, never a developer's PATH or a
//! previously unpacked directory. No downloads, extraction or GPU required.
use super::{verify, Catalogue, FileEntry, BUILT_IN, BUILT_IN_SIGNATURE};
use acpp_server::asset::Build;
use anyhow::{ensure, Context, Result};
use dub_core::compat;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};

const PLATFORM: &str = "windows-x86_64-";
const CPU: [&str; 9] = [
    "x64",
    "sse42",
    "sandybridge",
    "haswell",
    "skylakex",
    "cannonlake",
    "icelake",
    "cascadelake",
    "alderlake",
];

const FLASH_PREFIX: &str = "flash-tools-v1-";
const FLASH_EXES: [&str; 4] = [
    "music-train.exe",
    "music-midi.exe",
    "ace-caption.exe",
    "flash-corpus.exe",
];
const CUDART12: &str = "cudart64_12.dll";
const CUDART12_SHA: &str = "760c38928bbe5759f7b31ed6692599eb7ec83cedd5702e84c2b72028a89837e1";

fn flash_members(backend: &str) -> Result<BTreeSet<String>> {
    let mut names: BTreeSet<_> = FLASH_EXES.into_iter().chain([
        "ggml.dll", "ggml-base.dll", "ggml-cuda.dll", "runtime.json",
        "LICENSE-HOT-Step.txt", "LICENSE-ggml.txt", "CUDA-LICENSE.txt",
    ]).map(str::to_owned).collect();
    names.extend(CPU.map(|cpu| format!("ggml-cpu-{cpu}.dll")));
    match backend {
        "cuda12" => { names.insert(CUDART12.to_owned()); }
        "cuda13" => {}
        _ => anyhow::bail!("unsupported Flash backend {backend}"),
    }
    Ok(names)
}

fn check_flash_pin(pin: &FileEntry, backend: &str) -> Result<()> {
    ensure!(pin.bytes > 0 && super::valid_sha256(&pin.sha256), "invalid Flash ZIP pin");
    let destination = format!("flash-training-{}", &pin.sha256[..12]);
    ensure!(
        pin.kind == super::AssetKind::Runtime
            && pin.marker.as_deref() == Some("music-train.exe")
            && pin.unzip_into.as_deref() == Some(destination.as_str())
            && pin.pick.is_empty(),
        "wrong Flash kind, marker, destination or pick"
    );
    let stem = pin.path.strip_suffix(".zip").context("invalid Flash ZIP extension")?;
    let device = stem.split('.').next().unwrap().to_ascii_uppercase();
    ensure!(
        !stem.is_empty() && !stem.starts_with('.')
            && stem.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            && !matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            && !matches!(device.as_bytes(), [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']),
        "invalid Flash ZIP name"
    );
    ensure!(
        flash_members(backend)?.iter().eq(pin.contents.keys())
            && pin.contents.values().all(|sha| super::valid_sha256(sha)),
        "invalid Flash contents"
    );
    if backend == "cuda12" {
        ensure!(pin.contents[CUDART12] == CUDART12_SHA, "wrong {CUDART12} hash");
    }
    Ok(())
}

fn flash_patch_sha256() -> String {
    Sha256::digest(include_bytes!("../../../scripts/hotstep-ggml-xcr0.patch"))
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn check_flash_stamp(stamp: &Value, backend: &str) -> Result<()> {
    let source: Value = serde_json::from_str(include_str!("../../../engines/music-train-source.json"))?;
    let commit = source["commit"].as_str().context("missing training source commit")?;
    let runtimes = stamp["runtimes"].as_array().context("missing Flash runtimes")?;
    ensure!(
        stamp.get("runtime").is_none()
            && runtimes.len() == FLASH_EXES.len()
            && FLASH_EXES.iter().all(|exe| runtimes.iter().any(|item| item.as_str() == Some(*exe))),
        "wrong Flash runtime list"
    );
    ensure!(
        commit.len() == 40 && commit.bytes().all(|b| b.is_ascii_hexdigit())
            && stamp["commit"] == commit
            && stamp["build"] == backend
            && stamp["cuda_architecture"] == "universal"
            && stamp["ggml_cpu_patch_sha256"].as_str()
                .is_some_and(|hash| hash.eq_ignore_ascii_case(&flash_patch_sha256())),
        "wrong Flash runtime stamp"
    );
    Ok(())
}

fn matrix(cat: &Catalogue) -> Result<BTreeMap<String, (String, String)>> {
    let mut jobs = BTreeMap::new();
    for (engine, exe) in [
        ("audio.cpp", "audiocpp_server.exe"),
        ("hotstep", "ace-server.exe"),
        ("acemusic-cpp", "am-server.exe"),
    ] {
        let mut count = 0;
        for set in cat.sets.get(engine).context("missing engine")? {
            let Some(recipe) = &set.recipe else { continue };
            let variants = recipe["runtimes"].as_object().context("no runtimes")?;
            if !variants.keys().any(|key| key.starts_with(PLATFORM)) {
                continue;
            }
            count += 1;
            ensure!(
                recipe["shared_cuda"] == true,
                "{}: missing CUDA dependencies",
                set.id
            );
            for backend in ["cpu", "vulkan", "cuda12", "cuda13", "cuda12-volta"] {
                if backend == "cuda12-volta" && engine != "hotstep" {
                    continue;
                }
                ensure!(
                    variants.contains_key(&format!("{PLATFORM}{backend}")),
                    "{}: missing {backend}",
                    set.id
                );
            }
            for (key, files) in variants {
                let Some(backend) = key.strip_prefix(PLATFORM) else {
                    continue;
                };
                let id = files
                    .get(0)
                    .and_then(Value::as_str)
                    .context("missing server")?;
                ensure!(
                    files.as_array().is_some_and(|v| v.len() == 1),
                    "{id}: check additional archives"
                );
                let pin = cat.files.get(id).with_context(|| format!("missing {id}"))?;
                ensure!(
                    pin.marker.as_deref() == Some(exe)
                        && pin.unzip_into.as_deref() == Some(id)
                        && id.ends_with(key),
                    "{id}: wrong marker, destination or backend"
                );
                let job = (engine.to_string(), backend.to_string());
                ensure!(
                    jobs.insert(id.to_string(), job.clone())
                        .is_none_or(|old| old == job),
                    "{id}: conflicting backend"
                );
            }
        }
        ensure!(count > 0, "no Windows profiles for {engine}");
    }
    for skipped in &cat.skipped {
        ensure!(!skipped.starts_with("file flash-tools-v1-windows-"), "{skipped}");
    }
    if cat.files.keys().any(|id| id.starts_with(FLASH_PREFIX)) {
        for backend in ["cuda12", "cuda13"] {
            let id = format!("{FLASH_PREFIX}{PLATFORM}{backend}");
            let pin = cat.files.get(&id).with_context(|| format!("missing {id}"))?;
            check_flash_pin(pin, backend).with_context(|| id.clone())?;
            jobs.insert(id, ("flash-tools".to_owned(), backend.to_owned()));
        }
    }
    Ok(jobs)
}

fn open_release_zip<R: Read + Seek>(reader: R) -> Result<zip::ZipArchive<R>> {
    let zip = zip::ZipArchive::new(reader)?;
    // The index keeps only one entry per raw filename, even for duplicate members.
    ensure!(!zip.has_duplicate_names(), "duplicate ZIP member name");
    Ok(zip)
}

fn pe_u32(bytes: &[u8], offset: usize) -> Result<u32> {
    let field = bytes.get(offset..offset + 4).context("truncated PE field")?;
    Ok(u32::from_le_bytes(field.try_into()?))
}

fn pe_tables(header: &[u8]) -> Result<(&[u8], &[u8])> {
    ensure!(
        header.starts_with(b"PE\0\0\x64\x86") && header.get(24..26) == Some(&[0x0b, 0x02]),
        "expected AMD64 PE32+"
    );
    let count = u16::from_le_bytes([header[6], header[7]]) as usize;
    let start = 24 + u16::from_le_bytes([header[20], header[21]]) as usize;
    let sections = header.get(start..start + count * 40).context("truncated section table")?;
    Ok((&header[24..start], sections))
}

#[derive(Debug, Eq, PartialEq, Ord, PartialOrd)]
enum VcSymbol {
    Name(String),
    Ordinal(u32),
}

fn check_vc_imports(consumer: &[u8], library: &str, exports: &BTreeSet<VcSymbol>) -> Result<()> {
    let offset = pe_u32(consumer, 60)? as usize;
    let (optional, sections) = pe_tables(consumer.get(offset..).context("missing PE header")?)?;
    let at = |rva: u32| -> Result<&[u8]> {
        for section in sections.chunks_exact(40) {
            let Some(delta) = rva.checked_sub(pe_u32(section, 12)?) else { continue };
            let size = pe_u32(section, 16)?;
            let virtual_size = pe_u32(section, 8)?;
            let backed = if virtual_size == 0 { size } else { size.min(virtual_size) };
            if delta < backed {
                let start = pe_u32(section, 20)? as usize;
                return consumer.get(start + delta as usize..start + backed as usize)
                    .context("truncated import section");
            }
        }
        anyhow::bail!("{library}: unmapped import RVA {rva:#x}")
    };
    let mut matched = false;
    // IMAGE_IMPORT_DESCRIPTOR and ImgDelayDescr use different name and thunk fields.
    for (directory, stride, name_offset, thunk_offset) in [(1, 20, 12, 0), (13, 32, 4, 16)] {
        if directory >= pe_u32(optional, 108)? as usize {
            continue;
        }
        let rva = pe_u32(optional, 112 + directory * 8)?;
        if rva == 0 {
            continue;
        }
        let mut descriptors = at(rva)?;
        loop {
            let descriptor = descriptors.get(..stride).context("truncated import descriptor")?;
            if descriptor.iter().all(|&byte| byte == 0) {
                break;
            }
            descriptors = &descriptors[stride..];
            let name = std::ffi::CStr::from_bytes_until_nul(at(pe_u32(descriptor, name_offset)?)?)?;
            if !name.to_bytes().eq_ignore_ascii_case(library.as_bytes()) {
                continue;
            }
            let mut lookup = pe_u32(descriptor, thunk_offset)?;
            if directory == 13 {
                ensure!(pe_u32(descriptor, 0)? == 1, "{library}: expected RVA delay imports");
            } else if lookup == 0 {
                // Without OriginalFirstThunk, FirstThunk contains the lookup table on disk.
                lookup = pe_u32(descriptor, 16)?;
            }
            let mut thunks = at(lookup)?.chunks_exact(8);
            let mut empty = true;
            loop {
                let bytes = thunks.next().context("truncated import thunk")?;
                let thunk = u64::from_le_bytes(bytes.try_into()?);
                if thunk == 0 {
                    ensure!(!empty, "{library}: empty imports");
                    break;
                }
                const ORDINAL_FLAG: u64 = 1 << 63;
                let symbol = if thunk & ORDINAL_FLAG != 0 {
                    let ordinal = u16::try_from(thunk & !ORDINAL_FLAG).context("invalid VC ordinal")?;
                    VcSymbol::Ordinal(u32::from(ordinal))
                } else {
                    let entry = at(u32::try_from(thunk)?)?.get(2..).context("missing import hint")?;
                    VcSymbol::Name(std::ffi::CStr::from_bytes_until_nul(entry)?.to_str()?.to_owned())
                };
                ensure!(exports.contains(&symbol), "{library}: missing required export {symbol:?}");
                empty = false;
            }
            matched = true;
        }
    }
    ensure!(matched, "{library}: missing import lookup table");
    Ok(())
}

fn check_vc_exports(
    library: &str,
    exports: &[u8],
    export_rva: u32,
    executable: &[std::ops::Range<u32>],
    data_sections: &[std::ops::Range<u32>],
) -> Result<BTreeSet<VcSymbol>> {
    // Require a representative named function of each runtime, not just its filename.
    let symbol = match library {
        "msvcp140.dll" => "_Mtx_lock",
        "msvcp140_1.dll" => "_Aligned_get_default_resource",
        "vcruntime140.dll" => "__CxxFrameHandler3",
        "vcruntime140_1.dll" => "__CxxFrameHandler4",
        "vcomp140.dll" => "omp_get_num_threads",
        _ => anyhow::bail!("missing VC export identity for {library}"),
    };
    let at = |rva: u32| -> Result<&[u8]> {
        rva.checked_sub(export_rva)
            .and_then(|offset| exports.get(offset as usize..))
            .context("invalid VC export RVA")
    };
    let string = |rva| -> Result<&[u8]> {
        Ok(std::ffi::CStr::from_bytes_until_nul(at(rva)?)?.to_bytes())
    };
    ensure!(
        string(pe_u32(exports, 12)?)?.eq_ignore_ascii_case(library.as_bytes()),
        "{library}: wrong exported DLL name"
    );
    let function_count = pe_u32(exports, 20)? as usize;
    let name_count = pe_u32(exports, 24)? as usize;
    let functions = at(pe_u32(exports, 28)?)?;
    let names = at(pe_u32(exports, 32)?)?;
    let ordinals = at(pe_u32(exports, 36)?)?;
    ensure!(
        function_count <= functions.len() / 4 && name_count <= names.len() / 4
            && name_count <= ordinals.len() / 2,
        "{library}: truncated export tables"
    );
    let base = pe_u32(exports, 16)?;
    let mut available = BTreeSet::new();
    let directory = export_rva..export_rva + exports.len() as u32;
    for index in 0..function_count {
        let target = pe_u32(functions, index * 4)?;
        // A forwarder string or a hole in the address table is not a local definition.
        if !directory.contains(&target)
            && executable.iter().chain(data_sections).any(|range| range.contains(&target))
        {
            let ordinal = base.checked_add(index as u32).context("VC export ordinal overflow")?;
            available.insert(VcSymbol::Ordinal(ordinal));
        }
    }
    for index in 0..name_count {
        let name = std::str::from_utf8(string(pe_u32(names, index * 4)?)?)?;
        let ordinal = u16::from_le_bytes(ordinals[index * 2..index * 2 + 2].try_into()?) as usize;
        ensure!(ordinal < function_count, "{library}: invalid {name} ordinal");
        let number = base.checked_add(ordinal as u32).context("VC export ordinal overflow")?;
        let defined = available.contains(&VcSymbol::Ordinal(number));
        if name == symbol {
            let target = pe_u32(functions, ordinal * 4)?;
            ensure!(
                defined && executable.iter().any(|range| range.contains(&target)),
                "{library}: invalid {symbol} address"
            );
        }
        if defined && !name.is_empty() {
            available.insert(VcSymbol::Name(name.to_owned()));
        }
    }
    ensure!(available.contains(&VcSymbol::Name(symbol.into())), "{library}: missing export {symbol}");
    Ok(available)
}

fn check_flash_vc(
    bundle: &Path,
    dll: &str,
    consumer: &[u8],
    checked: &mut BTreeMap<&'static str, BTreeSet<VcSymbol>>,
) -> Result<bool> {
    let Some(library) = crate::engine_runtime::VC_RUNTIME_LIBRARIES
        .into_iter()
        .find(|name| name.eq_ignore_ascii_case(dll))
    else {
        return Ok(false);
    };
    if let Some(exports) = checked.get(library) {
        check_vc_imports(consumer, library, exports)?;
        return Ok(true);
    }
    let path = bundle.join(library);
    ensure!(
        path.symlink_metadata().with_context(|| format!("missing {}", path.display()))?.is_file(),
        "{}: not a regular file",
        path.display()
    );
    let data = std::fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
    let offset = pe_u32(&data, 60).with_context(|| format!("{dll}: truncated DOS header"))? as usize;
    let header = data.get(offset..).with_context(|| format!("{dll}: truncated PE header"))?;
    let (optional, table) = pe_tables(header).with_context(|| format!("{dll}: invalid PE"))?;
    // PE32+ with IMAGE_FILE_EXECUTABLE_IMAGE and IMAGE_FILE_DLL, not a renamed EXE.
    let flags = u16::from_le_bytes([header[22], header[23]]);
    ensure!(
        data.starts_with(b"MZ") && offset >= 64 && flags & 0x2002 == 0x2002,
        "{dll}: not an AMD64 PE DLL"
    );
    let imports = compat::pe_imports(&path, &data).map_err(anyhow::Error::msg)?;
    let table_end = 24 + optional.len() + table.len();
    let alignment = pe_u32(optional, 32)?;
    let file_alignment = pe_u32(optional, 36)?;
    let image_size = pe_u32(optional, 56)?;
    let headers_size = pe_u32(optional, 60)?;
    ensure!(
        file_alignment.is_power_of_two() && (512..=65536).contains(&file_alignment)
            && alignment.is_power_of_two() && alignment >= file_alignment
            && (alignment >= 4096 || alignment == file_alignment)
            && headers_size % file_alignment == 0,
        "{dll}: invalid PE file alignment"
    );
    ensure!(
        image_size % alignment == 0
            && (offset + table_end..=data.len()).contains(&(headers_size as usize))
            && headers_size < image_size,
        "{dll}: invalid PE image size"
    );
    let export_rva = pe_u32(optional, 112)?;
    let export_size = pe_u32(optional, 116)?;
    ensure!(
        pe_u32(optional, 108)? > 0 && export_rva != 0 && export_size >= 40
            && export_size <= image_size.saturating_sub(export_rva),
        "{dll}: invalid export directory"
    );
    let mut previous_end = headers_size;
    let mut exports = None;
    let mut executable = Vec::new();
    let mut data_sections = Vec::new();
    for section in table.chunks_exact(40) {
        let virtual_size = pe_u32(section, 8)?;
        let rva = pe_u32(section, 12)?;
        let raw_size = pe_u32(section, 16)?;
        let start = pe_u32(section, 20)? as usize;
        let extent = virtual_size.max(raw_size);
        ensure!(
            rva >= previous_end && rva % alignment == 0 && extent != 0
                && extent <= image_size.saturating_sub(rva),
            "{dll}: invalid virtual section bounds"
        );
        previous_end = rva + extent;
        let characteristics = pe_u32(section, 36)?;
        let is_code = characteristics & 0x2000_0000 != 0;
        let mapped_size = if virtual_size == 0 { raw_size } else { virtual_size };
        if !is_code && characteristics & 0x4000_0000 != 0 {
            data_sections.push(rva..rva + mapped_size);
        }
        if raw_size == 0 {
            continue;
        }
        ensure!(
            start % file_alignment as usize == 0 && raw_size % file_alignment == 0
                && (alignment >= 4096 || start == rva as usize),
            "{dll}: invalid raw section alignment"
        );
        ensure!(
            start >= headers_size as usize && raw_size as usize <= data.len().saturating_sub(start),
            "{dll}: invalid section data"
        );
        // Raw file alignment padding is not part of the mapped section.
        let backed = raw_size.min(mapped_size);
        if is_code {
            executable.push(rva..rva + backed);
        }
        if export_rva >= rva && export_rva + export_size <= rva + backed {
            let begin = start + (export_rva - rva) as usize;
            exports = Some(&data[begin..begin + export_size as usize]);
        }
    }
    let entry_point = pe_u32(optional, 16)?;
    ensure!(
        entry_point == 0 || executable.iter().any(|range| range.contains(&entry_point)),
        "{dll}: invalid PE entry point"
    );
    let exports = exports.with_context(|| format!("{dll}: unmapped export directory"))?;
    let available = check_vc_exports(library, exports, export_rva, &executable, &data_sections)?;
    check_vc_imports(consumer, library, &available)?;
    // Mark before following imports so mutually dependent VC DLLs terminate.
    checked.insert(library, available);
    for dependency in imports {
        ensure!(
            compat::windows_has(&dependency) || check_flash_vc(bundle, &dependency, &data, checked)?,
            "{dll}: unresolved {dependency}"
        );
    }
    Ok(true)
}

fn check_zip(
    cat: &Catalogue,
    id: &str,
    engine: &str,
    backend: &str,
    roots: &[PathBuf],
) -> Result<Value> {
    let pin: &FileEntry = &cat.files[id];
    ensure!(
        Path::new(&pin.path).file_name().and_then(|s| s.to_str()) == Some(&pin.path),
        "invalid ZIP name"
    );
    let path = roots
        .iter()
        .map(|p| p.join(&pin.path))
        .find(|p| p.is_file())
        .with_context(|| format!("missing {}", pin.path))?;
    let mut file = std::fs::File::open(&path)?;
    ensure!(
        file.metadata()?.len() == pin.bytes,
        "size mismatch: {}",
        path.display()
    );
    let mut sha = Sha256::new();
    let mut buf = vec![0; 1024 * 1024];
    loop {
        let read = file.read(&mut buf)?;
        if read == 0 { break; }
        sha.update(&buf[..read]);
    }
    ensure!(
        sha.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>() == pin.sha256,
        "ZIP SHA-256 mismatch"
    );
    file.rewind()?;
    let mut zip = open_release_zip(file)?;
    let flash = engine == "flash-tools";
    let names: BTreeSet<_> = if flash {
        pin.contents.keys().cloned().collect()
    } else {
        let picked: BTreeSet<_> = pin.pick.iter().cloned().collect();
        ensure!(
            picked.len() == pin.pick.len() && picked.iter().eq(pin.contents.keys()),
            "pick and contents differ"
        );
        picked
    };
    ensure!(names.len() == zip.len(), "contents and ZIP differ");
    for cpu in CPU {
        ensure!(
            names.contains(&format!("ggml-cpu-{cpu}.dll")),
            "missing CPU variant {cpu}"
        );
    }
    for name in ["ggml.dll", "ggml-base.dll", pin.marker.as_ref().unwrap()] {
        ensure!(names.contains(name), "missing {name}");
    }
    let cuda = backend.starts_with("cuda");
    ensure!(
        names.contains("ggml-cuda.dll") == cuda
            && names.contains("ggml-vulkan.dll") == (backend == "vulkan"),
        "wrong backend DLLs"
    );
    let bundle = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../desktop/src-tauri/resources/yue2-cpp");
    let mut checked_vc = BTreeMap::new();
    let mut provided = BTreeSet::new();
    if cuda {
        let modern = backend == "cuda13";
        if engine == "audio.cpp" {
            for asset in
                crate::acpp::cuda_dependencies(if modern { Build::Cuda13 } else { Build::Cuda12 })
            {
                provided.extend(asset.pick.iter().map(|n| n.to_ascii_lowercase()));
            }
        }
        if modern || engine != "audio.cpp" {
            let key = if modern {
                "engine-cuda-cublas"
            } else {
                "engine-cuda12-cublas"
            };
            let shared = cat.files.get(key).context("missing shared cuBLAS pin")?;
            provided.extend(
                shared
                    .pick
                    .iter()
                    .filter(|name| shared.contents.contains_key(*name))
                    .map(|n| n.to_ascii_lowercase()),
            );
        }
        if !modern && engine != "audio.cpp" && !flash && bundle.join(CUDART12).is_file() {
            provided.insert(CUDART12.to_owned());
        }
    }
    let mut seen = BTreeSet::new();
    let mut external = BTreeSet::new();
    let mut dispatch = vec![];
    let mut pe = 0;
    let mut stamp = Value::Null;
    for i in 0..zip.len() {
        let mut member = zip.by_index(i)?;
        let name = member.name()?.into_owned();
        ensure!(
            names.contains(&name) && seen.insert(name.to_ascii_lowercase()),
            "extra or repeated member {name}"
        );
        let mut data = Vec::new();
        member.read_to_end(&mut data)?;
        ensure!(
            Sha256::digest(&data).iter().map(|b| format!("{b:02x}")).collect::<String>() == pin.contents[&name],
            "{name}: SHA-256 mismatch"
        );
        if name == "runtime.json" {
            stamp = serde_json::from_slice(&data)?;
        }
        if !name.ends_with(".exe") && !name.ends_with(".dll") {
            continue;
        }
        let bin = Path::new(&name);
        let offset =
            u32::from_le_bytes(data.get(60..64).context("invalid PE")?.try_into()?) as usize;
        ensure!(
            data.get(offset..offset + 6) == Some(b"PE\0\0\x64\x86"),
            "{name}: not AMD64 PE"
        );
        pe += 1;
        let problems = compat::avx512(bin, &data, None).map_err(anyhow::Error::msg)?;
        // A stripped PE can contain a CPUID-dispatched optimization. Keep
        // checking the other imports and files, and require separate proof.
        if !problems.is_empty() {
            dispatch.push(json!({"file":name, "sha256":pin.contents[&name], "finding":format!("{problems:?}")}));
        }
        for dll in compat::pe_imports(bin, &data).map_err(anyhow::Error::msg)? {
            if compat::windows_has(&dll) || names.iter().any(|n| n.eq_ignore_ascii_case(&dll)) {
                continue;
            }
            ensure!(
                (flash && check_flash_vc(&bundle, &dll, &data, &mut checked_vc)
                    .with_context(|| format!("{name}: checking {dll}"))?)
                    || provided.contains(&dll.to_ascii_lowercase()),
                "{name}: unresolved {dll}"
            );
            external.insert(dll);
        }
    }
    if flash {
        check_flash_stamp(&stamp, backend)?;
    } else if engine != "audio.cpp" {
        let hash = stamp["commit"].as_str().context("missing runtime commit")?;
        ensure!(
            hash.len() == 40
                && hash.bytes().all(|ch| ch.is_ascii_hexdigit())
                && id.contains(&hash[..8])
                && stamp["build"] == backend
                && stamp["runtime"] == pin.marker.as_deref().unwrap(),
            "wrong runtime stamp"
        );
    }
    Ok(
        json!({"id":id,"engine":engine,"backend":backend,"sha256":pin.sha256,"bytes":pin.bytes,"members":seen.len(),"pe":pe,"external":external,"stamp":stamp,"dispatch":dispatch}),
    )
}

// Stripped PE files have no symbol table. Retain each finding in the report
// and attach the manual disassembly evidence only for the exact verified bytes.
fn dispatch_evidence<'a>(records: &'a [Value], finding: &Value) -> Option<&'a str> {
    records.iter().find(|entry| {
        ["file", "sha256", "finding"].iter().all(|&key| {
            entry[key].is_string() && entry[key] == finding[key]
        })
    })?["evidence"].as_str().filter(|s| !s.trim().is_empty())
}

const DISPATCH_RECORDS: &str = include_str!("../../../docs/release-evidence/ums-600/windows-dispatch.json");

#[test]
fn dispatch_proof_is_bound_to_member_bytes_and_scanner_result() {
    let records: Vec<Value> = serde_json::from_str(DISPATCH_RECORDS).unwrap();
    assert!(!records.is_empty());
    for item in &records {
        assert!(dispatch_evidence(&records, item).is_some());
        for key in ["file", "sha256", "finding"] {
            let mut changed = item.clone();
            changed[key] = json!("changed");
            assert!(dispatch_evidence(&records, &changed).is_none());
        }
    }
}

#[test]
fn duplicate_dll_is_rejected_even_when_the_index_has_the_expected_size() -> Result<()> {
    use std::io::{Cursor, Write};

    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for name in ["ggml.dll", "copy.dll"] {
        writer.start_file(name, zip::write::SimpleFileOptions::default())?;
        writer.write_all(b"same bytes")?;
    }
    let mut bytes = writer.finish()?.into_inner();
    assert_eq!(open_release_zip(Cursor::new(&bytes))?.len(), 2);
    // ZipWriter forbids duplicates, so rename both the local and central entries.
    while let Some(offset) = bytes.windows(8).position(|name| name == b"copy.dll") {
        bytes[offset..offset + 8].copy_from_slice(b"ggml.dll");
    }
    let index = zip::ZipArchive::new(Cursor::new(&bytes))?;
    assert_eq!(index.len(), 1);
    assert!(index.has_duplicate_names());
    assert!(open_release_zip(Cursor::new(&bytes)).is_err());
    Ok(())
}

#[test]
fn flash_vc_requires_a_bundled_amd64_dll() -> Result<()> {
    let directory = tempfile::tempdir()?;
    let bundle = directory.path();
    let path = bundle.join("msvcp140.dll");
    let dll = "MSVCP140.dll";

    // Minimal PE32+ with one file-backed executable section, no SDK needed.
    let mut image = vec![0u8; 1024];
    image[..2].copy_from_slice(b"MZ");
    image[60..64].copy_from_slice(&128u32.to_le_bytes());
    let pe = &mut image[128..];
    pe[..6].copy_from_slice(b"PE\0\0\x64\x86");
    pe[6..8].copy_from_slice(&1u16.to_le_bytes());
    pe[20..22].copy_from_slice(&240u16.to_le_bytes());
    pe[22..24].copy_from_slice(&0x2022u16.to_le_bytes());
    let optional = &mut pe[24..264];
    optional[..2].copy_from_slice(&0x20bu16.to_le_bytes());
    optional[32..36].copy_from_slice(&4096u32.to_le_bytes());
    optional[36..40].copy_from_slice(&512u32.to_le_bytes());
    optional[56..60].copy_from_slice(&8192u32.to_le_bytes());
    optional[60..64].copy_from_slice(&512u32.to_le_bytes());
    optional[108..112].copy_from_slice(&16u32.to_le_bytes());
    let export_rva = 0x1040u32;
    optional[112..116].copy_from_slice(&export_rva.to_le_bytes());
    optional[116..120].copy_from_slice(&96u32.to_le_bytes());
    let section = &mut pe[264..304];
    section[..5].copy_from_slice(b".text");
    section[8..12].copy_from_slice(&512u32.to_le_bytes());
    section[12..16].copy_from_slice(&4096u32.to_le_bytes());
    section[16..20].copy_from_slice(&512u32.to_le_bytes());
    section[20..24].copy_from_slice(&512u32.to_le_bytes());
    section[36..40].copy_from_slice(&0x60000020u32.to_le_bytes());
    image[512..515].copy_from_slice(&[0x31, 0xc0, 0xc3]);
    let export_offset = 512 + 64;
    let exports = &mut image[export_offset..export_offset + 96];
    exports[12..16].copy_from_slice(&(export_rva + 52).to_le_bytes());
    exports[16..20].copy_from_slice(&1u32.to_le_bytes());
    exports[20..24].copy_from_slice(&1u32.to_le_bytes());
    exports[24..28].copy_from_slice(&1u32.to_le_bytes());
    exports[28..32].copy_from_slice(&(export_rva + 40).to_le_bytes());
    exports[32..36].copy_from_slice(&(export_rva + 44).to_le_bytes());
    exports[36..40].copy_from_slice(&(export_rva + 48).to_le_bytes());
    exports[40..44].copy_from_slice(&4096u32.to_le_bytes());
    exports[44..48].copy_from_slice(&(export_rva + 72).to_le_bytes());
    exports[52..65].copy_from_slice(b"MSVCP140.dll\0");
    exports[72..82].copy_from_slice(b"_Mtx_lock\0");

    let optional_start = 128 + 24;
    let section_start = optional_start + 240;
    let mut consumer = image.clone();
    let directories = &mut consumer[optional_start + 112..section_start];
    directories[..8].fill(0);
    directories[8..12].copy_from_slice(&0x1000u32.to_le_bytes());
    directories[12..16].copy_from_slice(&40u32.to_le_bytes());
    let imports = &mut consumer[512..];
    imports.fill(0);
    imports[..4].copy_from_slice(&0x1060u32.to_le_bytes());
    imports[12..16].copy_from_slice(&0x1040u32.to_le_bytes());
    imports[16..20].copy_from_slice(&0x1060u32.to_le_bytes());
    imports[64..77].copy_from_slice(b"MSVCP140.dll\0");
    imports[96..104].copy_from_slice(&0x1080u64.to_le_bytes());
    imports[104..112].copy_from_slice(&0x8000_0000_0000_0001u64.to_le_bytes());
    imports[130..140].copy_from_slice(b"_Mtx_lock\0");
    imports[162..174].copy_from_slice(b"_Mtx_unlock\0");

    let check = |name: &str| check_flash_vc(bundle, name, &consumer, &mut BTreeMap::new());
    assert!(check(dll).is_err());
    std::fs::write(&path, b"")?;
    assert!(check(dll).is_err());
    std::fs::write(&path, &image)?;
    let mut cache = BTreeMap::new();
    assert!(check_flash_vc(bundle, dll, &consumer, &mut cache)?);
    // Another consumer of the same DLL may need additional names or ordinals.
    for (thunk, missing) in [(0x10a0u64, "_Mtx_unlock"), (0x8000_0000_0000_0002, "Ordinal(2)")] {
        let mut other = consumer.clone();
        other[512 + 112..512 + 120].copy_from_slice(&thunk.to_le_bytes());
        let error = check_flash_vc(bundle, dll, &other, &mut cache).unwrap_err();
        assert!(error.to_string().contains(missing), "{error:#}");
    }
    let mut delayed = consumer.clone();
    let delay_entry = optional_start + 112 + 13 * 8;
    delayed[delay_entry..delay_entry + 4].copy_from_slice(&0x1100u32.to_le_bytes());
    delayed[delay_entry + 4..delay_entry + 8].copy_from_slice(&64u32.to_le_bytes());
    let delay = &mut delayed[512 + 256..];
    delay[..4].copy_from_slice(&1u32.to_le_bytes());
    delay[4..8].copy_from_slice(&0x1040u32.to_le_bytes());
    delay[16..20].copy_from_slice(&0x1140u32.to_le_bytes());
    delay[64..72].copy_from_slice(&0x10a0u64.to_le_bytes());
    let error = check_flash_vc(bundle, dll, &delayed, &mut BTreeMap::new()).unwrap_err();
    assert!(error.to_string().contains("_Mtx_unlock"), "{error:#}");
    for other in ["unknown.dll", CUDART12] {
        std::fs::write(bundle.join(other), &image)?;
        assert!(!check(other)?);
    }
    let mut with_entry = image.clone();
    with_entry[optional_start + 16..optional_start + 20].copy_from_slice(&4096u32.to_le_bytes());
    std::fs::write(&path, with_entry)?;
    assert!(check(dll)?);
    for (field, value, reason) in [
        (optional_start + 16, 0x2000, "invalid PE entry point"),
        (optional_start + 56, 0u32, "invalid PE image size"),
        (optional_start + 36, 768, "invalid PE file alignment"),
        (optional_start + 36, 0, "invalid PE file alignment"),
        (optional_start + 36, 8192, "invalid PE file alignment"),
        (optional_start + 32, 2048, "invalid PE file alignment"),
        (optional_start + 60, 513, "invalid PE file alignment"),
        (section_start + 16, 511, "invalid raw section alignment"),
        (section_start + 20, 513, "invalid raw section alignment"),
        (section_start + 8, 4097, "invalid virtual section bounds"),
        (section_start + 12, 8192, "invalid virtual section bounds"),
        (optional_start + 112, 0, "invalid export directory"),
        (optional_start + 112, 0x11ff, "unmapped export directory"),
        (export_offset + 52, 0, "wrong exported DLL name"),
        (export_offset + 24, 0, "missing export"),
        (export_offset + 72, 0, "missing export"),
        (export_offset + 48, 1, "invalid _Mtx_lock ordinal"),
        (export_offset + 40, 0, "invalid _Mtx_lock address"),
        (export_offset + 40, export_rva, "invalid _Mtx_lock address"),
    ] {
        let mut invalid = image.clone();
        invalid[field..field + 4].copy_from_slice(&value.to_le_bytes());
        std::fs::write(&path, invalid)?;
        let error = check(dll).unwrap_err();
        assert!(error.to_string().contains(reason), "{reason}: {error:#}");
    }
    std::fs::write(&path, &image[..512])?;
    assert!(check(dll).is_err());
    image[128 + 4..128 + 6].copy_from_slice(&0xaa64u16.to_le_bytes());
    std::fs::write(&path, &image)?;
    assert!(check(dll).is_err());
    Ok(())
}

#[test]
fn flash_windows_matrix_requires_the_pair_only_for_v1() -> Result<()> {
    let mut cat = verify(BUILT_IN, BUILT_IN_SIGNATURE)?;
    cat.files.retain(|id, _| !id.starts_with(FLASH_PREFIX));
    let servers = matrix(&cat)?;
    let mut pin = cat.files[servers.keys().next().unwrap()].clone();
    pin.marker = Some("music-train.exe".into());
    pin.unzip_into = Some(format!("flash-training-{}", &pin.sha256[..12]));
    pin.pick.clear();
    pin.path = "tools-cuda13.zip".into();
    pin.contents = flash_members("cuda13")?.into_iter().map(|name| (name, "a".repeat(64))).collect();
    assert_eq!(pin.contents.len(), 20);
    cat.files.insert("flash-tools-v10-windows-x86_64-cuda13".into(), pin.clone());
    assert_eq!(matrix(&cat)?, servers);

    let id13 = "flash-tools-v1-windows-x86_64-cuda13";
    let id12 = "flash-tools-v1-windows-x86_64-cuda12";
    cat.files.insert("flash-tools-v1-linux-x86_64-cuda12".into(), pin.clone());
    cat.files.insert(id13.into(), pin.clone());
    assert!(matrix(&cat).unwrap_err().to_string().contains(id12));
    let mut older = pin.clone();
    older.path = "tools-cuda12.zip".into();
    older.sha256 = "b".repeat(64);
    older.unzip_into = Some("flash-training-bbbbbbbbbbbb".into());
    assert!(check_flash_pin(&older, "cuda12").is_err());
    older.contents.insert(CUDART12.into(), "c".repeat(64));
    assert!(check_flash_pin(&older, "cuda12").is_err());
    older.contents.insert(CUDART12.into(), CUDART12_SHA.into());
    assert_eq!(older.contents.len(), 21);
    assert!(check_flash_pin(&older, "cuda13").is_err());
    cat.files.insert(id12.into(), older);
    let mut jobs = matrix(&cat)?;
    for (id, backend) in [(id12, "cuda12"), (id13, "cuda13")] {
        assert_eq!(jobs.remove(id), Some(("flash-tools".into(), backend.into())));
    }
    assert_eq!(jobs, servers);
    cat.files.remove(id13);
    assert!(matrix(&cat).unwrap_err().to_string().contains(id13));

    for corrupt in [
        (|p: &mut FileEntry| p.marker = Some("flash-corpus.exe".into())) as fn(&mut FileEntry),
        |p| p.unzip_into = Some("flash-training-wrong".into()),
        |p| p.kind = super::AssetKind::Model,
        |p| p.path = "../tools.zip".into(),
        |p| p.pick.push("music-train.exe".into()),
        |p| { p.contents.remove("flash-corpus.exe"); },
        |p| { p.contents.insert("ggml.dll".into(), "invalid".into()); },
        |p| { p.contents.insert("extra.dll".into(), "a".repeat(64)); },
    ] {
        let mut invalid = pin.clone();
        corrupt(&mut invalid);
        cat.files.insert(id13.into(), invalid);
        assert!(matrix(&cat).is_err());
    }
    Ok(())
}

#[test]
fn flash_stamp_binds_all_tools_to_the_release() -> Result<()> {
    let source: Value = serde_json::from_str(include_str!("../../../engines/music-train-source.json"))?;
    let mut stamp = json!({
        "runtimes": ["flash-corpus.exe", "music-midi.exe", "ace-caption.exe", "music-train.exe"],
        "commit": source["commit"],
        "build": "cuda12",
        "cuda_architecture": "universal",
        "ggml_cpu_patch_sha256": flash_patch_sha256(),
    });
    check_flash_stamp(&stamp, "cuda12")?;
    assert!(check_flash_stamp(&stamp, "cuda13").is_err());
    stamp["build"] = json!("cuda13");
    check_flash_stamp(&stamp, "cuda13")?;
    for (key, value) in [
        ("runtime", json!("music-train.exe")),
        ("commit", json!("0".repeat(40))),
        ("cuda_architecture", json!("volta")),
        ("ggml_cpu_patch_sha256", json!("0".repeat(64))),
        ("runtimes", json!(["music-train.exe", "music-midi.exe", "ace-caption.exe"])),
        ("runtimes", json!(["music-train.exe", "music-midi.exe", "ace-caption.exe", "music-midi.exe"])),
    ] {
        let mut invalid = stamp.clone();
        invalid[key] = value;
        assert!(check_flash_stamp(&invalid, "cuda13").is_err(), "{key}");
    }
    Ok(())
}

#[test]
fn signed_windows_matrix() -> Result<()> {
    matrix(&verify(BUILT_IN, BUILT_IN_SIGNATURE)?)?;
    Ok(())
}

#[test]
#[ignore = "scripts/check-recipe-release.ps1 supplies the release archive locations"]
fn windows_release_archives() -> Result<()> {
    let cat = verify(BUILT_IN, BUILT_IN_SIGNATURE)?;
    let roots: Vec<_> = std::env::split_paths(
        &std::env::var_os("UMS_RELEASE_ARCHIVES").context("missing archive folders")?,
    )
    .collect();
    let mut rows = vec![];
    let mut failures = vec![];
    let mut review = vec![];
    let records: Vec<Value> = serde_json::from_str(DISPATCH_RECORDS)?;
    for (id, (engine, backend)) in matrix(&cat)? {
        match check_zip(&cat, &id, &engine, &backend, &roots) {
            Ok(mut row) => {
                let findings = row["dispatch"].as_array_mut().context("missing dispatch report")?;
                for finding in findings.iter_mut() {
                    if let Some(proof) = dispatch_evidence(&records, finding) {
                        finding["evidence"] = json!(proof);
                    }
                }
                if findings.iter().any(|f| f["evidence"].is_null()) {
                    println!("CHECK DISPATCH {id}");
                    review.push(row);
                    continue;
                }
                println!("PASS {id}");
                rows.push(row);
            }
            Err(err) => {
                let issue = format!("{id}: {err:#}");
                eprintln!("FAIL {issue}");
                failures.push(issue);
            }
        }
    }
    let report = json!({"sequence":cat.sequence,"passed":rows,"failed":failures,"review":review,"scope":"Windows static ZIP + PE only; no device or inference tests"});
    std::fs::write(
        std::env::var_os("UMS_RELEASE_REPORT").context("missing report path")?,
        serde_json::to_vec_pretty(&report)?,
    )?;
    ensure!(
        failures.is_empty(),
        "{} failed archive checks",
        failures.len()
    );
    ensure!(review.is_empty(), "{} packages require AVX-512 dispatch evidence", review.len());
    Ok(())
}
