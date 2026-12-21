use anyhow::{Context, Result};
use std::path::Path;
use tokenizers::{EncodeOptions, Tokenizer, TruncationParams};

const TOKEN_COUNT: usize = 256;

pub(super) struct Sa3Tokenizer {
    tokenizer: Tokenizer,
    pad: u32,
}

impl Sa3Tokenizer {
    pub(super) fn load(models: &Path) -> Result<Self> {
        let path = models.join("onnx/sa3/tokenizer.json");
        let tokenizer = tokenizers::from_file(&path)
            .map_err(anyhow::Error::msg)
            .with_context(|| format!("Read HOT-Step SA3 tokenizer at {}", path.display()))?;
        let pad = tokenizer
            .token_to_id("<pad>")
            .context("HOT-Step SA3 tokenizer has no <pad> token")?;
        Ok(Self { tokenizer, pad })
    }

    pub(super) fn encode(&self, prompt: &str) -> Result<(Vec<u32>, usize)> {
        let options = EncodeOptions::default()
            .without_padding()
            .with_truncation(TruncationParams::new(TOKEN_COUNT));
        let encodings = self
            .tokenizer
            .encode(prompt, &options)
            .wait()
            .map_err(anyhow::Error::msg)
            .context("Encode HOT-Step SA3 prompt")?;
        let [encoding] = encodings.as_slice() else {
            anyhow::bail!("HOT-Step SA3 expected one encoding, got {}", encodings.len());
        };
        let ids = encoding.ids();
        let count = ids.len();
        anyhow::ensure!(count > 0, "HOT-Step SA3 requires a nonempty prompt");
        anyhow::ensure!(
            count <= TOKEN_COUNT,
            "HOT-Step SA3 returned {count} tokens, expected at most {TOKEN_COUNT}"
        );
        let mut tokens = ids.to_vec();
        tokens.resize(TOKEN_COUNT, self.pad);
        Ok((tokens, count))
    }
}

pub(super) fn encode(models: &Path, prompt: &str) -> Result<(String, usize)> {
    let (ids, count) = Sa3Tokenizer::load(models)?.encode(prompt)?;
    Ok((
        ids.iter().map(u32::to_string).collect::<Vec<_>>().join(","),
        count,
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn reports_missing_tokenizer_path() {
        let models = tempfile::tempdir().unwrap();
        let error = super::encode(models.path(), "piano").unwrap_err();
        let path = models.path().join("onnx/sa3/tokenizer.json");
        assert_eq!(
            error.to_string(),
            format!("Read HOT-Step SA3 tokenizer at {}", path.display())
        );
    }

    #[test]
    #[ignore = "requires the SHA-pinned SA3 Medium generation pack"]
    fn matches_the_stock_hotstep_client() {
        let models = std::env::var_os("HOTSTEP_SA3_TEST_MODELS").expect("HOTSTEP_SA3_TEST_MODELS");
        let (csv, count) = super::encode(
            std::path::Path::new(&models),
            "Instrumental pop, clean piano and drums with a steady beat.",
        )
        .unwrap();
        let ids = csv
            .split(',')
            .map(|id| id.parse::<u32>().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(count, 12);
        assert_eq!(ids.len(), 256);
        assert_eq!(
            &ids[..count],
            &[
                156535, 2463, 235269, 3903, 16748, 578, 38260, 675, 476, 22358, 10270, 235265
            ]
        );
        assert!(ids[count..].iter().all(|id| *id == 0));
    }

    #[test]
    #[ignore = "requires the SHA-pinned SA3 Medium generation pack"]
    fn preserves_unicode_and_whitespace_and_truncates_long_prompts() {
        let models = std::env::var_os("HOTSTEP_SA3_TEST_MODELS").expect("HOTSTEP_SA3_TEST_MODELS");
        let tokenizer = super::Sa3Tokenizer::load(std::path::Path::new(&models)).unwrap();
        let (ids, count) = tokenizer.encode("Ночной поезд, 7/8 — 笛 🎵").unwrap();
        assert_eq!(count, 13);
        assert_eq!(ids.len(), 256);
        assert_eq!(
            &ids[..count],
            &[
                19962, 29366, 120414, 235269, 235248, 235324, 235283, 235321, 2062, 235248, 240732,
                235248, 240985
            ]
        );
        assert!(ids[count..].iter().all(|id| *id == 0));

        assert!(tokenizer.encode("").is_err());
        let (ids, count) = tokenizer.encode("  ").unwrap();
        assert_eq!(count, 1);
        assert_eq!(ids.len(), 256);
        assert_eq!(ids[0], 139);
        assert!(ids[count..].iter().all(|id| *id == 0));

        let prompt = ["piano"; 300].join(" ");
        let (ids, count) = tokenizer.encode(&prompt).unwrap();
        assert_eq!(count, 256);
        assert_eq!(ids.len(), 256);
        assert_eq!(ids[0], 84505);
        assert!(ids[1..].iter().all(|id| *id == 16748));
    }
}
