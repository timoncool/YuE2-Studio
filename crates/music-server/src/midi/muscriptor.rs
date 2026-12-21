use std::path::Path;

use serde::{de::Error, Deserialize, Deserializer, Serialize};
use serde_json::value::RawValue;
use serde_json::{json, Value};

use super::Size;

const INSTRUMENTS: &[&str] = &[
    "acoustic_piano", "electric_piano", "chromatic_percussion", "organ",
    "acoustic_guitar", "clean_electric_guitar", "distorted_electric_guitar",
    "acoustic_bass", "electric_bass", "violin", "viola", "cello", "contrabass",
    "orchestral_harp", "timpani", "string_ensemble", "synth_strings", "voice",
    "orchestra_hit", "trumpet", "trombone", "tuba", "french_horn", "brass_section",
    "soprano_and_alto_sax", "tenor_sax", "baritone_sax", "oboe", "english_horn",
    "bassoon", "clarinet", "flutes", "synth_lead", "synth_pad", "drums",
];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MuscriptorOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instruments: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub batch_size: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_beams: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prelude_forcing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub do_sample: Option<bool>,
    #[serde(default, deserialize_with = "decoder_number", skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f64>,
    #[serde(default, deserialize_with = "decoder_number", skip_serializing_if = "Option::is_none")]
    pub guidance_scale: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub seed: Option<i64>,
}

// Preserve the literal until we can distinguish 0e-400 from 1e-400.
fn decoder_number<'de, D: Deserializer<'de>>(input: D) -> Result<Option<f64>, D::Error> {
    let Some(raw) = Option::<Box<RawValue>>::deserialize(input)? else { return Ok(None) };
    let value: f64 = serde_json::from_str(raw.get()).map_err(D::Error::custom)?;
    if value == 0.0 && raw.get().bytes().take_while(|b| !matches!(b, b'e' | b'E')).any(|b| matches!(b, b'1'..=b'9')) {
        return Err(D::Error::custom("MuScriptor number too small"));
    }
    Ok(Some(value))
}

// The decoder parses these values as float, not a JSON double.
fn fits_decoder(value: f64) -> bool {
    let decoded = value as f32;
    decoded.is_finite() && (value == 0.0 || decoded != 0.0)
}

impl MuscriptorOptions {
    pub(crate) fn from_request<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Self>, D::Error> {
        let Some(raw) = Option::<Box<RawValue>>::deserialize(input)? else { return Ok(None) };
        // Derived struct deserializers also accept arrays in declaration order.
        if !raw.get().starts_with('{') {
            return Err(D::Error::custom("muscriptor must be an object"));
        }
        serde_json::from_str(raw.get()).map(Some).map_err(D::Error::custom)
    }

    pub(crate) fn for_size(options: Option<Self>, size: &Size) -> Result<Option<Self>, String> {
        let Some(options) = options.filter(|options| options != &Self::default()) else {
            return Ok(None);
        };
        if !size.every_instrument() {
            return Err(format!("MuScriptor options do not apply to MIDI model {}", size.id));
        }
        if let Some(instruments) = &options.instruments {
            for (index, name) in instruments.iter().enumerate() {
                if !INSTRUMENTS.contains(&name.as_str()) {
                    return Err(format!("unknown MuScriptor instrument: {name}"));
                }
                if instruments[..index].contains(name) {
                    return Err(format!("duplicate MuScriptor instrument: {name}"));
                }
            }
        }

        // Use the decoder defaults to check combinations, not to fill in the request or history.
        let batch_size = options.batch_size.unwrap_or(1);
        let num_beams = options.num_beams.unwrap_or(1);
        let temperature = options.temperature.unwrap_or(1.0);
        let guidance_scale = options.guidance_scale.unwrap_or(1.0);
        if options.max_tokens.unwrap_or(2000) <= 0 || batch_size <= 0 || num_beams <= 0 {
            return Err("MuScriptor max_tokens, batch_size and num_beams must be positive".into());
        }
        if !fits_decoder(temperature) || temperature < 0.0 {
            return Err("MuScriptor temperature must be finite and non-negative".into());
        }
        if !fits_decoder(guidance_scale) {
            return Err("MuScriptor guidance_scale must be finite".into());
        }
        if batch_size > 1 && options.prelude_forcing.unwrap_or(true) {
            return Err("MuScriptor batch_size > 1 requires prelude_forcing=false".into());
        }
        if num_beams > 1 && (batch_size != 1 || options.do_sample.unwrap_or(false) || guidance_scale != 1.0) {
            return Err("MuScriptor num_beams > 1 requires batch_size=1, do_sample=false and guidance_scale=1".into());
        }
        Ok(Some(options))
    }

    pub(crate) fn request(audio: &Path, options: Option<&Self>) -> Value {
        let mut request = json!({ "audio": audio });
        if let Some(options) = options {
            let mut fields = json!(options);
            if let Some(instruments) = &options.instruments {
                fields["instruments"] = Value::String(instruments.join(","));
            }
            request["options"] = fields;
        }
        request
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::midi::{size, Sidecar};
    use crate::MidiRequest;

    fn options_for(model: &str, fields: Value) -> Result<Option<MuscriptorOptions>, String> {
        let options = serde_json::from_value(fields).unwrap();
        MuscriptorOptions::for_size(Some(options), size(model).unwrap())
    }

    #[test]
    fn absent_or_empty_options_keep_the_audio_only_request() {
        let input: MidiRequest = serde_json::from_value(json!({"path": "track.wav"})).unwrap();
        for model in ["small", "medium", "large", "vocal"] {
            let absent = MuscriptorOptions::for_size(input.muscriptor.clone(), size(model).unwrap()).unwrap();
            let empty = options_for(model, json!({})).unwrap();
            assert_eq!(absent, None);
            assert_eq!(empty, None);
            assert_eq!(MuscriptorOptions::request(Path::new("track.wav"), empty.as_ref()), json!({"audio": "track.wav"}));
        }
        assert!(options_for("vocal", json!({"do_sample": false})).is_err());
    }

    #[test]
    fn only_the_engine_gets_comma_separated_instruments() {
        let fields = json!({
            "instruments": ["drums", "acoustic_piano", "voice"],
            "max_tokens": 1500, "batch_size": 2, "num_beams": 1,
            "prelude_forcing": false, "do_sample": true,
            "temperature": 0.0, "guidance_scale": -0.5, "seed": 0
        });
        let input: MidiRequest = serde_json::from_value(json!({"song_ids": ["a", "b"], "muscriptor": fields})).unwrap();
        let options = MuscriptorOptions::for_size(input.muscriptor, size("medium").unwrap()).unwrap();
        let request = MuscriptorOptions::request(Path::new("input.wav"), options.as_ref());
        assert_eq!(request, json!({"audio": "input.wav", "options": {
            "instruments": "drums,acoustic_piano,voice",
            "max_tokens": 1500, "batch_size": 2, "num_beams": 1,
            "prelude_forcing": false, "do_sample": true,
            "temperature": 0.0, "guidance_scale": -0.5, "seed": 0
        }}));
        let sidecar = Sidecar {
            size: "medium".into(), muscriptor: options, bpm: None, made_at: "123".into(),
            instruments: vec!["drums".into()], notes: vec![], revision: None,
        };
        let saved = json!(sidecar);
        assert_eq!(saved["muscriptor"], fields);
        assert_eq!(saved["instruments"], json!(["drums"]));
        assert_eq!(serde_json::from_value::<Sidecar>(saved).unwrap().muscriptor, sidecar.muscriptor);
    }

    #[test]
    fn omitted_defaults_are_not_sent_but_explicit_defaults_are() {
        let audio = Path::new("song.wav");
        let beams = options_for("large", json!({"num_beams": 3})).unwrap();
        assert_eq!(MuscriptorOptions::request(audio, beams.as_ref()), json!({"audio": "song.wav", "options": {"num_beams": 3}}));
        let explicit = options_for("small", json!({
            "instruments": [], "prelude_forcing": true, "do_sample": false, "seed": -7
        })).unwrap();
        assert_eq!(MuscriptorOptions::request(audio, explicit.as_ref()), json!({"audio": "song.wav", "options": {
            "instruments": "", "prelude_forcing": true, "do_sample": false, "seed": -7
        }}));
    }

    #[test]
    fn preserves_large_signed_seeds_and_rejects_out_of_range_decoder_floats() {
        for seed in [-9_007_199_254_740_991_i64, 9_007_199_254_740_991] {
            let options = options_for("small", json!({"seed": seed})).unwrap();
            let request = MuscriptorOptions::request(Path::new("song.wav"), options.as_ref());
            assert_eq!(request["options"]["seed"], seed);
        }
        for value in [1e40, 1e-60] {
            assert!(options_for("small", json!({"temperature": value})).is_err());
            assert!(options_for("small", json!({"guidance_scale": value})).is_err());
        }
    }

    #[test]
    fn invalid_instruments_numbers_and_decoder_combinations_are_rejected() {
        assert!(options_for("small", json!({"instruments": INSTRUMENTS})).is_ok());
        for fields in [
            json!({"instruments": ["vocals"]}),
            json!({"instruments": ["drums,voice"]}),
            json!({"instruments": ["drums", "voice", "drums"]}),
            json!({"max_tokens": 0}),
            json!({"batch_size": -1}),
            json!({"num_beams": 0}),
            json!({"temperature": -0.1}),
            json!({"batch_size": 2}),
            json!({"batch_size": 2, "prelude_forcing": true}),
            json!({"num_beams": 2, "batch_size": 2, "prelude_forcing": false}),
            json!({"num_beams": 2, "do_sample": true}),
            json!({"num_beams": 2, "guidance_scale": 0.0}),
        ] {
            assert!(options_for("medium", fields.clone()).is_err(), "{fields}");
        }
        for options in [
            MuscriptorOptions { temperature: Some(f64::NAN), ..Default::default() },
            MuscriptorOptions { guidance_scale: Some(f64::INFINITY), ..Default::default() },
        ] {
            assert!(MuscriptorOptions::for_size(Some(options), size("small").unwrap()).is_err());
        }
    }

    #[test]
    fn rejects_positional_options_and_underflow_before_float_conversion() {
        for input in [
            r#"{"muscriptor":[["drums"],100,1,1,true,false,1,1,7]}"#,
            r#"{"muscriptor":{"temperature":-1e-400}}"#,
            r#"{"muscriptor":{"guidance_scale":1e-400}}"#,
        ] {
            assert!(serde_json::from_str::<MidiRequest>(input).is_err(), "{input}");
        }
        let req: MidiRequest = serde_json::from_str(r#"{"muscriptor":{"temperature":0.00e-400}}"#).unwrap();
        assert_eq!(req.muscriptor.unwrap().temperature, Some(0.0));
        assert!(serde_json::from_str::<MidiRequest>(r#"{"muscriptor":null}"#).unwrap().muscriptor.is_none());
    }

    #[test]
    fn request_rejects_unknown_options_and_wrong_types() {
        for fields in [
            json!({"output_format": "text"}),
            json!({"instruments": "voice"}),
            json!({"prelude_forcing": 1}),
            json!({"do_sample": "false"}),
            json!({"max_tokens": 2147483648_i64}),
            json!({"batch_size": 1.5}),
            json!({"seed": 0.25}),
        ] {
            assert!(serde_json::from_value::<MidiRequest>(json!({"muscriptor": fields})).is_err(), "{fields}");
        }
    }

    #[test]
    fn old_and_edited_sidecars_have_no_muscriptor_settings() {
        for model in ["medium", "edited"] {
            let saved = json!({"size": model, "made_at": "123", "instruments": [], "notes": []});
            let sidecar: Sidecar = serde_json::from_value(saved).unwrap();
            assert!(sidecar.muscriptor.is_none());
            assert!(json!(sidecar).get("muscriptor").is_none());
        }
    }
}
