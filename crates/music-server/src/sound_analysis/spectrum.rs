//! Frame aggregation for the pinned FFmpeg filters in spectrum.cjs and
//! spatial.cjs. Keep L/R and M/S independent: the indices use L/R, and
//! "space" is the full-band MixLens reading, not a mean of the six widths.
use super::score::Metrics;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::array::from_fn;
use std::collections::BTreeMap;

pub(super) const SPECTRAL: &str = concat!(
    "aformat=sample_fmts=fltp:channel_layouts=stereo,",
    "aspectralstats=win_size=4096:win_func=hann:overlap=0.5:measure=centroid+spread+crest+rolloff+flux+flatness,",
    "astats=metadata=1:reset=1:measure_perchannel=none:measure_overall=RMS_level,ametadata=print:file=-"
);

pub(super) fn crossover(rate: u32, spatial: bool) -> String {
    let pan = if spatial { "pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0-0.5*c1," } else { "" };
    let overall = if spatial { "Number_of_samples" } else { "none" };
    format!(concat!(
        "[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo,{}",
        "acrossover=split=250 2000 5000 10000 16000 20000:order=8th[b0][b1][b2][b3][b4][b5][b6];",
        "[b0][b1][b2][b3][b4][b5][b6]amerge=inputs=7,asetnsamples=n={}:p=0,",
        "astats=metadata=1:reset=1:measure_perchannel=RMS_level:measure_overall={},ametadata=print:file=-[bands]"
    ), pan, rate / 10, overall)
}

pub(super) struct Spectrum {
    pub stats: Metrics,
    pub bands: [f64; 6],
    pub bright: f64,
    pub texture: f64,
}

fn db(x: f64) -> f64 {
    10.0 * x.max(1e-14).log10()
}

fn power(x: f64) -> f64 {
    10f64.powf(x / 10.0)
}

fn sorted(it: impl Iterator<Item = f64>) -> Vec<f64> {
    let mut values: Vec<_> = it.collect();
    values.sort_unstable_by(f64::total_cmp);
    values
}

// Callers validate frame counts before computing quantiles. The reference
// uses an ordinary median but a *lower order statistic* for p25/p75/p90.
pub(super) fn median(it: impl Iterator<Item = f64>) -> f64 {
    let values = sorted(it);
    (values[(values.len() - 1) / 2] + values[values.len() / 2]) / 2.0
}

fn iqr(it: impl Iterator<Item = f64>) -> f64 {
    let v = sorted(it);
    v[3 * (v.len() - 1) / 4] - v[(v.len() - 1) / 4]
}

type Distribution = [f64; 6];

fn entropy(p: &Distribution) -> f64 {
    -p.iter().filter(|&&v| v > 0.0).map(|v| v * v.log2()).sum::<f64>()
}

fn average(rows: &[Distribution]) -> Distribution {
    from_fn(|i| rows.iter().map(|p| p[i]).sum::<f64>() / rows.len() as f64)
}

fn divergence(rows: &[Distribution]) -> f64 {
    (entropy(&average(rows)) - rows.iter().map(entropy).sum::<f64>() / rows.len() as f64).max(0.0)
}

struct Frame {
    t: f64,
    level: f64,
    p: Distribution,
    high: f64,
    air: f64,
    channels: [f64; 14],
    samples: u32,
}

fn frames(data: &str, spatial: bool) -> Result<Vec<Frame>> {
    let mut active = Vec::new();
    for row in data.split("frame:").skip(1) {
        let t = row.split_once("pts_time:").and_then(|(_, rest)| rest.split_whitespace().next())
            .context("Missing frame time")?.parse::<f64>()?;
        ensure!(t.is_finite(), "Invalid frame time");
        let mut channels = [0.0; 14];
        let mut seen = [false; 14];
        let mut samples = None;
        for line in row.lines() {
            if spatial && let Some(value) = line.strip_prefix("lavfi.astats.Overall.Number_of_samples=") {
                ensure!(samples.is_none(), "Duplicate spatial sample count");
                // FFmpeg prints this integer using its floating-point metadata format.
                let count = value.trim().parse::<f64>().context("Invalid spatial sample count")?;
                ensure!(count.is_finite() && count > 0.0 && count <= f64::from(u32::MAX) && count.fract() == 0.0,
                    "Invalid spatial sample count");
                samples = Some(count as u32);
                continue;
            }
            let Some((key, value)) = line.strip_prefix("lavfi.astats.").and_then(|s| s.split_once(".RMS_level=")) else {
                continue;
            };
            let index = key.parse::<usize>()?;
            ensure!((1..=14).contains(&index) && !seen[index - 1], "Unexpected crossover channel");
            seen[index - 1] = true;
            let energy = power(value.trim().parse::<f64>()?);
            ensure!(energy.is_finite(), "Invalid band power");
            channels[index - 1] = energy;
        }
        ensure!(seen.iter().all(|&ok| ok), "Expected seven stereo bands");
        let samples = if spatial { samples.context("Missing spatial sample count")? } else { 1 };
        // Band 7 (> 20 kHz) is measured but deliberately outside the scale.
        let bands: Distribution = from_fn(|i| channels[2 * i] + channels[2 * i + 1]);
        let full: f64 = bands.iter().sum();
        let level = db(if spatial { full } else { full / 2.0 });
        if level <= -70.0 {
            continue;
        }
        active.push(Frame {
            t, level, channels, samples, p: bands.map(|x| x / full),
            high: db((bands[4] + bands[5]) / full), air: db(bands[5] / full),
        });
    }
    ensure!(!active.is_empty(), "No active frequency bands");
    Ok(active)
}

pub(super) fn bands(data: &str) -> Result<Spectrum> {
    let active = frames(data, false)?;
    let cut = median(active.iter().map(|x| x.level));
    let hot: Vec<_> = active.iter().filter(|x| x.level >= cut).collect();
    ensure!(hot.len() > 5, "Too few active frames");
    let mut groups: BTreeMap<i64, Vec<&Frame>> = BTreeMap::new();
    for frame in &active {
        groups.entry((frame.t / 3.0).floor() as i64).or_default().push(frame);
    }
    let mut parts = Vec::new();
    for (i, group) in groups.into_iter().filter(|(_, v)| v.len() >= 15) {
        let p: Vec<_> = group.iter().map(|v| v.p).collect();
        parts.push(Part {
            t: (i * 3) as f64, p: average(&p), texture: divergence(&p),
            high: median(group.iter().map(|x| x.high)), level: median(group.iter().map(|x| x.level)),
        });
    }
    ensure!(!parts.is_empty(), "No 3 s section with 15 active frames");
    let threshold = median(parts.iter().map(|x| x.level));
    let texture = parts.iter().min_by(|a, b| b.texture.total_cmp(&a.texture)).unwrap().t;
    let bright = parts.iter().filter(|p| p.level >= threshold).min_by(|a, b| b.high.total_cmp(&a.high)).unwrap().t;
    let bands = from_fn(|i| median(hot.iter().map(|x| db(x.p[i]))));
    let stats = Metrics::from([
        ("effectiveBands", 2f64.powf(median(hot.iter().map(|x| entropy(&x.p))))),
        ("texture", divergence(&active.iter().map(|x| x.p).collect::<Vec<_>>())),
        ("sections", divergence(&parts.iter().map(|x| x.p).collect::<Vec<_>>())),
        ("high", median(hot.iter().map(|x| x.high))),
        ("air", median(hot.iter().map(|x| x.air))),
        ("highIqr", iqr(active.iter().map(|x| x.high))),
    ]);
    Ok(Spectrum { stats, bands, bright, texture })
}

struct Part {
    t: f64,
    p: Distribution,
    texture: f64,
    high: f64,
    level: f64,
}

fn summed_spatial_energy(rows: &[&Frame]) -> [f64; 12] {
    let mut energy = [0.0; 12];
    if rows.is_empty() {
        return energy;
    }
    // RMS power is a per-sample mean. Weight shorter frames by their
    // actual sample count, in units of one average frame so the existing
    // dB floor and silence threshold stay on the same scale.
    let mean_samples = rows.iter().map(|row| f64::from(row.samples)).sum::<f64>() / rows.len() as f64;
    for row in rows {
        let weight = f64::from(row.samples) / mean_samples;
        for (sum, power) in energy.iter_mut().zip(row.channels) {
            *sum += power * weight;
        }
    }
    energy
}

fn widths(rows: &[&Frame]) -> [Option<f64>; 6] {
    let energy = summed_spatial_energy(rows);
    from_fn(|i| {
        let m = energy[2 * i];
        let s = energy[2 * i + 1];
        (m + s > 1e-14).then(|| db(s) - db(m))
    })
}

pub(super) fn spatial(data: &str) -> Result<Value> {
    let frames = frames(data, true)?;
    ensure!(frames.len() >= 10, "Insufficient mid/side frames");
    let cut = median(frames.iter().map(|x| x.level));
    let (dense, quiet): (Vec<_>, Vec<_>) = frames.iter().partition(|x| x.level >= cut);
    let high = median(dense.iter().map(|x| x.high));
    let low = (!quiet.is_empty()).then(|| median(quiet.iter().map(|x| x.high)));
    let air = median(dense.iter().map(|x| x.air));
    let peak = dense.iter().min_by(|a, b| b.high.total_cmp(&a.high)).unwrap();
    let difference = |x: &Frame| db(x.channels[9]) - db(x.channels[8]);
    let widest = dense.iter().filter(|x| x.p[4] > 0.0).min_by(|a, b| difference(b).total_cmp(&difference(a)));
    let all: Vec<_> = frames.iter().collect();
    let width = widths(&all);
    let middle: Vec<f64> = width[1..5].iter().flatten().copied().collect();
    let energy = summed_spatial_energy(&all);
    let stereo: Distribution = from_fn(|i| db(energy[2 * i] + energy[2 * i + 1]));
    let total = db(stereo.iter().map(|&v| power(v)).sum());
    Ok(json!({
        "frameCount": frames.len(), "high": high, "quietHigh": low, "highDelta": low.map(|v| high - v),
        "treblePeak": peak.t, "widestHigh": widest.map(|x| x.t), "air": air, "width": width,
        "denseWidth": widths(&dense), "quietWidth": widths(&quiet), "relative": stereo.map(|v| v - total),
        "spaceMedian": (!middle.is_empty()).then(|| median(middle.into_iter())),
    }))
}

const DESCRIPTORS: [&str; 6] = ["centroid", "spread", "rolloff", "flatness", "crest", "flux"];

struct Bin {
    level: f64,
    channels: [[f64; 6]; 2],
}

pub(super) fn descriptors(data: &str) -> Result<Metrics> {
    let mut frames = Vec::new();
    for row in data.split("frame:").skip(1) {
        let mut bin = Bin { level: f64::NAN, channels: [[f64::NAN; 6]; 2] };
        for line in row.lines() {
            if let Some(value) = line.strip_prefix("lavfi.astats.Overall.RMS_level=") {
                bin.level = value.trim().parse().unwrap_or(f64::NAN);
            } else if let Some((key, value)) = line.strip_prefix("lavfi.aspectralstats.").and_then(|s| s.split_once('=')) {
                let Some((ch, name)) = key.split_once('.') else { continue };
                let index = match ch { "1" => 0, "2" => 1, _ => continue };
                if let Some(i) = DESCRIPTORS.iter().position(|&n| n == name) {
                    bin.channels[index][i] = value.trim().parse().unwrap_or(f64::NAN);
                }
            }
        }
        if bin.level > -70.0 && bin.level.is_finite() && bin.channels.iter().flatten().all(|v| v.is_finite()) {
            let rms = power(bin.level).sqrt();
            for ch in &mut bin.channels {
                ch[5] /= rms;
            }
            frames.push(bin);
        }
    }
    ensure!(frames.len() > 10, "Missing spectral measurements");
    let cut = median(frames.iter().map(|x| x.level));
    let dense: Vec<_> = frames.iter().filter(|x| x.level >= cut).collect();
    let stereo = |a: [f64; 2]| (a[0] + a[1]) / 2.0;
    let mut stats = Metrics::new();
    for (i, name) in DESCRIPTORS.into_iter().enumerate() {
        stats.insert(name, stereo(from_fn(|ch| median(dense.iter().map(|b| b.channels[ch][i])))));
    }
    stats.insert("rollHigh", stereo(from_fn(|ch| {
        let v = sorted(dense.iter().map(|b| b.channels[ch][2]));
        v[(v.len() - 1) * 9 / 10]
    })));
    for (i, name) in [(0, "colour"), (2, "edgeChange")] {
        stats.insert(name, stereo(from_fn(|ch| iqr(frames.iter().map(|b| b.channels[ch][i])))));
    }
    Ok(stats)
}

#[cfg(test)]
mod tests;
