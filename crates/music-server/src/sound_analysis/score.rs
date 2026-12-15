//! Flash-Master/2.0 and Flash-Sound/1.0, port of the 2026-12-14
//! master-audit score.cjs and richness.cjs. The calibration files are the
//! original distributions (72 FLAC); no reference audio or metadata is shipped.
use super::spectrum::{median, Spectrum};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) type Metrics = BTreeMap<&'static str, f64>;

#[derive(Deserialize)]
struct Profile {
    version: String,
    n: usize,
    mixlens: String,
    ffmpeg: Option<String>,
    #[serde(alias = "families")]
    axes: BTreeMap<String, Vec<String>>,
    values: BTreeMap<String, Vec<f64>>,
}

impl Profile {
    fn rate(&self, metrics: &Metrics, mastering: bool) -> Result<(f64, Value, Value)> {
        ensure!(self.n == 72 && self.axes.len() == 4, "Invalid calibration profile");
        let mut ranks = BTreeMap::new();
        for (name, reference) in &self.values {
            let x = *metrics.get(name.as_str()).context("Missing sound measurement")?;
            ensure!(x.is_finite() && reference.len() == self.n, "Invalid sound measurement");
            // For mastering ties are not a penalty. Richness ties have half weight.
            let rank = if mastering {
                let at_least = reference.iter().filter(|&&v| v >= x).count();
                100.0 * (1 + at_least) as f64 / (1 + self.n) as f64
            } else {
                let sum: f64 = reference.iter().map(|&v| {
                    if v < x { 1.0 } else if v == x { 0.5 } else { 0.0 }
                }).sum();
                100.0 * (sum / self.n as f64)
            };
            ranks.insert(name, rank);
        }
        let mut domains = BTreeMap::new();
        for (name, keys) in &self.axes {
            ensure!(!keys.is_empty(), "Empty calibration group");
            let mut sum = 0.0;
            for k in keys {
                sum += ranks.get(k).context("Invalid calibration key")?;
            }
            domains.insert(name, sum / keys.len() as f64);
        }
        Ok((domains.values().sum::<f64>() / domains.len() as f64, json!(domains), json!(ranks)))
    }
}

#[derive(Deserialize)]
pub(super) struct Meter {
    schema: usize,
    file: Source,
    loudness: Loudness,
    spectrum: Tone,
    stereo: Stereo,
    findings: Vec<Finding>,
}

#[derive(Deserialize)]
struct Source {
    duration_s: f64,
    sample_rate: u32,
    channels: usize,
}

#[derive(Deserialize)]
struct Loudness {
    integrated_lufs: f64,
    short_term_hop_s: f64,
    short_term: Vec<Option<f64>>,
    peak_map: Peaks,
    sample_peak_dbfs: f64,
    true_peak_dbtp: f64,
    flat_top_runs: usize,
    lra_lu: f64,
    plr_db: f64,
    crest_db: f64,
    lr_balance_db: f64,
}

#[derive(Deserialize)]
struct Peaks {
    tp_blocks: Vec<f64>,
    flat_top_blocks: Vec<usize>,
}

#[derive(Deserialize)]
struct Tone {
    sub30_share_db: f64,
    third_octave: Vec<Band>,
    sibilance: Sibilance,
}

#[derive(Deserialize)]
struct Band {
    fc: f64,
    dev_db: f64,
}

#[derive(Deserialize)]
struct Sibilance {
    p99_db: f64,
}

#[derive(Deserialize)]
struct Finding {
    code: String,
    severity: String,
}

#[derive(Deserialize)]
struct Stereo {
    negative_window_fraction: f64,
    low_corr_windows: Vec<CorrWindow>,
    low_correlation: f64,
    mono_loss_lu: f64,
    side_mid_db: f64,
    low_side_mid_db: f64,
}

#[derive(Deserialize)]
struct CorrWindow {
    corr: f64,
    level_dbfs: f64,
    t: f64,
}

struct Window {
    t: f64,
    lu: f64,
    psr: f64,
}

pub(super) struct Master {
    raw: Metrics,
    info: Value,
    cues: Value,
    metrics: Metrics,
}

impl Meter {
    pub(super) fn features(&self, rate: u32) -> Result<Master> {
        let l = &self.loudness;
        let s = &self.stereo;
        let f = &self.spectrum;
        let p = &l.peak_map;
        let duration = self.file.duration_s;
        ensure!(self.schema == 1 && l.short_term_hop_s == 0.5, "Unsupported MixLens output");
        ensure!(self.file.channels == 2 && self.file.sample_rate == rate, "Inconsistent stereo source");
        ensure!(duration >= 3.0 && l.integrated_lufs > -70.0, "No measurable audio");
        let tp = &p.tp_blocks;
        let n = tp.len();
        ensure!(n == (duration * 10.0 - 1e-6).ceil() as usize, "Incomplete true-peak blocks");

        let mut windows = Vec::new();
        for (i, &lu) in l.short_term.iter().enumerate().skip(5) {
            let end = (i + 1) * 5;
            let Some(lu) = lu else { continue };
            if end as f64 > duration * 10.0 + 1e-7 || lu <= -70.0 {
                continue;
            }
            let peak = tp[end - 30..end].iter().copied().fold(f64::NEG_INFINITY, f64::max);
            windows.push(Window { t: (end - 30) as f64 / 10.0, lu, psr: peak - lu });
        }
        let worst = windows.iter().min_by(|a, b| a.psr.total_cmp(&b.psr)).context("No full 3 s window")?;
        let loud = windows.iter().min_by(|a, b| b.lu.total_cmp(&a.lu)).unwrap();
        let count = windows.len() as f64;
        let cover: BTreeMap<_, _> = [8, 10, 12, 14].map(|limit| {
            (limit, 100.0 * windows.iter().filter(|w| w.psr >= limit as f64).count() as f64 / count)
        }).into();
        let mid = f.third_octave.iter().filter(|x| (200.0..=800.0).contains(&x.fc))
            .min_by(|a, b| b.dev_db.total_cmp(&a.dev_db)).context("Missing low-mid band")?;
        let pres = f.third_octave.iter().filter(|x| (2000.0..=5000.0).contains(&x.fc))
            .min_by(|a, b| a.dev_db.total_cmp(&b.dev_db)).context("Missing presence band")?;
        let air = f.third_octave.iter().find(|x| (x.fc - 12700.0).abs() < 400.0)
            .context("Missing upper band")?;
        let peak_index = tp.iter().enumerate().min_by(|a, b| b.1.total_cmp(a.1)).unwrap().0;
        let low = s.low_corr_windows.iter().filter(|x| x.corr < 0.0 && x.level_dbfs > -40.0)
            .min_by(|a, b| a.corr.total_cmp(&b.corr));
        let clip = l.sample_peak_dbfs > -0.5 && l.flat_top_runs > 0;
        let flat: &[usize] = if clip { &p.flat_top_blocks } else { &[] };
        let buildup = self.findings.iter().any(|f| f.code == "low_mid_buildup" && f.severity == "warn");
        let raw = Metrics::from([
            ("density", windows.iter().map(|w| (8.0 - w.psr).max(0.0)).sum::<f64>() / count),
            ("overs", tp.iter().filter(|&&v| v > 0.0).count() as f64 / n as f64),
            ("flat", flat.len() as f64 / n as f64),
            ("phase", s.negative_window_fraction),
            ("mono", (-1.5 - s.mono_loss_lu).max(0.0)),
            ("bass", (0.8 - s.low_correlation).max(0.0)),
            ("balance", (l.lr_balance_db.abs() - 1.5).max(0.0)),
            ("body", if buildup { (mid.dev_db - 3.5).max(0.0) } else { 0.0 }),
            ("bite", (f.sibilance.p99_db + 6.0).max(0.0)),
            ("sub", (f.sub30_share_db + 20.0).max(0.0)),
            ("presence", (-3.5 - pres.dev_db).max(0.0)),
            ("top", (-5.0 - air.dev_db).max(0.0)),
        ]);
        let info = json!({
            "duration": duration, "hz": rate, "lufs": l.integrated_lufs, "tp": l.true_peak_dbtp,
            "lra": l.lra_lu, "plr": l.plr_db, "crest": l.crest_db, "psrMin": worst.psr,
            "psrMedian": median(windows.iter().map(|x| x.psr)), "windows": windows.len(), "cover": cover,
            "sub30": f.sub30_share_db, "midHz": mid.fc, "midDb": mid.dev_db, "sibilance": f.sibilance.p99_db,
            "presHz": pres.fc, "presDb": pres.dev_db, "topDb": air.dev_db, "mono": s.mono_loss_lu,
            "bass": s.low_correlation, "side": s.side_mid_db, "balance": l.lr_balance_db, "low": s.low_side_mid_db,
            "flatRuns": if clip { l.flat_top_runs } else { 0 }, "peakBlocks": n, "phaseMin": low.map(|x| x.corr),
            "negative": 100.0 * s.negative_window_fraction,
        });
        let cues = json!({
            "dense": worst.t, "loud": loud.t, "peak": peak_index as f64 / 10.0,
            "flat": flat.first().map(|&i| i as f64 / 10.0), "phase": low.map(|x| x.t),
        });
        let metrics = Metrics::from([
            ("side", s.side_mid_db), ("mono", s.mono_loss_lu), ("psr", worst.psr),
            ("lra", l.lra_lu), ("plr", l.plr_db), ("body", mid.dev_db), ("bite", f.sibilance.p99_db),
        ]);
        Ok(Master { raw, info, cues, metrics })
    }
}

impl Master {
    pub(super) fn report(self, spectrum: Spectrum, ms: Value, mixlens: &str, ffmpeg: &str) -> Result<Value> {
        let sound: Profile = serde_json::from_str(include_str!("sound-profile.json"))?;
        let master: Profile = serde_json::from_str(include_str!("profile.json"))?;
        let mut m = self.metrics;
        m.extend(spectrum.stats);
        let (rich, domains, ranks) = sound.rate(&m, false)?;
        let (quality, technical, risk_ranks) = master.rate(&self.raw, true)?;
        // Observed extrema of the fixed FLAC sample, not a target interval.
        let ranges: BTreeMap<_, _> = sound.values.iter().map(|(name, values)| {
            let min = values.iter().copied().fold(f64::INFINITY, f64::min);
            let max = values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
            (name, [min, max])
        }).collect();
        let mut cues = self.cues;
        cues["bright"] = json!(spectrum.bright);
        cues["texture"] = json!(spectrum.texture);
        Ok(json!({
            "version": sound.version, "masterVersion": master.version, "n": sound.n,
            "mixlens": mixlens, "ffmpeg": ffmpeg,
            "calibratedBuild": mixlens == sound.mixlens && sound.ffmpeg.as_deref() == Some(ffmpeg),
            "rich": rich, "fullness": domains["fullness"], "motion": domains["motion"],
            "treble": domains["treble"], "space": domains["space"], "ranks": ranks, "m": m, "ranges": ranges,
            "quality": quality, "master": technical, "raw": self.raw, "riskRanks": risk_ranks,
            "info": self.info, "lufs": self.info["lufs"], "tp": self.info["tp"], "hz": self.info["hz"],
            "cover": self.info["cover"]["8"], "flat": self.info["flatRuns"], "overs": self.raw["overs"] * 100.0,
            "cues": cues, "bands": spectrum.bands, "ms": ms,
        }))
    }
}

#[cfg(test)]
mod tests;
