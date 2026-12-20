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
        if !modern && engine != "audio.cpp" && !flash {
            let bundle = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../desktop/src-tauri/resources/yue2-cpp");
            if bundle.join("cudart64_12.dll").is_file() {
                provided.insert("cudart64_12.dll".to_owned());
            }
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
                provided.contains(&dll.to_ascii_lowercase()),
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
