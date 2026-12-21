//! Processing a finished track: noise reduction, the Spectral Lifter, vocal
//! naturalising, the experimental harmoniser, the user's own VST3 plugins, a
//! remix of the stems and mastering to a reference, in that order.
//!
//! The stages read the track's own file, or a single stem of it, and a remix
//! puts the stems back together afterwards. That is the arrangement the
//! harmoniser needs: shifted copies of one voice under the rest, rather than
//! shifted copies of everything at once.
//!
//! A run never touches the track. It leaves a preview beside the library, to be
//! heard against the original and then kept as a version or thrown away; a kept
//! version plays in place of the original, which stays on disk and can be
//! chosen again at any time.

use std::ops::Range;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{bail, ensure, Context, Result};
use audio_post::{denoise, harmony, lifter, mastering, naturalize, Stereo};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub(crate) mod master;

/// Which of a song's own audio the stages run on.
///
/// This is the choice that decides whether a stage can work at all. The
/// harmoniser is the plain case: on `Mix` it shifts every instrument at once
/// and shifts the voice's formants with them, which is why the stems exist.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The track's stored file: everything at once.
    #[default]
    Mix,
    /// One stem of a separated track, by name. Only what the stages touch
    /// changes, and only this stem is what the remix puts back.
    Stem(String),
}

impl Source {
    /// The stem's name, when the stages were given one.
    pub fn stem(&self) -> Option<&str> {
        match self {
            Self::Mix => None,
            Self::Stem(name) => Some(name),
        }
    }
}

/// Putting the stems back together after the stages: the processed audio
/// stands in for the stem it came from, the others keep their level.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RemixSettings {
    /// One level per stem, 0 to 2. A stem left out keeps its own level of 1,
    /// which makes an untouched remix come back as the mix it came from.
    pub levels: BTreeMap<String, f32>,
    /// Stereo pan per stem, from hard left (-1) to hard right (1). Omitted stems stay centred.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub pans: BTreeMap<String, f32>,
    /// Hold the sum under the peak. On by default, because a stack that
    /// clips throws away the headroom the stage above it worked for.
    pub limit: bool,
}

impl Default for RemixSettings {
    fn default() -> Self {
        Self { levels: BTreeMap::new(), pans: BTreeMap::new(), limit: true }
    }
}

/// What to do to a track. A stage left out is skipped.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProcessRequest {
    /// Which audio the stages read: the whole track, or one of its stems.
    #[serde(default)]
    pub source: Source,
    #[serde(default)]
    pub denoise: Option<denoise::DenoiseSettings>,
    #[serde(default)]
    pub lifter: Option<lifter::LifterSettings>,
    #[serde(default)]
    pub naturalize: Option<naturalize::NaturalizeSettings>,
    /// Experimental: pitch-shifted copies of the track under the lead, so the
    /// voices share its timing exactly. Sustained material only.
    #[serde(default)]
    pub harmonize: Option<harmony::HarmonizeSettings>,
    /// VST3 plugins, run in order before mastering.
    #[serde(default)]
    pub vst: Option<Vec<crate::vst::VstSlot>>,
    /// Sum the stems back together once the stages have run. Needs a stem as
    /// the source: remixing a whole mix would double it.
    #[serde(default)]
    pub remix: Option<RemixSettings>,
    #[serde(default)]
    pub master: Option<MasterSource>,
    #[serde(default)]
    pub normalize: Option<NormalizeSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<ProcessRegion>,
}

/// A half-open interval in the source recording, in seconds.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ProcessRegion {
    pub start_seconds: f64,
    pub end_seconds: f64,
}

impl ProcessRegion {
    pub fn validate(self) -> Result<()> {
        ensure!(
            self.start_seconds.is_finite() && self.end_seconds.is_finite()
                && self.start_seconds >= 0.0 && self.end_seconds > self.start_seconds,
            "Choose a non-empty processing range with a nonnegative start and an end after it."
        );
        Ok(())
    }

    fn frames(self, rate: u32, count: usize) -> Result<Range<usize>> {
        self.validate()?;
        let start = (self.start_seconds * f64::from(rate)).round() as usize;
        let end = (self.end_seconds * f64::from(rate)).round() as usize;
        ensure!(start < end && end <= count, "The selected range must fit within the source audio.");
        Ok(start..end)
    }
}

/// Peak normalisation: the level all but `peak_clip` samples per million stay
/// under becomes full scale, and those few are clipped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct NormalizeSettings {
    #[serde(default = "default_peak_clip")]
    pub peak_clip: u32,
}

fn default_peak_clip() -> u32 {
    10
}

/// The reference a track is mastered to: another song of the library, or a
/// file uploaded for the purpose.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MasterSource {
    Song { song_id: String },
    Upload { upload_id: String },
}

impl ProcessRequest {
    pub(super) fn validate_mix_scope(&self) -> Result<()> {
        ensure!(self.region.is_none() || self.remix.is_none(),
            "Choose either a processing range or a stem remix; they cannot be used together.");
        Ok(())
    }

    pub fn stages(&self) -> Vec<&'static str> {
        let mut stages = Vec::new();
        if self.denoise.is_some() {
            stages.push("denoise");
        }
        if self.lifter.is_some() {
            stages.push("lifter");
        }
        if self.naturalize.is_some() {
            stages.push("naturalize");
        }
        // a registration of "none" would do nothing, so it is not a stage
        if self.harmonize.as_ref().is_some_and(|settings| {
            settings.preset.eq_ignore_ascii_case("custom") || !settings.voices().is_ok_and(|voices| voices.is_empty())
        }) {
            stages.push("harmonize");
        }
        if self.vst.as_ref().is_some_and(|chain| chain.iter().any(|slot| slot.enabled)) {
            stages.push("vst");
        }
        if self.remix.is_some() {
            stages.push("remix");
        }
        if self.master.is_some() {
            stages.push("master");
        }
        if self.normalize.is_some() {
            stages.push("normalize");
        }
        stages
    }
}

/// The run in progress or the last one, as the interface polls it.
#[derive(Debug, Clone, Serialize)]
pub struct ProcessRun {
    /// Tells a finishing worker whether its run is still the current one.
    pub id: String,
    pub song_id: String,
    pub stages: Vec<&'static str>,
    /// The stage working now, once started.
    pub stage: Option<&'static str>,
    pub done: bool,
    pub error: Option<String>,
    /// The preview's file name inside the processing folder, when ready.
    #[serde(skip)]
    pub preview: Option<String>,
    pub preview_ready: bool,
    pub request: ProcessRequest,
}

impl ProcessRun {
    /// The files only this run owns: its preview and an uploaded reference.
    pub fn leftovers(&self, media: &Path) -> Vec<PathBuf> {
        let mut files: Vec<PathBuf> = self.preview.iter().filter_map(|name| workspace_file(media, name)).collect();
        if let Some(MasterSource::Upload { upload_id }) = &self.request.master {
            files.extend(workspace_file(media, upload_id));
        }
        files
    }
}

/// Empties the workspace: previews and references live for one sitting.
pub fn clear_workspace(media: &Path) {
    let Ok(entries) = std::fs::read_dir(workspace(media)) else { return };
    for entry in entries.flatten() {
        if entry.path().is_file() {
            if let Err(error) = std::fs::remove_file(entry.path()) {
                eprintln!("[ERROR] processing: remove {}: {error}", entry.path().display());
            }
        }
    }
}

/// Where previews and uploaded references wait, inside the media folder.
pub fn workspace(media: &Path) -> PathBuf {
    media.join("processing")
}

/// A name that is a plain file of the workspace, never a path out of it.
pub fn workspace_file(media: &Path, name: &str) -> Option<PathBuf> {
    if name.is_empty() || name.contains(['/', '\\', ':']) || name.starts_with('.') {
        return None;
    }
    let path = workspace(media).join(name);
    path.is_file().then_some(path)
}

/// The audio a run works on: the file the stages read, and the stems it may
/// be put back into. The library resolves both, so this module never has to
/// know what a song is.
#[derive(Debug, Clone)]
pub struct RunSource {
    /// The file the stages read: the track's own, or one of its stems.
    pub path: PathBuf,
    /// Which stem `path` is, when the stages were given one.
    pub stem: Option<String>,
    /// Every stem of the track on disk, in the separator's order.
    pub stems: Vec<(String, PathBuf)>,
}

impl RunSource {
    pub(super) fn validate_remix_stems(&self) -> Result<&str> {
        let stem = self.stem.as_deref()
            .context("the stages must run on one stem: a remix of a whole mix would double it")?;
        ensure!(!self.stems.is_empty(), "this track has no stems to put back together; separate it first");
        let mut names = std::collections::HashSet::new();
        for (name, _) in &self.stems {
            ensure!(crate::separation::known_stems().contains(&name.as_str()), "unknown stem {name}");
            ensure!(names.insert(name.as_str()), "duplicate stem {name}");
        }
        ensure!(names.contains(stem), "The source stem is missing.");
        ensure!(
            crate::separation::STEM_FAMILIES.iter().any(|family| names.iter().all(|name| family.contains(name))),
            "Cannot remix stems from different separators."
        );
        Ok(stem)
    }
}

/// Sums the stems back together: the processed audio in place of the stem it
/// came from, the rest at their own levels, and the whole under the peak.
///
/// An untouched remix is the mix the stems were separated from, which is what
/// makes the levels worth trusting: a stem turned down is heard as turned down.
pub fn remix(source: &RunSource, processed: &Stereo, settings: &RemixSettings) -> Result<Stereo> {
    let stem = source.validate_remix_stems()?;
    ensure!(settings.levels.values().all(|level| (0.0..=2.0).contains(level)), "Stem levels must be between zero and two.");
    for (name, pan) in &settings.pans {
        ensure!(source.stems.iter().any(|(active, _)| active == name), "Cannot pan inactive stem {name}.");
        ensure!(pan.is_finite() && (-1.0..=1.0).contains(pan), "Pan for {name} must be between -1 and 1.");
    }
    let mut parts = Vec::with_capacity(source.stems.len());
    for (name, path) in &source.stems {
        let level = settings.levels.get(name).copied().unwrap_or(1.0);
        let pan = settings.pans.get(name).copied().unwrap_or(0.0);
        let audio = if name == stem { processed.clone() } else { crate::audio_pcm::decode_stereo(path)? };
        parts.push((audio, level, pan));
    }

    // The separator writes one rate for all of its stems; anything else is
    // brought up to it rather than letting the sum play at two speeds.
    let rate = parts.iter().map(|(audio, ..)| audio.rate).max().unwrap_or(processed.rate);
    for (audio, ..) in &mut parts {
        if audio.rate != rate {
            *audio = audio.resampled(rate)?;
        }
    }
    let frames = parts.iter().map(|(audio, ..)| audio.frames()).max().unwrap_or(0);
    let (mut left, mut right) = (vec![0.0; frames], vec![0.0; frames]);
    for (audio, level, pan) in parts {
        // StereoPannerNode folds the opposite channel into the nearer one.
        // cos(pi/2) in floating point would leak audio at hard pan.
        let (cross, direct) = if pan.abs() == 1.0 {
            (1.0, 0.0)
        } else {
            (pan.abs() * std::f32::consts::FRAC_PI_2).sin_cos()
        };
        // a stem a fraction of a frame longer would otherwise clip its tail
        for (index, (&l, &r)) in audio.left.iter().zip(&audio.right).enumerate() {
            let (l, r) = if pan < 0.0 {
                (l + r * cross, r * direct)
            } else if pan > 0.0 {
                (l * direct, r + l * cross)
            } else {
                (l, r)
            };
            left[index] += l * level;
            right[index] += r * level;
        }
    }

    let mut mixed = Stereo::new(left, right, rate);
    if settings.limit {
        mixed.keep_below(0.99);
    }
    Ok(mixed)
}

/// Renders a complete preview while processing either a selection or the whole track.
pub fn render_preview(
    source: &RunSource,
    preview: &Path,
    reference: Option<&Path>,
    request: &ProcessRequest,
    vst: Option<&crate::vst::VstHost>,
    on_stage: impl Fn(&'static str),
) -> Result<()> {
    request.validate_mix_scope()?;
    if request.remix.is_some() {
        source.validate_remix_stems()?;
    }
    if let Some(region) = request.region {
        let (mut planes, rate) = crate::audio_pcm::decode_channels(&source.path)?;
        ensure!((1..=2).contains(&planes.len()), "Range processing requires a mono or stereo recording.");
        let frames = region.frames(rate, planes[0].len())?;
        ensure!(planes.iter().all(|channel| channel.len() == planes[0].len()), "Source channels have different lengths.");
        let left = planes[0][frames.clone()].to_vec();
        let right = planes.get(1).map_or_else(|| left.clone(), |plane| plane[frames.clone()].to_vec());
        let edited = run_stages(Stereo::new(left, right, rate), source, reference, request, vst, on_stage)?;
        ensure!(
            edited.rate == rate && edited.frames() == frames.len() && edited.right.len() == frames.len(),
            "An effect changed the sample rate or duration of the selected audio."
        );
        if planes.len() == 1 {
            let mono: Vec<_> = edited.left.iter().zip(&edited.right)
                .map(|(left, right)| 0.5 * left + 0.5 * right).collect();
            splice(&mut planes[0], &mono, frames, rate);
        } else {
            splice(&mut planes[0], &edited.left, frames.clone(), rate);
            splice(&mut planes[1], &edited.right, frames, rate);
        }
        crate::audio_pcm::write_wav_planes_f32(preview, rate, &planes)?;
    } else {
        let audio = crate::audio_pcm::decode_stereo(&source.path)?;
        let audio = run_stages(audio, source, reference, request, vst, on_stage)?;
        std::fs::write(preview, audio_post::encode::flac(&audio)?)
            .with_context(|| format!("write {}", preview.display()))?;
    }
    Ok(())
}

fn splice(plane: &mut [f32], edited: &[f32], range: Range<usize>, rate: u32) {
    // The fades are inside the edit. The preceding and following samples are never written.
    let fade = (rate as usize / 200).min((range.len() - 1) / 2);
    let last = range.len() - 1;
    let fade_in = range.start > 0;
    let fade_out = range.end < plane.len();
    for (index, (source, &sample)) in plane[range].iter_mut().zip(edited).enumerate() {
        let distance = if fade_in && index < fade {
            index
        } else if fade_out && last - index < fade {
            last - index
        } else {
            fade
        };
        if distance == fade {
            *source = sample;
        } else if distance > 0 {
            let wet = distance as f32 / fade as f32;
            *source = *source * (1.0 - wet) + sample * wet;
        }
    }
}

fn run_stages(
    mut audio: Stereo,
    source: &RunSource,
    reference: Option<&Path>,
    request: &ProcessRequest,
    vst: Option<&crate::vst::VstHost>,
    on_stage: impl Fn(&'static str),
) -> Result<Stereo> {
    if request.stages().is_empty() {
        bail!("choose at least one kind of processing");
    }
    if let Some(settings) = &request.denoise {
        on_stage("denoise");
        audio = denoise::denoise(&audio, settings);
    }
    if let Some(settings) = &request.lifter {
        on_stage("lifter");
        audio = lifter::lift(&audio, settings);
    }
    if let Some(settings) = &request.naturalize {
        on_stage("naturalize");
        audio = naturalize::naturalize(&audio, settings);
    }
    if let Some(settings) = &request.harmonize {
        on_stage("harmonize");
        audio = settings.apply(&audio).with_context(|| "harmonise the track")?;
    }
    if let Some(chain) = request.vst.as_ref().filter(|chain| chain.iter().any(|slot| slot.enabled)) {
        on_stage("vst");
        let host = vst.context("the VST host is not installed")?;
        let work = source.path.parent().context("the track has no folder")?.join("processing");
        audio = host.process(&audio, chain, &work)?;
    }
    if let Some(settings) = &request.remix {
        on_stage("remix");
        audio = remix(source, &audio, settings).context("put the stems back together")?;
    }
    if request.master.is_some() {
        on_stage("master");
        let reference = reference.context("mastering needs a reference track")?;
        let reference = crate::audio_pcm::decode_stereo(reference)?;
        audio = mastering::master(&audio, &reference, &mastering::MasteringConfig::default())?;
    }
    if let Some(settings) = &request.normalize {
        on_stage("normalize");
        audio_post::encode::normalize_peak(&mut audio, settings.peak_clip);
    }
    Ok(audio)
}

/// The processing settings a kept version records, for showing and repeating.
pub fn settings_record(request: &ProcessRequest, reference_title: Option<&str>) -> Value {
    let mut value = serde_json::to_value(request).unwrap_or(Value::Null);
    if let (Some(title), Some(object)) = (reference_title, value.as_object_mut()) {
        object.insert("reference_title".into(), Value::String(title.to_string()));
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stem_remix_accepts_each_family_and_shared_subsets() {
        for names in crate::separation::STEM_FAMILIES.into_iter().chain([&["vocals"][..], &["bass", "piano"]]) {
            let source = RunSource {
                path: PathBuf::from("source.wav"),
                stem: Some(names[0].into()),
                stems: names.iter().map(|name| (name.to_string(), PathBuf::from(format!("{name}.wav")))).collect(),
            };
            assert_eq!(source.validate_remix_stems().unwrap(), names[0]);
        }
    }

    #[test]
    fn stem_remix_rejects_incompatible_duplicate_and_unknown_parts_before_reading() {
        let root = tempfile::tempdir().unwrap();
        let preview = root.path().join("preview.wav");
        let processed = Stereo::new(vec![0.1], vec![0.1], 44_100);
        for (first, second, problem) in [
            ("instrumental", "drums", "different separators"),
            ("other", "ac_guitar", "different separators"),
            ("vocals", "vocals", "duplicate stem"),
            ("vocals", "unknown", "unknown stem"),
        ] {
            let source = RunSource {
                path: root.path().join("missing.wav"),
                stem: Some(first.into()),
                stems: vec![(first.into(), root.path().join("missing.wav")), (second.into(), root.path().join("rest.wav"))],
            };
            let request = ProcessRequest {
                source: Source::Stem(first.into()), remix: Some(Default::default()), ..Default::default()
            };
            let error = remix(&source, &processed, &RemixSettings::default()).unwrap_err();
            assert!(error.to_string().contains(problem), "{error}");
            let error = render_preview(&source, &preview, None, &request, None, |_| panic!()).unwrap_err();
            assert!(error.to_string().contains(problem), "{error}");
            assert!(!preview.exists());
        }
    }

    #[test]
    fn stem_processing_without_remix_leaves_unrelated_parts_alone() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("ac_guitar.wav");
        crate::separation::write_wav_stereo(&path, &[0.25; 2048]).unwrap();
        let other = root.path().join("other.wav");
        std::fs::write(&other, b"untouched").unwrap();
        let source = RunSource {
            path: path.clone(),
            stem: Some("ac_guitar".into()),
            stems: vec![("ac_guitar".into(), path), ("other".into(), other.clone())],
        };
        let request = ProcessRequest {
            source: Source::Stem("ac_guitar".into()),
            normalize: Some(NormalizeSettings { peak_clip: 0 }),
            ..Default::default()
        };
        render_preview(&source, &root.path().join("preview.flac"), None, &request, None, |_| {}).unwrap();
        assert_eq!(std::fs::read(other).unwrap(), b"untouched");
    }

    #[test]
    fn region_and_remix_are_refused_before_the_source_is_read_or_a_preview_is_written() {
        let root = tempfile::tempdir().unwrap();
        let preview = root.path().join("preview.wav");
        let source = RunSource {
            path: root.path().join("missing-vocals.wav"),
            stem: Some("vocals".into()),
            stems: vec![],
        };
        let request = ProcessRequest {
            remix: Some(RemixSettings::default()),
            region: Some(ProcessRegion { start_seconds: 0.25, end_seconds: 0.75 }),
            ..Default::default()
        };
        let error = render_preview(&source, &preview, None, &request, None, |_| {
            panic!("the rejected request must not start any effects");
        }).unwrap_err();
        assert_eq!(error.to_string(), "Choose either a processing range or a stem remix; they cannot be used together.");
        assert!(!preview.exists());
        assert!(ProcessRequest { region: None, ..request.clone() }.validate_mix_scope().is_ok());
        assert!(ProcessRequest { remix: None, ..request }.validate_mix_scope().is_ok());
    }

    #[test]
    fn region_preview_preserves_decoded_samples_outside_and_keeps_channel_count() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("source.wav");
        let preview = root.path().join("preview.wav");
        let rate = 8_000;
        for channel_count in [1, 2] {
            let mut planes = vec![vec![0.125; rate as usize]];
            if channel_count == 2 {
                planes.push(vec![-0.25; rate as usize]);
            }
            crate::audio_pcm::write_wav_planes_f32(&source, rate, &planes).unwrap();
            let request = ProcessRequest {
                normalize: Some(NormalizeSettings { peak_clip: 0 }),
                region: Some(ProcessRegion { start_seconds: 0.25, end_seconds: 0.75 }),
                ..Default::default()
            };
            render_preview(&RunSource { path:source.clone(),stem:None,stems:vec![] }, &preview, None, &request, None, |_| {}).unwrap();
            let (actual, actual_rate) = crate::audio_pcm::decode_channels(&preview).unwrap();
            assert_eq!(actual_rate, rate);
            assert_eq!(actual.len(), channel_count);
            for (original, edited) in planes.iter().zip(&actual) {
                assert_eq!(edited.len(), original.len());
                assert_eq!(&edited[..2_000], &original[..2_000]);
                assert_eq!(&edited[6_000..], &original[6_000..]);
                assert_eq!(edited[2_000], original[2_000]);
                assert_eq!(edited[5_999], original[5_999]);
                assert_ne!(edited[4_000], original[4_000]);
            }
        }
        let bad = ProcessRegion { start_seconds: 0.75, end_seconds: 1.25 };
        assert!(bad.frames(rate, rate as usize).is_err());
    }

    #[test]
    fn stages_follow_the_request_in_processing_order() {
        let request = ProcessRequest {
            master: Some(MasterSource::Song { song_id: "x".into() }),
            denoise: Some(Default::default()),
            ..Default::default()
        };
        assert_eq!(request.stages(), vec!["denoise", "master"]);
        let parsed: ProcessRequest =
            serde_json::from_value(serde_json::json!({"lifter": {"shimmer_reduction_db": 3.0}, "master": {"type": "upload", "upload_id": "u"}})).unwrap();
        assert_eq!(parsed.stages(), vec!["lifter", "master"]);
        assert_eq!(parsed.lifter.unwrap().shimmer_reduction_db, 3.0);
    }

    /// The harmoniser arrives as one more stage: named registrations resolve, an
/// empty one is not a stage, and an unknown name is refused rather than
/// silently ignored.
#[test]
    fn the_harmoniser_is_a_stage_that_refuses_what_it_cannot_do() {
        let named: ProcessRequest =
            serde_json::from_value(serde_json::json!({ "harmonize": { "preset": "mixture" } })).unwrap();
        assert_eq!(named.stages(), vec!["harmonize"]);
        assert_eq!(named.harmonize.as_ref().expect("stage").preset, "mixture");

        let empty: ProcessRequest =
            serde_json::from_value(serde_json::json!({ "harmonize": { "preset": "none" } })).unwrap();
        assert!(empty.stages().is_empty(), "preset none would do nothing");

        let custom: ProcessRequest = serde_json::from_value(serde_json::json!({
            "harmonize": { "preset": "custom", "voices": [{ "semitones": 7.0, "gain": 0.5 }] }
        }))
        .unwrap();
        assert_eq!(custom.stages(), vec!["harmonize"]);

        let broken = harmony::HarmonizeSettings { preset: "barbershop".into(), ..Default::default() };
        assert!(broken.voices().is_err(), "an unknown registration must be refused");
        let bare = harmony::HarmonizeSettings { preset: "custom".into(), ..Default::default() };
        assert!(bare.voices().is_err(), "custom without voices must be refused");
    }

/// The remix is the stage that makes the rest worth doing: an untouched one
/// has to come back as the mix the stems were separated from, and a level set
/// has to be heard as that level.
#[test]
    fn an_untouched_stem_remix_gives_the_mix_back_and_levels_are_heard() {
        let dir = std::env::temp_dir().join(format!("remix-{}", uuid::Uuid::now_v7().simple()));
        std::fs::create_dir_all(&dir).expect("temp folder");
        let tone = |hz: f32, frames: usize| {
            (0..frames)
                .map(|frame| (frame as f32 * 2.0 * std::f32::consts::PI * hz / 48_000.0).sin() * 0.2)
                .collect::<Vec<f32>>()
        };
        // two stems of the same length, so the sum has something to be
        let vocals = dir.join("song-vocals.wav");
        let other = dir.join("song-other.wav");
        crate::audio_pcm::write_wav24(&vocals, &Stereo::new(tone(220.0, 4_800), tone(220.0, 4_800), 48_000)).expect("vocals");
        crate::audio_pcm::write_wav24(&other, &Stereo::new(tone(110.0, 4_800), tone(110.0, 4_800), 48_000)).expect("other");
        let source = RunSource {
            path: vocals.clone(),
            stem: Some("vocals".into()),
            stems: vec![("vocals".into(), vocals), ("other".into(), other)],
        };
        let processed = crate::audio_pcm::decode_stereo(&source.path).expect("read");
        let rest = crate::audio_pcm::decode_stereo(&source.stems[1].1).expect("read other");

        // untouched: the two stems come back as their sum, length and rate kept
        let settings = RemixSettings::default();
        let mixed = remix(&source, &processed, &settings).expect("remix");
        assert_eq!(mixed.frames(), 4_800, "the length of the stems is kept");
        assert_eq!(mixed.rate, 48_000);
        let expected = processed.left.iter().zip(&rest.left).map(|(v, o)| v + o);
        let worst = mixed.left.iter().zip(expected).map(|(m, want)| (m - want).abs()).fold(0.0f32, f32::max);
        assert!(worst < 1e-4, "the other stem has to be in there too, worst difference {worst}");

        // a stem turned down is heard as turned down, and a muted one is gone
        let mut levels = BTreeMap::new();
        levels.insert("other".to_string(), 0.0);
        let quiet = remix(&source, &processed, &RemixSettings { levels, limit: true, ..Default::default() }).expect("remix");
        let worst = quiet.left.iter().zip(&processed.left).map(|(m, v)| (m - v).abs()).fold(0.0f32, f32::max);
        assert!(worst < 1e-4, "only the processed stem is left, worst difference {worst}");

        let slow = Stereo::new(processed.left.clone(), processed.right.clone(), 24_000);
        let longer = remix(&source, &slow, &settings).expect("resample before allocating the mix");
        assert_eq!(longer.rate, 48_000);
        assert_eq!(longer.frames(), 9_600);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn stereo_pan_folds_both_processed_and_disk_stems_before_limiting() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("other.wav");
        crate::audio_pcm::write_wav_f32(&other, &Stereo::new(vec![0.125], vec![-0.25], 48_000)).unwrap();
        let source = RunSource {
            path: dir.path().join("vocals.wav"),
            stem: Some("vocals".into()),
            stems: vec![("vocals".into(), dir.path().join("vocals.wav")), ("other".into(), other)],
        };
        let processed = Stereo::new(vec![0.5], vec![0.25], 48_000);
        let legacy = serde_json::json!({"levels": {"vocals": 0.5, "other": 2.0}, "limit": false});
        let mut settings: RemixSettings = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(&settings).unwrap(), legacy);
        let mix = |settings: &RemixSettings| {
            let audio = remix(&source, &processed, settings).unwrap();
            (audio.left[0], audio.right[0])
        };
        assert_eq!(mix(&settings), (0.5, -0.375));
        for (pan, expected) in [
            (0.0, (0.5, -0.375)),
            (-1.0, (0.125, 0.0)),
            (1.0, (0.0, 0.125)),
        ] {
            settings.pans = BTreeMap::from([("vocals".into(), pan), ("other".into(), pan)]);
            assert_eq!(mix(&settings), expected);
        }

        let k = std::f32::consts::FRAC_1_SQRT_2;
        for (pan, left, right) in [
            (-0.5, 0.25 + 0.375 * k, -0.5 + 0.375 * k),
            (0.5, 0.25 - 0.25 * k, 0.125 - 0.25 * k),
        ] {
            settings.pans = BTreeMap::from([("vocals".into(), pan), ("other".into(), -pan)]);
            let (l, r) = mix(&settings);
            assert!((l - left).abs() < 1e-6 && (r - right).abs() < 1e-6, "pan {pan}: {l}, {r}");
        }

        settings.levels.insert("vocals".into(), 2.0);
        settings.pans = BTreeMap::from([("vocals".into(), -1.0), ("other".into(), 1.0)]);
        assert_eq!(mix(&settings), (1.5, -0.25));
        settings.limit = true;
        let (left, right) = mix(&settings);
        assert!((left - 0.99).abs() < 1e-6);
        assert!((right + 0.165).abs() < 1e-6);
    }

    #[test]
    fn remix_rejects_invalid_pan_values_and_absent_stems() {
        let source = RunSource {
            path: PathBuf::from("vocals.wav"),
            stem: Some("vocals".into()),
            stems: vec![("vocals".into(), PathBuf::from("vocals.wav"))],
        };
        let processed = Stereo::new(vec![0.5], vec![0.25], 48_000);
        for (name, pan) in [
            ("vocals", f32::NAN),
            ("vocals", f32::INFINITY),
            ("vocals", f32::NEG_INFINITY),
            ("vocals", -1.01),
            ("vocals", 1.01),
            ("unknown", 0.0),
            ("bass", 0.5),
        ] {
            let settings = RemixSettings {
                pans: BTreeMap::from([(name.into(), pan)]),
                ..Default::default()
            };
            let error = remix(&source, &processed, &settings).unwrap_err();
            assert!(error.to_string().contains(name), "{error}");
        }
    }

#[test]
    fn a_remix_of_a_whole_mix_is_refused_rather_than_doubled() {
        let source = RunSource { path: PathBuf::from("mix.wav"), stem: None, stems: vec![("other".into(), PathBuf::from("o.wav"))] };
        let audio = Stereo::new(vec![0.1; 10], vec![0.1; 10], 48_000);
        let problem = remix(&source, &audio, &RemixSettings::default()).expect_err("a mix cannot be put back together");
        assert!(problem.to_string().contains("one stem"), "said why: {problem}");
    }

#[test]
    fn a_remix_needs_stems_on_disk() {
        let source = RunSource { path: PathBuf::from("v.wav"), stem: Some("vocals".into()), stems: Vec::new() };
        let audio = Stereo::new(vec![0.1; 10], vec![0.1; 10], 48_000);
        let problem = remix(&source, &audio, &RemixSettings::default()).expect_err("nothing to sum");
        assert!(problem.to_string().contains("no stems"), "said why: {problem}");
    }

#[test]
    fn a_vst_chain_runs_before_mastering_only_with_a_plugin_on() {
        let chain = |enabled| serde_json::json!([{ "path": "C:/x.vst3", "name": "X", "enabled": enabled }]);
        let on: ProcessRequest = serde_json::from_value(serde_json::json!({ "vst": chain(true), "master": { "type": "upload", "upload_id": "u" } })).unwrap();
        assert_eq!(on.stages(), vec!["vst", "master"]);
        let level: ProcessRequest = serde_json::from_value(serde_json::json!({ "denoise": {}, "normalize": {} })).unwrap();
        assert_eq!(level.stages(), vec!["denoise", "normalize"]);
        assert_eq!(level.normalize, Some(NormalizeSettings { peak_clip: 10 }));
        let off: ProcessRequest = serde_json::from_value(serde_json::json!({ "vst": chain(false) })).unwrap();
        assert!(off.stages().is_empty());
    }

    #[test]
    fn workspace_names_cannot_leave_the_folder() {
        let media = std::env::temp_dir();
        assert!(workspace_file(&media, "../library.sqlite").is_none());
        assert!(workspace_file(&media, "a\\b.wav").is_none());
        assert!(workspace_file(&media, "").is_none());
    }
}
