use super::*;

#[test]
fn calibration_matches_the_saved_master_audit_row() -> Result<()> {
    // stock-8-1-abc: values copied from active-tracks.csv and research.json.
    // The two scores must be reproducible without either the music or a GPU.
    let profile: Profile = serde_json::from_str(include_str!("../profile.json"))?;
    let sound: Profile = serde_json::from_str(include_str!("../sound-profile.json"))?;
    let risks = Metrics::from([
        ("density", 0.0), ("overs", 0.029288702928870293), ("flat", 0.0008368200836820083),
        ("phase", 0.030201342281879196), ("mono", 0.0), ("bass", 0.0), ("balance", 0.0),
        ("body", 2.2107921976347384), ("bite", 0.29380018607382397), ("sub", 0.0),
        ("presence", 0.0), ("top", 0.0),
    ]);
    let metrics = Metrics::from([
        ("centroid", 4147.215), ("spread", 4227.395), ("rolloff", 9041.015), ("rollHigh", 11033.2),
        ("flatness", 0.1478585), ("crest", 72.681), ("flux", 0.27514170425158785),
        ("colour", 2296.15), ("edgeChange", 5214.885), ("effectiveBands", 2.3088813930356538),
        ("texture", 0.48025659558697864), ("sections", 0.2484207766659967),
        ("high", -23.133744809232837), ("air", -36.93213759504755), ("highIqr", 12.646984656310714),
        ("side", -8.723894018408629), ("plr", 13.14759346656093), ("lra", 8.821528067937502),
        ("mono", -0.6530134580134206), ("body", 5.710792197634738), ("bite", -5.706199813926176),
        ("psr", 9.12177562713623),
    ]);
    let (quality, groups, _) = profile.rate(&risks, true)?;
    assert!((quality - 74.55479452054794).abs() < 1e-10);
    assert_eq!(groups["dynamics"], 100.0);
    assert_eq!(groups["peaks"], 50.0);
    let (rich, groups, _) = sound.rate(&metrics, false)?;
    assert!((rich - 55.67129629629629).abs() < 1e-10);
    assert!((groups["motion"].as_f64().unwrap() - 94.9074074074074).abs() < 1e-10);
    assert!(profile.rate(&Metrics::new(), true).is_err());
    Ok(())
}

#[test]
fn percentile_ties_depend_on_the_index() -> Result<()> {
    let mut p: Profile = serde_json::from_str(include_str!("../profile.json"))?;
    for values in p.values.values_mut() {
        values.fill(1.0);
    }
    // Use static keys as in the actual measuring code.
    let metrics: Metrics = ["density", "overs", "flat", "phase", "mono", "bass", "balance",
        "body", "bite", "sub", "presence", "top"].map(|k| (k, 1.0)).into();
    assert_eq!(p.rate(&metrics, true)?.0, 100.0);
    assert_eq!(p.rate(&metrics, false)?.0, 50.0);
    Ok(())
}

fn meter() -> Meter {
    let mut peaks = vec![-2.0; 36];
    peaks[0] = 0.5;
    serde_json::from_value(json!({
        "schema": 1,
        "file": { "duration_s": 3.55, "sample_rate": 48000, "channels": 2 },
        "loudness": {
            "integrated_lufs": -11.0, "short_term_hop_s": 0.5,
            "short_term": [null, null, null, null, -1.0, -10.0, -9.0, -2.0],
            "peak_map": { "tp_blocks": peaks, "flat_top_blocks": [10] },
            "sample_peak_dbfs": -0.4, "true_peak_dbtp": 0.5, "flat_top_runs": 1,
            "lra_lu": 4.0, "plr_db": 11.5, "crest_db": 12.0, "lr_balance_db": -2.0
        },
        "spectrum": {
            "sub30_share_db": -16.0, "sibilance": {"p99_db": -5.0},
            "third_octave": [{"fc": 250, "dev_db": 5.0}, {"fc": 3150, "dev_db": -5.5}, {"fc": 12600, "dev_db": -9.0}]
        },
        "stereo": {
            "negative_window_fraction": 0.1, "low_corr_windows": [
                {"corr": -0.8, "level_dbfs": -41.0, "t": 0.0}, {"corr": -0.3, "level_dbfs": -30.0, "t": 2.0}
            ],
            "low_correlation": 0.6, "mono_loss_lu": -2.0, "side_mid_db": -7.0, "low_side_mid_db": -15.0
        },
        "findings": [{"code": "low_mid_buildup", "severity": "warn"}]
    })).unwrap()
}

#[test]
fn full_windows_are_aligned_and_clipping_and_phase_are_gated() -> Result<()> {
    let mut m = meter();
    let x = m.features(48000)?;
    assert_eq!(x.info["windows"], 2);
    assert_eq!(x.info["psrMin"], 7.0);
    assert_eq!(x.info["cover"]["8"], 50.0);
    assert_eq!(x.cues, json!({"dense":0.5, "loud":0.5, "phase":2.0, "flat":1.0, "peak":0.0}));
    assert_eq!(x.raw["density"], 0.5);
    assert_eq!(x.raw["body"], 1.5);
    assert_eq!(x.raw["flat"], 1.0 / 36.0);
    m.loudness.sample_peak_dbfs = -0.5;
    m.findings.clear();
    let y = m.features(48000)?;
    assert_eq!(y.raw["body"], 0.0);
    assert_eq!(y.raw["flat"], 0.0);
    assert!(y.cues["flat"].is_null());
    Ok(())
}

#[test]
fn silence_mono_and_incomplete_measurements_do_not_become_zero_scores() {
    let mut m = meter();
    assert!(m.features(44100).is_err());
    m.file.channels = 1;
    assert!(m.features(48000).is_err());
    m.file.channels = 2;
    m.loudness.integrated_lufs = -70.0;
    assert!(m.features(48000).is_err());
    m.loudness.integrated_lufs = -15.0;
    m.loudness.peak_map.tp_blocks.pop();
    assert!(m.features(48000).is_err());
}
