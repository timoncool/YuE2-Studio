use super::*;

#[test]
fn status_and_analysis_share_ffmpeg_priority_without_requiring_mixlens() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let dl = crate::downloads::Downloader::new(tmp.path().join("managed"));
    let asset = package()?;
    let bundled = tmp.path().join("bundled").join(asset.marker);
    let managed = dl.picked_into(asset).join(asset.marker);
    std::fs::create_dir_all(bundled.parent().unwrap())?;
    std::fs::write(&bundled, b"bundled fixture")?;
    let local = |name: &str| match name {
        "ffmpeg" if bundled.is_file() => Ok(bundled.clone()),
        _ => anyhow::bail!("missing local {name}"),
    };

    let (mixlens, ffmpeg) = resolve_tools(&dl, Some(asset), local);
    assert!(mixlens.is_err());
    assert_eq!(ffmpeg?, bundled);
    assert_eq!(resolve_tools(&dl, None, local).1?, bundled);

    std::fs::create_dir_all(managed.parent().unwrap())?;
    std::fs::write(&managed, b"managed fixture")?;
    assert_eq!(resolve_tools(&dl, Some(asset), local).1?, bundled, "unverified files do not take precedence");
    let record = dl.record_of(asset);
    std::fs::create_dir_all(record.parent().unwrap())?;
    let sha = crate::pin_sha::sha256(asset.url).context("Missing analysis package pin")?;
    // A fixture install record tests resolver precedence without running or
    // installing either executable.
    crate::install_record::write(&record, asset.url, sha, std::slice::from_ref(&managed), dl.root())?;
    assert_eq!(resolve_tools(&dl, Some(asset), local).1?, managed);
    std::fs::remove_file(&bundled)?;
    assert_eq!(resolve_tools(&dl, Some(asset), local).1?, managed);

    std::fs::remove_file(&managed)?;
    let (mixlens, ffmpeg) = resolve_tools(&dl, Some(asset), |name| {
        if name == "mixlens" { Ok(tmp.path().join("mixlens")) } else { local(name) }
    });
    assert!(mixlens.is_ok());
    assert!(ffmpeg.unwrap_err().is::<MissingFfmpeg>());
    Ok(())
}

#[test]
fn probe_requires_native_stereo_and_three_seconds() -> Result<()> {
    let temp = tempfile::tempdir()?;
    for (hz, channels, seconds, accepted) in [
        (44100, 2, 3, true), (48000, 2, 4, true), (48000, 1, 3, false),
        (48000, 2, 2, false), (32000, 2, 3, false), (96000, 2, 3, false),
    ] {
        let file = temp.path().join(format!("песня {hz}-{channels}-{seconds}.wav"));
        let samples = vec![0.2; seconds * hz as usize * channels as usize];
        crate::audio_pcm::write_wav24_interleaved(&file, hz, channels, &samples)?;
        assert_eq!(source(&file).is_ok(), accepted);
    }
    Ok(())
}

#[tokio::test]
async fn excessive_output_is_an_error_not_a_truncated_report() {
    assert_eq!(read_limited(&b"abc"[..], 3).await.unwrap(), b"abc");
    assert!(read_limited(&b"abcd"[..], 3).await.is_err());
}

#[tokio::test]
#[ignore = "requires the calibrated tools and YUE_SOUND_AUDIT_WAV pointing to the stock-8-1-abc audit recording"]
async fn stock_audit_matches_both_scores_and_six_widths_without_changing_the_file() -> Result<()> {
    let file = PathBuf::from(std::env::var_os("YUE_SOUND_AUDIT_WAV").context("YUE_SOUND_AUDIT_WAV")?);
    let (rate, _) = source(&file)?;
    let tmp = tempfile::tempdir()?;
    let (mixlens, ffmpeg) = tools(&crate::downloads::Downloader::new(tmp.path().to_owned()))?;
    let before = crate::install_record::sha256_of(&file)?;
    assert!(before.eq_ignore_ascii_case("49c4541a8f390ea79d9f58c364a494d2fedb11fd654c3bfc134d8f095c69f0c2"),
        "Use ACE-Music-Flash-Benchmark at 0e06476:stock-8-1-abc.wav; later recordings reuse the filename");
    let report = measure(&file, rate, &mixlens, &ffmpeg).await?;
    assert_eq!(before, crate::install_record::sha256_of(&file)?);
    assert_eq!(report["calibratedBuild"], true);
    assert!((report["rich"].as_f64().unwrap() - 55.67129629629629).abs() < 1e-8);
    assert!((report["quality"].as_f64().unwrap() - 74.55479452054794).abs() < 1e-8);
    assert_eq!(report["cues"], serde_json::json!({
        "dense":16.0, "loud":114.0, "peak":89.1, "flat":116.0, "phase":94.4,
        "bright":111.0, "texture":0.0
    }));
    // 1194 full frames plus 3840/4800 samples. Reference: sum RMS² * samples
    // per channel from the pinned astats metadata, then 10 log10(S/M).
    let width = [-9.702423966198278, -8.60284171941861, -5.217001817175798,
        -7.72192491848387, -8.719316232440237, -7.427654837527512];
    // Independent sum of squared PCM samples at the filter's s16 merge.
    // astats prints decimal dB rounded to six places.
    let pcm = [-9.702423987173521, -8.6028417445189, -5.217001767485668,
        -7.721924885110188, -8.719316168675137, -7.4276548361025725];
    assert_eq!(report["ms"]["frameCount"], 1195);
    for (i, expected) in width.into_iter().enumerate() {
        let actual = report["ms"]["width"][i].as_f64().unwrap();
        assert!((actual - expected).abs() < 1e-8, "band {i}: {actual} vs {expected}");
        assert!((actual - pcm[i]).abs() < 1e-6, "band {i}: {actual} vs PCM {}", pcm[i]);
    }
    Ok(())
}
