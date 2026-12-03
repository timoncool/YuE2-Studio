/// One process remembers only a fingerprint of the last credential rejected by
/// OpenRouter cover generation. The caller holds its cover-request lock until
/// the provider answers, so another automatic job cannot race the refusal.
#[derive(Default)]
pub(super) struct CoverRetry {
    rejected: Option<KeyFingerprint>,
}

pub(super) type KeyFingerprint = [u8; 32];

impl CoverRetry {
    pub(super) fn allows_automatic(&self, key: &KeyFingerprint) -> bool {
        self.rejected.as_ref() != Some(key)
    }

    /// A successful draw confirms a deliberate Retry worked. Other failures
    /// leave the decision unchanged, including network, rate-limit and 5xx errors.
    pub(super) fn record(&mut self, key: KeyFingerprint, status: Option<u16>) {
        match status {
            Some(200..=299) => self.rejected = None,
            Some(401 | 402) => self.rejected = Some(key),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::Mutex;

    const FIRST_KEY: KeyFingerprint = [1; 32];
    const NEW_KEY: KeyFingerprint = [2; 32];

    struct FakeProvider {
        retry: CoverRetry,
        statuses: VecDeque<Option<u16>>,
        songs: Vec<&'static str>,
    }

    impl FakeProvider {
        fn new(statuses: &[Option<u16>]) -> Self {
            Self {
                retry: CoverRetry::default(),
                statuses: statuses.iter().copied().collect(),
                songs: Vec::new(),
            }
        }

        fn draw(&mut self, song: &'static str, key: KeyFingerprint, automatic: bool) -> bool {
            if automatic && !self.retry.allows_automatic(&key) {
                return false;
            }
            self.songs.push(song);
            self.retry.record(key, self.statuses.pop_front().unwrap());
            true
        }
    }

    #[test]
    fn two_songs_share_the_first_key_or_credit_refusal() {
        for status in [401, 402] {
            let mut provider = FakeProvider::new(&[Some(status)]);
            assert!(provider.draw("first", FIRST_KEY, true));
            assert!(!provider.draw("second", FIRST_KEY, true));
            assert_eq!(provider.songs, ["first"]);
        }
    }

    #[test]
    fn parallel_auto_draws_consider_the_answer_before_the_next_attempt() {
        for status in [401, 402] {
            let provider = Mutex::new(FakeProvider::new(&[Some(status)]));
            std::thread::scope(|scope| {
                let first = scope.spawn(|| provider.lock().unwrap().draw("first", FIRST_KEY, true));
                let second =
                    scope.spawn(|| provider.lock().unwrap().draw("second", FIRST_KEY, true));
                assert_ne!(first.join().unwrap(), second.join().unwrap());
            });
            assert_eq!(provider.into_inner().unwrap().songs.len(), 1);
        }
    }

    #[test]
    fn another_song_can_try_after_a_temporary_failure() {
        for status in [None, Some(429), Some(500), Some(503)] {
            let mut provider = FakeProvider::new(&[status, Some(200)]);
            assert!(provider.draw("first", FIRST_KEY, true));
            assert!(provider.draw("second", FIRST_KEY, true));
        }
    }

    #[test]
    fn manual_retry_after_topping_up_reopens_automatic_draws() {
        let mut provider = FakeProvider::new(&[Some(402), Some(503), Some(200), Some(200)]);
        assert!(provider.draw("first", FIRST_KEY, true));
        assert!(provider.draw("retry", FIRST_KEY, false));
        assert!(!provider.draw("second", FIRST_KEY, true));
        assert!(provider.draw("retry", FIRST_KEY, false));
        assert!(provider.draw("third", FIRST_KEY, true));
    }

    #[test]
    fn a_replacement_key_can_draw_without_resetting_the_provider() {
        let mut provider = FakeProvider::new(&[Some(401), Some(200)]);
        assert!(provider.draw("first", FIRST_KEY, true));
        assert!(!provider.draw("second", FIRST_KEY, true));
        assert!(provider.draw("second", NEW_KEY, true));
    }
}
