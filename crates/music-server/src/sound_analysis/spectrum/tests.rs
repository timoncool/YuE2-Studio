use super::*;
use std::fmt::Write;

#[test]
fn crossover_includes_all_channels_excludes_ultrasound_and_measures_mid_side() -> Result<()> {
    let mut frames = String::new();
    for i in 0..30 {
        writeln!(frames, "frame:{i} pts:0 pts_time:{}", i as f64 / 10.0)?;
        writeln!(frames, "lavfi.astats.Overall.Number_of_samples=4800")?;
        for ch in 1..=14 {
            let rms = match ch { 13 | 14 => "0", n if n % 2 == 0 => "-36", _ => "-30" };
            writeln!(frames, "lavfi.astats.{ch}.RMS_level={rms}")?;
        }
    }
    let s = bands(&frames)?;
    assert!((s.stats["effectiveBands"] - 6.0).abs() < 1e-10);
    assert!((s.stats["high"] - db(1.0 / 3.0)).abs() < 1e-10);
    assert_eq!(s.stats["sections"], 0.0);
    assert_eq!(s.bright, 0.0);
    let ms = spatial(&frames)?;
    assert!((ms["width"][0].as_f64().unwrap() + 6.0).abs() < 1e-10);
    assert!(ms["quietHigh"].is_null());
    assert!(bands(&frames.replace("astats.14.", "astats.13.")).is_err());
    assert!(bands(&frames.replace("-30", "-inf").replace("-36", "-inf")).is_err());
    assert!(crossover(44100, false).contains("n=4410:p=0"));
    assert!(crossover(48000, true).contains("n=4800:p=0"));
    Ok(())
}

fn crossover_frame(i: usize, count: Option<&str>, levels: [&str; 14]) -> String {
    let mut row = format!("frame:{i} pts:{} pts_time:{:.3}\n", i * 4800, i as f64 / 10.0);
    for (ch, level) in levels.into_iter().enumerate() {
        writeln!(row, "lavfi.astats.{}.RMS_level={level}", ch + 1).unwrap();
    }
    if let Some(count) = count {
        writeln!(row, "lavfi.astats.Overall.Number_of_samples={count}").unwrap();
    }
    row
}

#[test]
fn crossover_weights_mid_side_energy_in_a_short_final_frame() -> Result<()> {
    let mut full = ["-30"; 14];
    full[0] = "-20";
    let mut tail = ["-30"; 14];
    tail[1] = "-10";
    let frames: String = (0..16).map(|i| crossover_frame(i, Some("4800.000000"), full)).collect();
    let whole = spatial(&frames)?;
    assert!((whole["width"][0].as_f64().unwrap() + 10.0).abs() < 1e-10);

    let report = spatial(&(frames.clone() + &crossover_frame(16, Some("48.000000"), tail)))?;
    let (n, short) = (16.0 * 4800.0, 48.0);
    let (mid, side) = (n * 0.01 + short * 0.001, n * 0.001 + short * 0.1);
    let other = (n + short) * 0.002;
    assert_eq!(report["frameCount"], 17);
    assert!((report["width"][0].as_f64().unwrap() - db(side / mid)).abs() < 1e-10);
    assert!((report["relative"][0].as_f64().unwrap() - db((mid + side) / (mid + side + 5.0 * other))).abs() < 1e-10);
    for i in 1..6 {
        assert!(report["width"][i].as_f64().unwrap().abs() < 1e-10);
        assert!((report["relative"][i].as_f64().unwrap() - db(other / (mid + side + 5.0 * other))).abs() < 1e-10);
    }
    assert_eq!(report, spatial(&(frames + &crossover_frame(16, Some("48"), tail)
        + &crossover_frame(17, Some("48"), ["-inf"; 14])))?);
    Ok(())
}

#[test]
fn crossover_keeps_lr_unweighted_and_rejects_ambiguous_or_invalid_ms_metadata() -> Result<()> {
    let levels = ["-30"; 14];
    let left_right: String = (0..16).map(|i| crossover_frame(i, None, levels)).collect();
    let mid_side: String = (0..16).map(|i| crossover_frame(i, Some("4800"), levels)).collect();
    let lr = bands(&left_right)?;
    let same_lr_with_tail = bands(&(left_right + &crossover_frame(16, None, levels)))?;
    assert_eq!(lr.bands, same_lr_with_tail.bands);
    for (key, value) in lr.stats {
        assert!((value - same_lr_with_tail.stats[key]).abs() < 1e-12, "{key}");
    }
    assert!(crossover(48000, false).contains("measure_overall=none"));
    assert!(crossover(48000, true).contains("reset=1:measure_perchannel=RMS_level:measure_overall=Number_of_samples"));

    for count in [None, Some(""), Some("NaN"), Some("inf"), Some("0"), Some("-1"), Some("0.5")] {
        let malformed = mid_side.clone() + &crossover_frame(16, count, ["-inf"; 14]);
        assert!(spatial(&malformed).is_err(), "accepted invalid count {count:?} on a silent tail");
    }
    let tail = mid_side.clone() + &crossover_frame(16, Some("48"), levels);
    assert!(spatial(&(tail.clone() + "lavfi.astats.Overall.Number_of_samples=48\n")).is_err());
    assert!(spatial(&(tail + "lavfi.astats.2.RMS_level=-30\n")).is_err());
    Ok(())
}

#[test]
fn channels_are_summarised_separately_and_flux_is_rms_normalised() -> Result<()> {
    let mut frames = String::new();
    for i in 0..12 {
        writeln!(frames, "frame:{i} pts:0 pts_time:{i}\nlavfi.astats.Overall.RMS_level=-20")?;
        for ch in 1..=2 {
            for k in DESCRIPTORS {
                writeln!(frames, "lavfi.aspectralstats.{ch}.{k}={}", ch * 10 + i)?;
            }
        }
    }
    let s = descriptors(&frames)?;
    assert_eq!(s["centroid"], 20.5);
    assert_eq!(s["colour"], 6.0);
    assert_eq!(s["rollHigh"], 24.0);
    assert!((s["flux"] - 205.0).abs() < 1e-10);
    assert!(descriptors(&frames.replace("flux", "unknown")).is_err());
    Ok(())
}
