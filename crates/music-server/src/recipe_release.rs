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
    Ok(jobs)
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
    let mut zip = zip::ZipArchive::new(file)?;
    let names: BTreeSet<_> = pin.pick.iter().cloned().collect();
    ensure!(
        names.len() == pin.pick.len()
            && names.iter().eq(pin.contents.keys())
            && names.len() == zip.len(),
        "pick, contents and ZIP differ"
    );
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
        if !modern && engine != "audio.cpp" {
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
    if engine != "audio.cpp" {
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
        json!({"id":id,"sha256":pin.sha256,"bytes":pin.bytes,"members":seen.len(),"pe":pe,"external":external,"stamp":stamp,"dispatch":dispatch}),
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
