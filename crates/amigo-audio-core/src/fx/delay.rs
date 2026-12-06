use super::{AudioEffect, DelayTime, mix};
use crate::Result;

/// Longest supported delay time.
pub const MAX_DELAY_SECS: f32 = 4.0;

/// Stereo feedback delay with optional ping-pong.
#[derive(Debug, Clone)]
pub struct Delay {
    time: DelayTime,
    bpm: f32,
    target_frames: f32,
    current_frames: f32,
    feedback: f32,
    mix: f32,
    ping_pong: bool,
    sample_rate: u32,
    buffers: [Vec<f32>; 2],
    write: usize,
}

impl Delay {
    /// Creates the effect (allocates the delay lines).
    pub fn new(
        time: DelayTime,
        feedback: f32,
        mix: f32,
        ping_pong: bool,
        sample_rate: u32,
        bpm: f32,
    ) -> Result<Self> {
        let len = (MAX_DELAY_SECS * sample_rate as f32) as usize + 2;
        let mut d = Self {
            time,
            bpm,
            target_frames: 0.0,
            current_frames: 0.0,
            feedback,
            mix,
            ping_pong,
            sample_rate,
            buffers: [vec![0.0; len], vec![0.0; len]],
            write: 0,
        };
        d.retime()?;
        d.current_frames = d.target_frames;
        Ok(d)
    }

    fn retime(&mut self) -> Result<()> {
        let secs = self.time.seconds(self.bpm)?.clamp(0.0, MAX_DELAY_SECS);
        self.target_frames = (secs * self.sample_rate as f32).max(1.0);
        Ok(())
    }

    #[inline]
    fn read(&self, ch: usize, delay: f32) -> f32 {
        let buf = &self.buffers[ch];
        let len = buf.len();
        let pos = self.write as f32 - delay;
        let pos = if pos < 0.0 { pos + len as f32 } else { pos };
        let i = pos as usize % len;
        let frac = pos - pos.floor();
        let a = buf[i];
        let b = buf[(i + 1) % len];
        a + (b - a) * frac
    }
}

impl AudioEffect for Delay {
    fn process(&mut self, buffer: &mut [f32], _sample_rate: u32) {
        let len = self.buffers[0].len();
        let fb = self.feedback.clamp(0.0, 0.99);
        let amount = self.mix.clamp(0.0, 1.0);
        for frame in buffer.as_chunks_mut::<2>().0 {
            // Smooth time changes to avoid clicks.
            self.current_frames += (self.target_frames - self.current_frames) * 0.001;
            let d = self.current_frames;
            let out_l = self.read(0, d);
            let out_r = self.read(1, d);
            let (in_l, in_r) = (frame[0], frame[1]);
            let (w_l, w_r) = if self.ping_pong {
                ((in_l + in_r) * 0.5 + fb * out_r, fb * out_l)
            } else {
                (in_l + fb * out_l, in_r + fb * out_r)
            };
            self.buffers[0][self.write] = w_l;
            self.buffers[1][self.write] = w_r;
            self.write = (self.write + 1) % len;
            frame[0] = mix(in_l, out_l, amount);
            frame[1] = mix(in_r, out_r, amount);
        }
    }

    fn set_param(&mut self, param: &str, value: f32) {
        match param {
            "time" => {
                self.time = DelayTime::Seconds(value);
                let _ = self.retime();
            }
            "feedback" => self.feedback = value,
            "mix" => self.mix = value,
            _ => {}
        }
    }

    fn param(&self, param: &str) -> Option<f32> {
        match param {
            "time" => Some(self.target_frames / self.sample_rate as f32),
            "feedback" => Some(self.feedback),
            "mix" => Some(self.mix),
            _ => None,
        }
    }

    fn kind(&self) -> &'static str {
        "delay"
    }

    fn silent_gap_secs(&self) -> f32 {
        self.target_frames.max(self.current_frames) / self.sample_rate as f32
    }

    fn set_tempo(&mut self, bpm: f32) {
        self.bpm = bpm;
        let _ = self.retime();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fx::test_util::impulse;

    #[test]
    fn echoes_at_delay_time() {
        let mut d = Delay::new(DelayTime::Seconds(0.01), 0.5, 1.0, false, 1_000, 120.0).unwrap();
        let mut buf = impulse(40);
        d.process(&mut buf, 1_000);
        let hits: Vec<(usize, f32)> = buf
            .chunks(2)
            .enumerate()
            .filter(|(_, f)| f[0].abs() > 1e-6)
            .map(|(i, f)| (i, f[0]))
            .collect();
        assert_eq!(hits, vec![(10, 1.0), (20, 0.5), (30, 0.25)]);
    }

    #[test]
    fn ping_pong_alternates() {
        let mut d = Delay::new(DelayTime::Seconds(0.01), 0.5, 1.0, true, 1_000, 120.0).unwrap();
        let mut buf = impulse(25);
        d.process(&mut buf, 1_000);
        assert!(buf[20] > 0.0 && buf[21] == 0.0);
        assert!(buf[40] == 0.0 && buf[41] > 0.0);
    }

    #[test]
    fn beat_time_follows_tempo() {
        let mut d = Delay::new(
            DelayTime::Beats("1/4".into()),
            0.0,
            1.0,
            false,
            1_000,
            120.0,
        )
        .unwrap();
        assert_eq!(d.param("time"), Some(0.5));
        d.set_tempo(60.0);
        assert_eq!(d.param("time"), Some(1.0));
    }
}
