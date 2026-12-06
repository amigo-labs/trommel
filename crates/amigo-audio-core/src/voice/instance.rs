//! A single sounding instance of a voice.
//!
//! Signal flow per control block (32 frames):
//! `sample → velocity × amp modulation → filter → FX chain → pan`.
//! Modulators run at control rate; amplitude and pan gains are ramped
//! linearly across each block so modulation stays click-free.

use std::sync::Arc;

use super::{InstanceId, ParamBinding, ParamValue, VoiceDefinition, VoiceParams, VoiceSource};
use crate::Sample;
use crate::filter::{FilterConfig, SvfFilter};
use crate::fx::AudioEffect;
use crate::math::{exp2, pan_gains};
use crate::modulation::{AdsrEnvelope, Lfo, LfoSync, ModulationSlot, Target};
use crate::sample::{Interpolation, PlayerConfig, SamplePlayer};

/// Fade used by [`VoiceInstance::stop`] and voice stealing (seconds).
pub const STOP_FADE_SECS: f32 = 0.002;
/// Fade used by [`VoiceInstance::release`] while no amp envelope exists.
pub const RELEASE_FADE_SECS: f32 = 0.005;
/// Modulation is evaluated every this many frames.
pub const CONTROL_BLOCK: usize = 32;
/// FX tails end after this much continuous silence (seconds).
const TAIL_SILENCE_SECS: f32 = 0.05;
/// Level regarded as silence for FX tails.
const TAIL_THRESHOLD: f32 = 1e-5;
/// Hard limit for FX tails (seconds).
const MAX_TAIL_SECS: f32 = 30.0;

/// Lifecycle state of an instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstanceState {
    /// Sounding normally (also while releasing through an envelope).
    Playing,
    /// Fading out after `stop`/stealing (or `release` without envelope).
    Stopping,
    /// Silent; removed by the voice manager.
    Finished,
}

/// Where a modulator or binding writes to.
#[derive(Debug, Clone, PartialEq)]
enum Dest {
    Amp,
    Pitch,
    Cutoff,
    Resonance,
    Pan,
    Fx(usize, String),
}

impl Dest {
    fn resolve(target: &str, fx: &[Box<dyn AudioEffect>]) -> Option<Self> {
        Some(match Target::parse(target)? {
            Target::Amp => Self::Amp,
            Target::Pitch => Self::Pitch,
            Target::FilterCutoff => Self::Cutoff,
            Target::FilterResonance => Self::Resonance,
            Target::Pan => Self::Pan,
            Target::Fx { kind, param } => {
                Self::Fx(fx.iter().position(|f| f.kind() == kind)?, param)
            }
        })
    }
}

#[derive(Debug)]
enum Modulator {
    Env {
        env: AdsrEnvelope,
        amount: f32,
        dest: Dest,
    },
    Lfo {
        lfo: Lfo,
        dest: Dest,
    },
}

/// Base values derived from params and bindings (before modulation).
#[derive(Debug, Clone)]
struct Base {
    /// Semitones.
    pitch: f32,
    /// Amplitude multiplier (velocity × bindings).
    amp: f32,
    cutoff: f32,
    resonance: f32,
    pan: f32,
    /// (fx index, param, base value) for every modulated fx parameter.
    fx: Vec<(usize, String, f32)>,
}

/// One triggered voice.
#[derive(Debug)]
pub struct VoiceInstance {
    id: InstanceId,
    voice: Arc<str>,
    definition: Arc<VoiceDefinition>,
    player: SamplePlayer,
    params: VoiceParams,
    sample_rate: u32,
    filter_config: FilterConfig,
    filter: Option<SvfFilter>,
    fx: Vec<Box<dyn AudioEffect>>,
    modulators: Vec<Modulator>,
    has_amp_env: bool,
    base: Base,
    /// Gains reached at the end of the previous block (pre-FX, L, R).
    last_gains: Option<(f32, f32, f32)>,
    state: InstanceState,
    source_done: bool,
    tail_frames: u32,
    silent_frames: u32,
    fade_gain: f32,
    fade_step: f32,
    level: f32,
    scratch: [f32; CONTROL_BLOCK * 2],
    pub(crate) track: usize,
    pub(crate) order: u64,
}

/// Construction parameters shared by all instances of an engine.
#[derive(Debug, Clone, Copy)]
pub(crate) struct InstanceContext {
    pub sample_rate: u32,
    pub bpm: f32,
    pub interpolation: Interpolation,
}

impl VoiceInstance {
    /// Creates an instance. `sample` must be the sample referenced by the
    /// definition's source; the definition must be validated.
    pub(crate) fn new(
        id: InstanceId,
        voice: Arc<str>,
        definition: Arc<VoiceDefinition>,
        sample: Arc<Sample>,
        params: VoiceParams,
        ctx: InstanceContext,
    ) -> Self {
        let VoiceSource::Sample(src) = &definition.source;
        let loop_region = src.looping.then(|| {
            (
                src.loop_start.unwrap_or(0.0),
                src.loop_end.unwrap_or_else(|| sample.duration_secs()),
            )
        });
        let config = PlayerConfig {
            start_offset: src.start_offset,
            loop_region,
            reverse: src.reverse,
            semitones: 0.0,
            interpolation: ctx.interpolation,
        };
        let fx: Vec<Box<dyn AudioEffect>> = definition
            .fx
            .iter()
            .filter(|slot| !slot.bypass)
            .filter_map(|slot| slot.config.build(ctx.sample_rate, ctx.bpm).ok())
            .collect();
        let filter_config = definition.filter.unwrap_or_default();
        let filter = (!matches!(filter_config.filter_type, crate::filter::FilterType::Bypass))
            .then(|| SvfFilter::new(filter_config, ctx.sample_rate));

        let mut modulators = Vec::new();
        for (i, slot) in definition.modulation.iter().enumerate() {
            let Some(dest) = Dest::resolve(slot.target(), &fx) else {
                continue;
            };
            modulators.push(match slot {
                ModulationSlot::Envelope(e) => Modulator::Env {
                    env: AdsrEnvelope::new(e.attack, e.decay, e.sustain, e.release, e.curve),
                    amount: e.amount,
                    dest,
                },
                ModulationSlot::Lfo(l) => {
                    let rate = match l.sync {
                        LfoSync::Free => l.rate,
                        LfoSync::Tempo => Lfo::tempo_rate_hz(l.rate, ctx.bpm),
                    };
                    let seed = (id as u32) ^ ((i as u32 + 1).wrapping_mul(0x9E37_79B9));
                    Modulator::Lfo {
                        lfo: Lfo::new(l.waveform, rate, l.phase, l.amount, seed),
                        dest,
                    }
                }
            });
        }
        let has_amp_env = modulators.iter().any(|m| {
            matches!(
                m,
                Modulator::Env {
                    dest: Dest::Amp,
                    ..
                }
            )
        });

        let mut instance = Self {
            id,
            voice,
            player: SamplePlayer::new(sample, ctx.sample_rate, config),
            params,
            sample_rate: ctx.sample_rate,
            filter_config,
            filter,
            fx,
            modulators,
            has_amp_env,
            base: Base {
                pitch: 0.0,
                amp: 1.0,
                cutoff: filter_config.cutoff,
                resonance: filter_config.resonance,
                pan: 0.0,
                fx: Vec::new(),
            },
            definition,
            last_gains: None,
            state: InstanceState::Playing,
            source_done: false,
            tail_frames: 0,
            silent_frames: 0,
            fade_gain: 1.0,
            fade_step: 0.0,
            level: 0.0,
            scratch: [0.0; CONTROL_BLOCK * 2],
            track: 0,
            order: 0,
        };
        instance.apply_params();
        instance
    }

    /// Instance id.
    pub fn id(&self) -> InstanceId {
        self.id
    }

    /// Name of the voice this instance plays.
    pub fn voice(&self) -> &str {
        &self.voice
    }

    /// Current lifecycle state.
    pub fn state(&self) -> InstanceState {
        self.state
    }

    /// Current trigger parameters.
    pub fn params(&self) -> &VoiceParams {
        &self.params
    }

    /// Smoothed peak level, used for "quietest" voice stealing.
    pub fn level(&self) -> f32 {
        self.level
    }

    /// Whether the instance is still counted against the polyphony limit.
    pub fn is_active(&self) -> bool {
        self.state == InstanceState::Playing && !self.source_done
    }

    /// Note-off. With envelopes: all envelopes enter their release stage.
    /// Without an amp envelope, looping samples fade out and one-shot
    /// samples play to the end.
    pub fn release(&mut self) {
        for m in &mut self.modulators {
            if let Modulator::Env { env, .. } = m {
                env.release();
            }
        }
        if !self.has_amp_env {
            let VoiceSource::Sample(src) = &self.definition.source;
            if src.looping {
                self.fade_out(RELEASE_FADE_SECS);
            }
        }
    }

    /// Stops the instance with a short declicking fade (FX tails are cut).
    pub fn stop(&mut self) {
        self.fade_out(STOP_FADE_SECS);
    }

    /// Updates a parameter while the instance sounds.
    pub fn set_param(&mut self, name: &str, value: ParamValue) {
        match (name, value.as_number()) {
            ("pitch", Some(v)) => self.params.pitch = v,
            ("velocity", Some(v)) => self.params.velocity = v,
            ("pan", Some(v)) => self.params.pan = v,
            _ => {
                self.params.external.insert(name.to_owned(), value);
            }
        }
        self.apply_params();
    }

    /// Tempo change (beat-synced FX).
    pub fn set_tempo(&mut self, bpm: f32) {
        for fx in &mut self.fx {
            fx.set_tempo(bpm);
        }
    }

    /// Recomputes base values from params and bindings.
    fn apply_params(&mut self) {
        let VoiceSource::Sample(src) = &self.definition.source;
        let mut base = Base {
            pitch: self.params.safe_pitch() + (src.detune / 100.0) as f32,
            amp: self.params.safe_velocity(),
            cutoff: self.filter_config.cutoff,
            resonance: self.filter_config.resonance,
            pan: self.params.safe_pan(),
            fx: Vec::new(),
        };
        let mut fx_sets: Vec<(usize, String, f32)> = Vec::new();
        let definition = self.definition.clone();
        for (name, binding) in &definition.param_bindings {
            let Some(value) = self.params.external.get(name) else {
                continue;
            };
            let assignments: Vec<(&str, f32)> = match (binding, value) {
                (ParamBinding::Enum { bindings, .. }, ParamValue::Text(text)) => bindings
                    .iter()
                    .filter(|b| &b.when == text)
                    .flat_map(|b| b.set.iter().map(|(t, v)| (t.as_str(), *v)))
                    .collect(),
                (ParamBinding::Continuous { range, bindings }, ParamValue::Number(v))
                    if v.is_finite() =>
                {
                    bindings
                        .iter()
                        .map(|b| (b.target.as_str(), b.map.apply(*v, *range)))
                        .collect()
                }
                _ => Vec::new(),
            };
            for (target, v) in assignments {
                match Dest::resolve(target, &self.fx) {
                    Some(Dest::Amp) => base.amp *= v.max(0.0),
                    Some(Dest::Pitch) => base.pitch += v,
                    Some(Dest::Cutoff) => base.cutoff = v,
                    Some(Dest::Resonance) => base.resonance = v,
                    Some(Dest::Pan) => base.pan = v,
                    Some(Dest::Fx(i, p)) => fx_sets.push((i, p, v)),
                    None => {}
                }
            }
        }
        for (i, p, v) in &fx_sets {
            self.fx[*i].set_param(p, *v);
        }
        // Base values of modulated fx params.
        for m in &self.modulators {
            let dest = match m {
                Modulator::Env { dest, .. } | Modulator::Lfo { dest, .. } => dest,
            };
            if let Dest::Fx(i, p) = dest
                && !base.fx.iter().any(|(bi, bp, _)| bi == i && bp == p)
            {
                let bound = fx_sets.iter().find(|(si, sp, _)| si == i && sp == p);
                let previous = self.base.fx.iter().find(|(bi, bp, _)| bi == i && bp == p);
                let value = bound
                    .map(|b| b.2)
                    .or(previous.map(|b| b.2))
                    .or_else(|| self.fx[*i].param(p))
                    .unwrap_or(0.0);
                base.fx.push((*i, p.clone(), value));
            }
        }
        self.base = base;
    }

    fn fade_out(&mut self, secs: f32) {
        if self.state != InstanceState::Playing {
            return;
        }
        self.state = InstanceState::Stopping;
        let frames = (secs * self.sample_rate as f32).max(1.0);
        self.fade_step = self.fade_gain / frames;
    }

    /// Advances modulators by `frames` and returns
    /// `(amp multiplier, pitch semitones, cutoff, resonance, pan)` and
    /// applies fx parameter modulation.
    fn modulate(&mut self, frames: usize) -> (f32, f32, f32, f32, f32) {
        let dt = frames as f32 / self.sample_rate as f32;
        let mut amp = 1.0f32;
        let mut pitch_oct = 0.0f32;
        let mut cutoff_oct = 0.0f32;
        let mut res = 0.0f32;
        let mut pan = 0.0f32;
        let mut fx_offsets: [(usize, f32); 8] = [(usize::MAX, 0.0); 8];
        for m in &mut self.modulators {
            let (value, dest, is_env, amount) = match m {
                Modulator::Env { env, amount, dest } => (env.advance(dt), &*dest, true, *amount),
                Modulator::Lfo { lfo, dest } => (lfo.advance(dt), &*dest, false, 1.0),
            };
            match dest {
                Dest::Amp => {
                    amp *= if is_env {
                        1.0 - amount + amount * value
                    } else {
                        (1.0 + value).max(0.0)
                    }
                }
                Dest::Pitch => pitch_oct += value * amount,
                Dest::Cutoff => cutoff_oct += value * amount,
                Dest::Resonance => res += value * amount,
                Dest::Pan => pan += value * amount,
                Dest::Fx(i, p) => {
                    let slot = self
                        .base
                        .fx
                        .iter()
                        .position(|(bi, bp, _)| bi == i && bp == p)
                        .unwrap_or(usize::MAX);
                    if let Some(entry) = fx_offsets
                        .iter_mut()
                        .find(|(s, _)| *s == slot || *s == usize::MAX)
                    {
                        entry.0 = slot;
                        entry.1 += value * amount;
                    }
                }
            }
        }
        for (slot, offset) in fx_offsets {
            if let Some((i, p, base)) = self.base.fx.get(slot) {
                self.fx[*i].set_param(p, base + offset);
            }
        }
        let cutoff = self.base.cutoff * exp2(f64::from(cutoff_oct)) as f32;
        (
            amp,
            self.base.pitch + pitch_oct * 12.0,
            cutoff,
            (self.base.resonance + res).clamp(0.0, 1.0),
            (self.base.pan + pan).clamp(-1.0, 1.0),
        )
    }

    /// Whether every amp envelope has finished.
    fn amp_envelope_done(&self) -> bool {
        self.has_amp_env
            && self.modulators.iter().any(|m| {
                matches!(m, Modulator::Env { env, dest: Dest::Amp, amount } if *amount >= 1.0 && env.is_silent())
            })
    }

    /// Adds the next `output.len() / 2` frames into an interleaved stereo
    /// buffer.
    pub fn render(&mut self, output: &mut [f32]) {
        for out in output.chunks_mut(CONTROL_BLOCK * 2) {
            if self.state == InstanceState::Finished {
                return;
            }
            self.render_block(out);
        }
    }

    fn render_block(&mut self, output: &mut [f32]) {
        let frames = output.len() / 2;
        let (amp, pitch, cutoff, resonance, pan) = self.modulate(frames);
        self.player.set_semitones(f64::from(pitch));
        if let Some(filter) = &mut self.filter {
            filter.set_cutoff_and_resonance(cutoff, resonance);
        }
        let gain = self.base.amp * amp;
        let (pl, pr) = pan_gains(pan);
        let end = (gain, pl, pr);
        let start = self.last_gains.unwrap_or(end);
        self.last_gains = Some(end);

        let envelope_done = self.amp_envelope_done();

        // 1. Source × amplitude (ramped).
        let scratch = &mut self.scratch[..frames * 2];
        scratch.fill(0.0);
        if !self.source_done {
            let step = 1.0 / frames as f32;
            for (n, frame) in scratch.as_chunks_mut::<2>().0.iter_mut().enumerate() {
                let Some((l, r)) = self.player.next_frame() else {
                    self.source_done = true;
                    break;
                };
                let t = (n + 1) as f32 * step;
                let g = start.0 + (end.0 - start.0) * t;
                frame[0] = l * g;
                frame[1] = r * g;
            }
            if envelope_done {
                self.source_done = true;
            }
        }
        // 2. Filter, 3. FX chain.
        if let Some(filter) = &mut self.filter {
            filter.process_stereo(scratch);
        }
        for fx in &mut self.fx {
            fx.process(scratch, self.sample_rate);
        }
        // 4. Pan (ramped) and stop fade, mix into the output.
        let step = 1.0 / frames as f32;
        let mut peak = 0.0f32;
        for (n, (frame, out)) in scratch
            .as_chunks::<2>()
            .0
            .iter()
            .zip(output.as_chunks_mut::<2>().0.iter_mut())
            .enumerate()
        {
            let t = (n + 1) as f32 * step;
            let gl = (start.1 + (end.1 - start.1) * t) * self.fade_gain;
            let gr = (start.2 + (end.2 - start.2) * t) * self.fade_gain;
            let (l, r) = (frame[0] * gl, frame[1] * gr);
            out[0] += l;
            out[1] += r;
            peak = peak.max(l.abs()).max(r.abs());
            if self.state == InstanceState::Stopping {
                self.fade_gain = (self.fade_gain - self.fade_step).max(0.0);
            }
        }
        self.level = if peak > self.level {
            peak
        } else {
            self.level * 0.98
        };

        // Lifecycle.
        if self.state == InstanceState::Stopping && self.fade_gain <= 0.0 {
            self.state = InstanceState::Finished;
        } else if self.source_done {
            if self.fx.is_empty() {
                self.state = InstanceState::Finished;
            } else {
                self.tail_frames += frames as u32;
                self.silent_frames = if peak < TAIL_THRESHOLD {
                    self.silent_frames + frames as u32
                } else {
                    0
                };
                let sr = self.sample_rate as f32;
                let gap = self
                    .fx
                    .iter()
                    .map(|fx| fx.silent_gap_secs())
                    .fold(0.0f32, f32::max);
                if self.silent_frames as f32 >= (TAIL_SILENCE_SECS + gap) * sr
                    || self.tail_frames as f32 >= MAX_TAIL_SECS * sr
                {
                    self.state = InstanceState::Finished;
                }
            }
        }
    }
}
