//! Identify compatible Flash LM and DiT formats before presenting an adapter. Neither
//! a filename nor a Hugging Face tag is evidence of tensor compatibility.
use super::*;
use std::io::{Read, Seek, SeekFrom};

pub(crate) mod hoppou;

pub(crate) const MAX_HEADER_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Lora,
    Dora,
    Lokr,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Lora => "lora",
            Self::Dora => "dora",
            Self::Lokr => "lokr",
        }
    }
}

pub(super) struct Adapter {
    dit: bool,
    kind: Kind,
    hoppou: bool,
}

impl Adapter {
    const HOPPOU: Self = Self { dit: false, kind: Kind::Lora, hoppou: true };

    fn supported_by(&self, allow_dit: bool, kinds: &[String], corpus: bool) -> bool {
        (!self.hoppou || corpus) && (!self.dit || allow_dit)
            && (self.kind == Kind::Lora || kinds.iter().any(|kind| kind == self.kind.name()))
    }

    pub(super) fn for_hub(&self, profiles: &[Profile]) -> anyhow::Result<(&'static str, bool)> {
        ensure!(profiles.iter().any(|profile| {
            let recipe = &profile.recipe;
            recipe.route == "flash" && recipe.adapters
                && self.supported_by(recipe.dit_adapter_format.is_some(), &recipe.adapter_kinds,
                    recipe.uses_flash_corpus())
        }), "No Flash profile in the active catalogue supports this adapter kind and slot");
        Ok((self.kind.name(), self.dit))
    }

    fn prepare(
        self, source: PathBuf, work: &FsPath,
        convert: impl FnOnce(&FsPath, &FsPath) -> anyhow::Result<()>,
    ) -> anyhow::Result<(PathBuf, bool)> {
        if !self.hoppou {
            return Ok((source, self.dit));
        }
        let target = work.join("flash-lm.safetensors");
        convert(&source, &target)?;
        Ok((target, false))
    }
}

#[cfg(test)]
pub(super) fn compatible(path: &FsPath, allow_dit: bool, kinds: &[String]) -> anyhow::Result<&'static str> {
    compatible_with_runtime(path, allow_dit, kinds, false)
}

pub(super) fn compatible_with_runtime(
    path: &FsPath, allow_dit: bool, kinds: &[String], corpus: bool,
) -> anyhow::Result<&'static str> {
    let adapter = inspect(path)?;
    ensure!(adapter.supported_by(allow_dit, kinds, corpus), "Unsupported Flash adapter kind or slot for this profile");
    Ok(if adapter.dit { "dit" } else { "lm" })
}

pub(crate) fn prepare_for_render(source: PathBuf, work: &FsPath) -> anyhow::Result<(PathBuf, bool)> {
    inspect(&source)?.prepare(source, work, hoppou::convert)
}

pub(super) fn check(path: &FsPath) -> anyhow::Result<bool> {
    Ok(inspect(path)?.dit)
}

pub(super) fn inspect(path: &FsPath) -> anyhow::Result<Adapter> {
    ensure!(path.metadata()?.is_file(), "Expected a regular Flash adapter file");
    let mut file = std::fs::File::open(path)?;
    let mut bytes = [0; 8];
    file.read_exact(&mut bytes)?;
    let size = u64::from_le_bytes(bytes);
    ensure!((2..=MAX_HEADER_BYTES).contains(&size), "Invalid header length");
    let payload = file
        .metadata()?
        .len()
        .checked_sub(size + 8)
        .context("Truncated header")?;
    let mut header = vec![0u8; size as usize];
    file.read_exact(&mut header)?;
    if payload == hoppou::PAYLOAD {
        // A native adapter may have the same size. Probe only the scale key so
        // untrusted Hoppou descriptors never become arbitrary JSON trees.
        #[derive(serde::Deserialize)]
        struct NativeMarker {
            #[serde(rename = "lora.scale")]
            scale: Option<serde::de::IgnoredAny>,
        }
        ensure!(header[0] == b'{', "Invalid Flash header start");
        if serde_json::from_slice::<NativeMarker>(&header)?.scale.is_none() {
            hoppou::inspect(path)?;
            return Ok(Adapter::HOPPOU);
        }
    }
    let tensors: BTreeMap<String, Value> = serde_json::from_slice(&header)?;
    let adapter = classify_native(&tensors, payload)?;
    for (name, tensor) in &tensors {
        if name != "lora.scale" && !name.ends_with(".lokr_scale") {
            continue;
        }
        let offset = tensor["data_offsets"][0].as_u64().context("Missing Flash scale offset")?;
        file.seek(SeekFrom::Start(8 + size + offset))?;
        let mut bytes = [0; 4];
        file.read_exact(&mut bytes)?;
        let scale = f32::from_le_bytes(bytes);
        ensure!(scale.is_finite() && (adapter.kind != Kind::Dora || scale > 0.0),
            "Invalid Flash scale: {name}");
    }
    Ok(adapter)
}

// Return whether the adapter belongs to the DiT rather than the LM.
pub(crate) fn validate(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<bool> {
    Ok(classify(tensors, payload)?.dit)
}

fn site_kind(site: &BTreeMap<&str, Vec<u64>>) -> anyhow::Result<Kind> {
    let shape = |key: &str| site.get(key).map(Vec::as_slice);
    let (kind, output, input) = if let (Some([rank, input]), Some([output, other_rank])) =
        (shape("lora_a"), shape("lora_b"))
    {
        ensure!(rank == other_rank, "Rank mismatch");
        let kind = match (site.len(), shape("lora_magnitude_vector")) {
            (2, None) => Kind::Lora,
            (3, Some([length])) if length == output => Kind::Dora,
            _ => anyhow::bail!("Invalid LoRA or DoRA site"),
        };
        (kind, *output, *input)
    } else {
        let (Some([out_l, in_m]), Some([1])) = (shape("lokr_w1"), shape("lokr_scale")) else {
            anyhow::bail!("Missing or invalid Flash matrices or scale");
        };
        let (out_k, in_n) = match (site.len(), shape("lokr_w2"), shape("lokr_w2_a"), shape("lokr_w2_b")) {
            (3, Some([out_k, in_n]), None, None) => (out_k, in_n),
            (4, None, Some([out_k, dim]), Some([other_dim, in_n])) if dim == other_dim => (out_k, in_n),
            _ => anyhow::bail!("Invalid LoKr factors"),
        };
        let output = out_l.checked_mul(*out_k).context("LoKr output overflow")?;
        let input = in_m.checked_mul(*in_n).context("LoKr input overflow")?;
        (Kind::Lokr, output, input)
    };
    output.checked_mul(input).and_then(|n| n.checked_mul(4)).context("Flash matrix size overflow")?;
    Ok(kind)
}

pub(super) fn classify(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<Adapter> {
    if !tensors.contains_key("lora.scale") {
        hoppou::validate(tensors, payload)?;
        return Ok(Adapter::HOPPOU);
    }
    classify_native(tensors, payload)
}

fn classify_native(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<Adapter> {
    let dit = tensors.keys().any(|key| key.starts_with("backbone.layer."));
    ensure!(
        tensors.get("lora.scale").is_some_and(|s| s["shape"] == json!([1])),
        "Missing Flash scale"
    );
    let mut ranges = Vec::new();
    let mut sites: BTreeMap<&str, BTreeMap<&str, Vec<u64>>> = BTreeMap::new();
    for (key, value) in tensors {
        if key == "__metadata__" {
            continue;
        }
        let shape: Vec<u64> = serde_json::from_value(value["shape"].clone())?;
        let [start, end]: [u64; 2] = serde_json::from_value(value["data_offsets"].clone())?;
        let bytes = shape.iter().try_fold(4u64, |n, m| n.checked_mul(*m));
        ensure!(
            value["dtype"] == "F32" && !shape.contains(&0) && start < end
                && end <= payload && bytes == Some(end - start),
            "Invalid tensor"
        );
        ranges.push((start, end));
        if key == "lora.scale" {
            continue;
        }
        let (base, side) = key.rsplit_once('.').context("Missing tensor name")?;
        // HOT-Step ce2dc7be1, flash-adapter-sites.h. Each file must belong to one family.
        let prefix = if dit { "backbone.layer." } else { "blk." };
        let (layer, slot) = base.strip_prefix(prefix).and_then(|s| s.split_once('.'))
            .context("Missing Flash layer")?;
        let valid_slot = if dit {
            matches!(slot, "gdn.qkv" | "gdn.z" | "gdn.a" | "gdn.b" | "gdn.out" |
                "attn.q" | "attn.k" | "attn.v" | "attn.o" | "mlp.gate" | "mlp.up" | "mlp.down")
        } else {
            matches!(slot, "attn_qkv_gate" | "ssm_beta_alpha" | "ssm_out" | "attn_q" | "attn_k" |
                "attn_v" | "attn_output" | "ffn_gate" | "ffn_up" | "ffn_down")
        };
        ensure!(layer.parse::<u8>().is_ok_and(|n| n < 64 && n.to_string() == layer)
            && valid_slot, "Invalid Flash layer or slot");
        sites.entry(base).or_default().insert(side, shape);
    }
    let mut kinds = sites.values().map(site_kind);
    let kind = kinds.next().context("Missing Flash adapter site")??;
    for other in kinds {
        ensure!(other? == kind, "Mixed Flash adapter kinds");
    }
    if let Some(meta) = tensors.get("__metadata__") {
        ensure!(meta.is_object(), "Invalid Flash metadata");
        if let Some(format) = meta.get("format") {
            let slot = if dit { "dit" } else { "lm" };
            let name = kind.name();
            ensure!(format == &format!("flash-{slot}-{name}-v1"), "Wrong adapter family or kind");
        }
    }
    ranges.sort_unstable();
    ensure!(
        ranges[0].0 == 0
            && ranges.last().unwrap().1 == payload
            && ranges.windows(2).all(|pair| pair[0].1 == pair[1].0),
        "Invalid adapter ranges"
    );
    Ok(Adapter { dit, kind, hoppou: false })
}

#[test]
fn distinguishes_native_flash_from_other_loras() {
    let mut map: BTreeMap<String, Value> = BTreeMap::from([
        (
            "lora.scale".into(),
            json!({"shape":[1],"dtype":"F32","data_offsets":[0,4]}),
        ),
        (
            "blk.0.attn_q.lora_a".into(),
            json!({"shape":[1,2],"dtype":"F32","data_offsets":[4,12]}),
        ),
        (
            "blk.0.attn_q.lora_b".into(),
            json!({"shape":[2,1],"dtype":"F32","data_offsets":[12,20]}),
        ),
    ]);
    assert!(!validate(&map, 20).unwrap());
    let mut dit: BTreeMap<_, _> = map.iter().map(|(k,v)|
        (k.replace("blk.0.attn_q", "backbone.layer.1.gdn.qkv"), v.clone())).collect();
    dit.insert("__metadata__".into(), json!({"format":"flash-dit-lora-v1"}));
    assert!(validate(&dit, 20).unwrap());
    dit.insert("__metadata__".into(), json!({"format":"flash-lm-lora-v1"}));
    assert!(validate(&dit, 20).is_err());
    for base in ["blk.999.attn_q", "blk.64.attn_q", "blk.00.attn_q", "blk.0.unknown", "blk.0.attn_q.extra"] {
        let invalid = map.iter().map(|(k, v)| (k.replace("blk.0.attn_q", base), v.clone())).collect();
        assert!(validate(&invalid, 20).is_err(), "accepted {base}");
    }
    assert!(validate(&map, 19).is_err());
    map.insert("__metadata__".into(), json!({"format":"pt"}));
    assert!(validate(&map, 20).is_err());
    map.remove("__metadata__");
    map.remove("blk.0.attn_q.lora_b");
    assert!(validate(&map, 20).is_err());
}

#[cfg(test)]
pub(super) mod fixtures {
    use super::*;

    pub type Factors<'a> = &'a [(&'a str, &'a [u64])];
    pub const LORA: Factors<'static> = &[("lora_a", &[1, 3]), ("lora_b", &[2, 1])];
    pub const DORA: Factors<'static> = &[
        ("lora_a", &[1, 3]), ("lora_b", &[2, 1]), ("lora_magnitude_vector", &[2]),
    ];
    pub const LOKR: Factors<'static> = &[
        ("lokr_w1", &[2, 3]), ("lokr_scale", &[1]), ("lokr_w2", &[1, 1]),
    ];
    pub const SPLIT: Factors<'static> = &[
        ("lokr_w1", &[2, 3]), ("lokr_scale", &[1]), ("lokr_w2_a", &[4, 1]), ("lokr_w2_b", &[1, 5]),
    ];

    pub fn header(sites: &[(&str, Factors<'_>)]) -> (BTreeMap<String, Value>, u64) {
        let mut tensors = BTreeMap::new();
        let mut offset = 0;
        for &(base, factors) in sites {
            for &(side, shape) in factors {
                let end = offset + 4 * shape.iter().product::<u64>();
                tensors.insert(format!("{base}.{side}"),
                    json!({"shape":shape, "dtype":"F32", "data_offsets":[offset,end]}));
                offset = end;
            }
        }
        tensors.insert("lora.scale".into(), json!({"shape":[1], "dtype":"F32", "data_offsets":[offset,offset+4]}));
        (tensors, offset + 4)
    }
}

#[test]
fn flash_kind_and_slot_must_match_every_site_and_metadata() {
    use fixtures::*;
    let lm = "blk.0.attn_q";
    let dit = "backbone.layer.63.mlp.down";
    for (base, slot) in [(lm, "lm"), (dit, "dit")] {
        for (factors, kind) in [(LORA, "lora"), (DORA, "dora"), (LOKR, "lokr"), (SPLIT, "lokr")] {
            let (mut tensors, size) = header(&[(base, factors)]);
            assert_eq!(validate(&tensors, size).unwrap(), slot == "dit");
            tensors.insert("__metadata__".into(), json!({"format":format!("flash-{slot}-{kind}-v1")}));
            assert_eq!(validate(&tensors, size).unwrap(), slot == "dit");
            for wrong in ["flash-lm-lora-v1", "flash-dit-dora-v1", "flash-lm-lokr-v1", "flash-dit-lokr-v2"] {
                if wrong != format!("flash-{slot}-{kind}-v1") {
                    tensors.insert("__metadata__".into(), json!({"format":wrong}));
                    assert!(validate(&tensors, size).is_err(), "{wrong} for {base} {kind}");
                }
            }
        }
    }
    for sites in [
        [(lm, DORA), (dit, DORA)],
        [(lm, LORA), ("blk.1.attn_q", DORA)],
        [(lm, LOKR), ("blk.1.attn_q", LORA)],
        [(lm, DORA), ("blk.1.attn_q", SPLIT)],
    ] {
        let (tensors, size) = header(&sites);
        assert!(validate(&tensors, size).is_err());
    }
    let (tensors, size) = header(&[(lm, LOKR), ("blk.1.attn_q", SPLIT)]);
    assert!(!validate(&tensors, size).unwrap());
}

#[test]
fn rejects_invalid_flash_site_shapes_and_incomplete_or_extra_factors() {
    use fixtures::*;
    let base = "backbone.layer.0.attn.k";
    let invalid = |factors: Factors<'_>| {
        let (tensors, size) = header(&[(base, factors)]);
        assert!(validate(&tensors, size).is_err(), "accepted {factors:?}");
    };
    for factors in [LORA, DORA, LOKR, SPLIT] {
        for index in 0..factors.len() {
            let mut missing = factors.to_vec();
            let (side, _) = missing.remove(index);
            if side != "lora_magnitude_vector" {
                invalid(&missing);
            }
        }
    }
    invalid(&[("lora_a", &[1]), ("lora_b", &[2, 1])]);
    invalid(&[("lora_a", &[1, 3]), ("lora_b", &[2, 2])]);
    invalid(&[("lora_a", &[1, 0]), ("lora_b", &[2, 1])]);
    invalid(&[LORA[0], LORA[1], ("lora_magnitude_vector", &[3])]);
    invalid(&[LORA[0], LORA[1], ("lora_magnitude_vector", &[2, 1])]);
    invalid(&[LORA[0], LORA[1], ("extra", &[1])]);
    invalid(&[LOKR[0], ("lokr_scale", &[1, 1]), LOKR[2]]);
    invalid(&[LOKR[0], LOKR[1], ("lokr_w2", &[1])]);
    invalid(&[SPLIT[0], SPLIT[1], SPLIT[2], ("lokr_w2_b", &[2, 5])]);
    invalid(&[SPLIT, &LOKR[2..]].concat());
    invalid(&[LORA, LOKR].concat());
}

#[test]
fn flash_checks_tensor_bytes_and_contiguous_payload() {
    use fixtures::*;
    let (tensors, size) = header(&[("blk.0.attn_q", LORA)]);
    assert!(validate(&tensors, size + 1).is_err());
    for (name, field, value) in [
        ("lora.scale", "shape", json!([])),
        ("lora.scale", "dtype", json!("F16")),
        ("blk.0.attn_q.lora_a", "shape", json!([1, (1u64 << 62) + 3])),
        ("blk.0.attn_q.lora_b", "data_offsets", json!([8, 16])),
        ("blk.0.attn_q.lora_b", "data_offsets", json!([13, 21])),
        ("blk.0.attn_q.lora_b", "data_offsets", json!([12, 19])),
    ] {
        let mut bad = tensors.clone();
        bad.get_mut(name).unwrap()[field] = value;
        assert!(validate(&bad, size).is_err());
    }
    let (tensors, size) = header(&[("blk.0.attn_q", &[
        ("lokr_w1", &[1 << 32, 1]), ("lokr_scale", &[1]), ("lokr_w2", &[1 << 32, 1]),
    ])]);
    assert!(validate(&tensors, size).is_err());
}
