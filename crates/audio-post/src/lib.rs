//! Processing for finished tracks: mastering to a reference track, noise
//! reduction, the Spectral Lifter chain, vocal naturalising, and a quality
//! check. It works on decoded stereo, whatever engine made the song, so every
//! studio built on this workspace gets the same tools.
//!
//! Every stage is plain DSP on the processor, deterministic for the same input
//! and settings.

pub mod denoise;
pub mod dither;
pub mod encode;
pub mod harmony;
pub mod lifter;
pub mod loudness;
pub mod mastering;
pub mod naturalize;
pub mod quality;
pub mod reback;

mod convolve;
pub mod limiter;
mod lowess;
pub mod resample;
mod spline;
mod stft;

/// Decoded stereo audio.
#[derive(Debug, Clone)]
pub struct Stereo {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub rate: u32,
}

impl Stereo {
    pub fn new(left: Vec<f32>, right: Vec<f32>, rate: u32) -> Self {
        let frames = left.len().min(right.len());
        let (mut left, mut right) = (left, right);
        left.truncate(frames);
        right.truncate(frames);
        Self { left, right, rate }
    }

    pub fn frames(&self) -> usize {
        self.left.len()
    }

    pub fn peak(&self) -> f32 {
        self.left.iter().chain(&self.right).fold(0.0f32, |peak, sample| peak.max(sample.abs()))
    }

    /// The same audio at another sample rate.
    pub fn resampled(&self, rate: u32) -> anyhow::Result<Stereo> {
        if rate == self.rate {
            return Ok(self.clone());
        }
        let (left, right) = resample::stereo(&self.left, &self.right, self.rate, rate)?;
        Ok(Stereo::new(left, right, rate))
    }

    /// Scales the whole track down when it would clip.
    pub fn keep_below(&mut self, ceiling: f32) {
        if !ceiling.is_finite() || ceiling < 0.0 { return; }
        let peak = self.peak();
        if peak > ceiling {
            let gain = f64::from(ceiling) / f64::from(peak);
            self.left.iter_mut().chain(self.right.iter_mut()).for_each(|sample| {
                *sample = ((f64::from(*sample) * gain) as f32).clamp(-ceiling, ceiling);
            });
        }
    }
}
