//! Identify the native Flash LM and DiT formats before presenting an adapter. Neither
//! a filename nor a Hugging Face tag is evidence of tensor compatibility.
use super::*;
use std::io::Read;

pub(crate) const MAX_HEADER_BYTES: u64 = 4 * 1024 * 1024;

pub(super) fn compatible(path: &FsPath, allow_dit: bool) -> bool {
    check(path).is_ok_and(|dit| !dit || allow_dit)
}

pub(super) fn check(path: &FsPath) -> anyhow::Result<bool> {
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
    let tensors: BTreeMap<String, Value> = serde_json::from_slice(&header)?;
    validate(&tensors, payload)
}

// Return whether the adapter belongs to the DiT rather than the LM.
pub(crate) fn validate(tensors: &BTreeMap<String, Value>, payload: u64) -> anyhow::Result<bool> {
    let dit = tensors.keys().any(|key| key.starts_with("backbone.layer."));
    if let Some(meta) = tensors.get("__metadata__").and_then(|m| m.get("format")) {
        let expected = if dit { "flash-dit-lora-v1" } else { "flash-lm-lora-v1" };
        ensure!(meta == expected, "Wrong adapter family");
    }
    ensure!(
        tensors.get("lora.scale").is_some_and(|s| s["shape"] == json!([1])),
        "Missing Flash scale"
    );
    let mut ranges = Vec::new();
    let mut pairs = 0;
    for (key, value) in tensors {
        if key == "__metadata__" {
            continue;
        }
        let shape: Vec<u64> = serde_json::from_value(value["shape"].clone())?;
        let [start, end]: [u64; 2] = serde_json::from_value(value["data_offsets"].clone())?;
        let bytes = shape.iter().try_fold(4u64, |n, m| n.checked_mul(*m));
        ensure!(
            value["dtype"] == "F32" && start < end && end <= payload && bytes == Some(end - start),
            "Invalid tensor"
        );
        ranges.push((start, end));
        if key == "lora.scale" {
            continue;
        }
        let (base, side) = key.rsplit_once('.').context("Missing tensor name")?;
        // HOT-Step 60b27f5c, flash/{dit,lm}.h. Each file must belong to one family.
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
            && valid_slot && shape.len() == 2, "Invalid Flash layer or slot");
        match side {
            "lora_a" => {
                let other = tensors.get(&format!("{base}.lora_b")).context("Unpaired A")?;
                ensure!(other["shape"][1].as_u64() == Some(shape[0]), "Rank mismatch");
                pairs += 1;
            }
            "lora_b" => ensure!(tensors.contains_key(&format!("{base}.lora_a")), "Unpaired B"),
            _ => anyhow::bail!("Unknown adapter tensor"),
        }
    }
    ranges.sort_unstable();
    ensure!(
        pairs > 0
            && ranges[0].0 == 0
            && ranges.last().unwrap().1 == payload
            && ranges.windows(2).all(|pair| pair[0].1 == pair[1].0),
        "Invalid adapter ranges"
    );
    Ok(dit)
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
