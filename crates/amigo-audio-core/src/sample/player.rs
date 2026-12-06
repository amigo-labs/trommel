//! Sample playback with fractional positions, loops and reverse playback.

use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::Sample;
use crate::math::{cosf, semitones_to_ratio, sinf};

/// Resampling interpolation quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Interpolation {
    /// Linear interpolation (fastest).
    Linear,
    /// 4-point cubic Hermite (default for realtime).
    #[default]
    Hermite,
    /// 16-tap windowed sinc (highest quality, for pre-rendering).
    Sinc,
}

/// Half the number of sinc taps.
const SINC_HALF: usize = 8;
/// Fractional positions in the sinc table.
const SINC_PHASES: usize = 256;

/// Blackman-windowed sinc table, `SINC_PHASES + 1` rows of `2 * SINC_HALF`
/// taps. Built with `libm`, so identical on every platform.
fn sinc_table() -> &'static [[f32; 2 * SINC_HALF]] {
    use std::sync::OnceLock;
    static TABLE: OnceLock<Vec<[f32; 2 * SINC_HALF]>> = OnceLock::new();
    TABLE.get_or_init(|| {
        let pi = core::f32::consts::PI;
        (0..=SINC_PHASES)
            .map(|p| {
                let frac = p as f32 / SINC_PHASES as f32;
                let mut row = [0.0f32; 2 * SINC_HALF];
                let mut sum = 0.0;
                for (t, tap) in row.iter_mut().enumerate() {
                    // Tap t covers source index (i - SINC_HALF + 1 + t).
                    let x = t as f32 - (SINC_HALF as f32 - 1.0) - frac;
                    let sinc = if x == 0.0 {
                        1.0
                    } else {
                        sinf(pi * x) / (pi * x)
                    };
                    let n = (x + SINC_HALF as f32) / (2.0 * SINC_HALF as f32);
                    let window = 0.42 - 0.5 * cosf(2.0 * pi * n) + 0.08 * cosf(4.0 * pi * n);
                    *tap = sinc * window;
                    sum += *tap;
                }
                for tap in &mut row {
                    *tap /= sum;
                }
                row
            })
            .collect()
    })
}

/// Playback configuration of a [`SamplePlayer`].
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct PlayerConfig {
    /// Start offset in seconds (relative to the playback direction).
    pub start_offset: f64,
    /// Loop region in seconds of the *source file* (`start < end`).
    pub loop_region: Option<(f64, f64)>,
    /// Play the sample backwards.
    pub reverse: bool,
    /// Pitch offset in semitones (`0` = original speed).
    pub semitones: f64,
    /// Interpolation quality.
    pub interpolation: Interpolation,
}

/// Plays one [`Sample`] at an arbitrary rate.
///
/// Positions are tracked in source frames along the *logical* timeline: for
/// reverse playback the logical timeline is the mirrored sample, so start
/// offset and loop handling work identically in both directions.
#[derive(Debug, Clone)]
pub struct SamplePlayer {
    sample: Arc<Sample>,
    position: f64,
    base_step: f64,
    step: f64,
    loop_region: Option<(f64, f64)>,
    reverse: bool,
    finished: bool,
    interpolation: Interpolation,
}

impl SamplePlayer {
    /// Creates a player that renders at `output_rate`.
    pub fn new(sample: Arc<Sample>, output_rate: u32, config: PlayerConfig) -> Self {
        let frames = sample.frames() as f64;
        let sr = f64::from(sample.sample_rate());
        let base_step = sr / f64::from(output_rate);
        let loop_region = config.loop_region.and_then(|(s, e)| {
            let (s, e) = ((s * sr).clamp(0.0, frames), (e * sr).clamp(0.0, frames));
            let (s, e) = if config.reverse {
                (frames - e, frames - s)
            } else {
                (s, e)
            };
            (e - s >= 1.0).then_some((s, e))
        });
        let mut player = Self {
            position: (config.start_offset.max(0.0) * sr).min(frames),
            finished: sample.frames() == 0,
            sample,
            base_step,
            step: base_step,
            loop_region,
            reverse: config.reverse,
            interpolation: config.interpolation,
        };
        player.set_semitones(config.semitones);
        player
    }

    /// Changes the pitch offset in semitones.
    pub fn set_semitones(&mut self, semitones: f64) {
        self.step = self.base_step * semitones_to_ratio(semitones);
    }

    /// Whether playback reached the end (never true while looping).
    pub fn is_finished(&self) -> bool {
        self.finished
    }

    /// Current logical position in source frames.
    pub fn position(&self) -> f64 {
        self.position
    }

    /// Renders the next output frame, or `None` once finished.
    #[inline]
    pub fn next_frame(&mut self) -> Option<(f32, f32)> {
        if self.finished {
            return None;
        }
        let frame = self.read(self.position);
        self.position += self.step;
        match self.loop_region {
            Some((start, end)) => {
                if self.position >= end {
                    let len = end - start;
                    self.position = start + (self.position - end) % len;
                }
            }
            None => {
                if self.position > (self.sample.frames() - 1) as f64 {
                    self.finished = true;
                }
            }
        }
        Some(frame)
    }

    /// Adds rendered frames into an interleaved stereo buffer, scaled by
    /// `(left, right)` gains. Returns the number of frames rendered.
    pub fn process(&mut self, output: &mut [f32], gains: (f32, f32)) -> usize {
        let mut rendered = 0;
        for out in output.as_chunks_mut::<2>().0 {
            let Some((l, r)) = self.next_frame() else {
                break;
            };
            out[0] += l * gains.0;
            out[1] += r * gains.1;
            rendered += 1;
        }
        rendered
    }

    #[inline]
    fn frame_at(&self, logical: usize) -> (f32, f32) {
        let frames = self.sample.frames();
        if logical >= frames {
            return (0.0, 0.0);
        }
        let physical = if self.reverse {
            frames - 1 - logical
        } else {
            logical
        };
        self.sample.stereo_at(physical)
    }

    /// Logical index wrapped into the loop region (if any).
    #[inline]
    fn wrap(&self, index: isize) -> isize {
        match self.loop_region {
            Some((start, end)) if index as f64 >= end => {
                let (start, end) = (start as isize, end as isize);
                start + (index - start).rem_euclid((end - start).max(1))
            }
            _ => index,
        }
    }

    #[inline]
    fn tap(&self, index: isize) -> (f32, f32) {
        let index = self.wrap(index);
        if index < 0 {
            (0.0, 0.0)
        } else {
            self.frame_at(index as usize)
        }
    }

    #[inline]
    fn read(&self, position: f64) -> (f32, f32) {
        let index = position as isize;
        let frac = (position - index as f64) as f32;
        if frac == 0.0 {
            return self.tap(index);
        }
        match self.interpolation {
            Interpolation::Linear => {
                let (l0, r0) = self.tap(index);
                let (l1, r1) = self.tap(index + 1);
                (l0 + (l1 - l0) * frac, r0 + (r1 - r0) * frac)
            }
            Interpolation::Hermite => {
                let (lm, rm) = self.tap(index - 1);
                let (l0, r0) = self.tap(index);
                let (l1, r1) = self.tap(index + 1);
                let (l2, r2) = self.tap(index + 2);
                (hermite(lm, l0, l1, l2, frac), hermite(rm, r0, r1, r2, frac))
            }
            Interpolation::Sinc => {
                let table = sinc_table();
                let pos = frac * SINC_PHASES as f32;
                let p = (pos as usize).min(SINC_PHASES - 1);
                let blend = pos - p as f32;
                let (row_a, row_b) = (&table[p], &table[p + 1]);
                let first = index - SINC_HALF as isize + 1;
                let (mut l, mut r) = (0.0f32, 0.0f32);
                for t in 0..2 * SINC_HALF {
                    let w = row_a[t] + (row_b[t] - row_a[t]) * blend;
                    let (sl, sr) = self.tap(first + t as isize);
                    l += sl * w;
                    r += sr * w;
                }
                (l, r)
            }
        }
    }
}

/// 4-point, 3rd-order Hermite interpolation.
#[inline]
fn hermite(xm1: f32, x0: f32, x1: f32, x2: f32, t: f32) -> f32 {
    let c = (x1 - xm1) * 0.5;
    let v = x0 - x1;
    let w = c + v;
    let a = w + v + (x2 - x0) * 0.5;
    let b = w + a;
    ((a * t - b) * t + c) * t + x0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(frames: usize, rate: u32) -> Arc<Sample> {
        Arc::new(Sample::mono((0..frames).map(|i| i as f32).collect(), rate).unwrap())
    }

    fn collect(p: &mut SamplePlayer, max: usize) -> Vec<f32> {
        let mut v = Vec::new();
        while let Some((l, _)) = p.next_frame() {
            v.push(l);
            if v.len() >= max {
                break;
            }
        }
        v
    }

    #[test]
    fn plays_through_at_unity() {
        let mut p = SamplePlayer::new(ramp(4, 100), 100, PlayerConfig::default());
        assert_eq!(collect(&mut p, 100), vec![0.0, 1.0, 2.0, 3.0]);
        assert!(p.is_finished());
    }

    #[test]
    fn resamples_to_output_rate() {
        // Source at 50 Hz played at 100 Hz output: half steps.
        let cfg = PlayerConfig {
            interpolation: Interpolation::Linear,
            ..Default::default()
        };
        let mut p = SamplePlayer::new(ramp(3, 50), 100, cfg);
        assert_eq!(collect(&mut p, 100), vec![0.0, 0.5, 1.0, 1.5, 2.0]);
    }

    #[test]
    fn octave_up_skips_frames() {
        let cfg = PlayerConfig {
            semitones: 12.0,
            ..Default::default()
        };
        let mut p = SamplePlayer::new(ramp(6, 100), 100, cfg);
        assert_eq!(collect(&mut p, 100), vec![0.0, 2.0, 4.0]);
    }

    #[test]
    fn reverse_and_offset() {
        let cfg = PlayerConfig {
            reverse: true,
            start_offset: 0.01,
            ..Default::default()
        };
        let mut p = SamplePlayer::new(ramp(4, 100), 100, cfg);
        assert_eq!(collect(&mut p, 100), vec![2.0, 1.0, 0.0]);
    }

    #[test]
    fn loops_forever() {
        let cfg = PlayerConfig {
            loop_region: Some((0.01, 0.03)),
            ..Default::default()
        };
        let mut p = SamplePlayer::new(ramp(4, 100), 100, cfg);
        assert_eq!(collect(&mut p, 7), vec![0.0, 1.0, 2.0, 1.0, 2.0, 1.0, 2.0]);
        assert!(!p.is_finished());
    }

    #[test]
    fn interpolators_agree_on_smooth_signals() {
        let sine: Vec<f32> = (0..2_000).map(|i| sinf(i as f32 * 0.05)).collect();
        let sample = Arc::new(Sample::mono(sine, 1_000).unwrap());
        for interpolation in [
            Interpolation::Linear,
            Interpolation::Hermite,
            Interpolation::Sinc,
        ] {
            let cfg = PlayerConfig {
                semitones: 7.0,
                interpolation,
                ..Default::default()
            };
            let mut p = SamplePlayer::new(sample.clone(), 1_000, cfg);
            let ratio = semitones_to_ratio(7.0);
            for n in 0..1_000 {
                let (l, _) = p.next_frame().unwrap();
                let expected = sinf((n as f64 * ratio * 0.05) as f32);
                if n > 20 {
                    let tol = if interpolation == Interpolation::Linear {
                        1e-3
                    } else {
                        1e-4
                    };
                    assert!(
                        (l - expected).abs() < tol,
                        "{interpolation:?} {n}: {l} vs {expected}"
                    );
                }
            }
        }
    }

    #[test]
    fn sinc_table_rows_are_normalised() {
        for row in sinc_table() {
            assert!((row.iter().sum::<f32>() - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn pitched_loops_never_finish() {
        // Regression: positions between the last frame and the loop end
        // used to end the loop for non-integer playback rates.
        for semitones in [-12.0, 5.0, 7.3, 11.0] {
            let cfg = PlayerConfig {
                loop_region: Some((0.0, 0.1)),
                semitones,
                ..Default::default()
            };
            let mut p = SamplePlayer::new(ramp(10, 100), 100, cfg);
            for _ in 0..10_000 {
                assert!(p.next_frame().is_some(), "{semitones}");
            }
        }
    }

    #[test]
    fn process_adds_with_gain() {
        let mut p = SamplePlayer::new(ramp(2, 100), 100, PlayerConfig::default());
        let mut buf = [1.0f32; 6];
        assert_eq!(p.process(&mut buf, (0.5, 2.0)), 2);
        assert_eq!(buf, [1.0, 1.0, 1.5, 3.0, 1.0, 1.0]);
    }
}
