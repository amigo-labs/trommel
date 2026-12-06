//! Sample playback with fractional positions, loops and reverse playback.

use std::sync::Arc;

use super::Sample;
use crate::math::semitones_to_ratio;

/// Resampling interpolation quality.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Interpolation {
    /// Linear interpolation (fast, fine for most material).
    #[default]
    Linear,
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
            Some((start, end)) if self.position >= end => {
                let len = end - start;
                self.position = start + (self.position - end) % len;
            }
            _ => {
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

    #[inline]
    fn read(&self, position: f64) -> (f32, f32) {
        let index = position as usize;
        let frac = (position - index as f64) as f32;
        let mut next = index + 1;
        if let Some((start, end)) = self.loop_region
            && next as f64 >= end
        {
            next = start as usize;
        }
        let (l0, r0) = self.frame_at(index);
        if frac == 0.0 {
            return (l0, r0);
        }
        let (l1, r1) = self.frame_at(next);
        (l0 + (l1 - l0) * frac, r0 + (r1 - r0) * frac)
    }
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
        let mut p = SamplePlayer::new(ramp(3, 50), 100, PlayerConfig::default());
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
    fn process_adds_with_gain() {
        let mut p = SamplePlayer::new(ramp(2, 100), 100, PlayerConfig::default());
        let mut buf = [1.0f32; 6];
        assert_eq!(p.process(&mut buf, (0.5, 2.0)), 2);
        assert_eq!(buf, [1.0, 1.0, 1.5, 3.0, 1.0, 1.0]);
    }
}
