use super::HeardNote;
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

#[derive(Default, Clone, PartialEq, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct FlashMeta {
    pub language: String,
    pub bpm: Option<u32>,
    pub keyscale: String,
    pub timesignature: String,
    pub abc: String,
}

impl FlashMeta {
    pub(super) fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    pub(super) fn validate(&self) -> Result<()> {
        if self.bpm == Some(0) {
            bail!("flash_meta.bpm must be positive");
        }
        for (field, value, limit) in [
            ("language", &self.language, 16),
            ("keyscale", &self.keyscale, 40),
            ("timesignature", &self.timesignature, 12),
            ("abc", &self.abc, 65_536),
        ] {
            if value.len() > limit {
                bail!("flash_meta.{field} exceeds {limit} bytes");
            }
            if value.chars().any(|c| c.is_control() && !(field == "abc" && matches!(c, '\r' | '\n' | '\t'))) {
                bail!("flash_meta.{field} contains a control character");
            }
            let lower = value.to_ascii_lowercase();
            if lower.contains("<|") || lower.contains("<abc>") || lower.contains("</abc>") {
                bail!("flash_meta.{field} contains a reserved marker");
            }
        }
        if !self.language.is_empty()
            && (!(2..=3).contains(&self.language.len()) || !self.language.bytes().all(|b| b.is_ascii_alphabetic()))
        {
            bail!("flash_meta.language must be an ISO language code");
        }
        Ok(())
    }

    pub(super) fn update(&mut self, replacement: Option<Self>, heard: Option<&HeardNote>) -> Result<()> {
        if let Some(meta) = replacement {
            meta.validate()?;
            *self = meta;
        } else if self.bpm.is_none() {
            self.bpm = heard.map(|note| note.bpm).filter(|&bpm| bpm != 0);
        }
        Ok(())
    }
}
