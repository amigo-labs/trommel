//! Polyphony management and instance lifecycle.

use std::sync::Arc;

use super::{
    InstanceId, InstanceState, ParamValue, PolyphonyConfig, StealingStrategy, VoiceInstance,
};

/// Initial capacity of the instance pool (avoids allocations while playing).
pub const INSTANCE_POOL_CAPACITY: usize = 512;

/// Owns all sounding [`VoiceInstance`]s.
///
/// Instances are kept in trigger order, so rendering and stealing are
/// deterministic.
#[derive(Debug, Clone)]
pub struct VoiceManager {
    instances: Vec<VoiceInstance>,
    output_rate: u32,
    next_order: u64,
}

impl VoiceManager {
    /// Creates an empty manager for the given output rate.
    pub fn new(output_rate: u32) -> Self {
        Self {
            instances: Vec::with_capacity(INSTANCE_POOL_CAPACITY),
            output_rate,
            next_order: 0,
        }
    }

    /// Adds a new instance, applying the voice's polyphony rules first.
    pub fn start(&mut self, mut instance: VoiceInstance, polyphony: PolyphonyConfig) {
        let voice: Arc<str> = Arc::from(instance.voice());
        let max = polyphony.max_voices();
        loop {
            let active = self
                .instances
                .iter()
                .filter(|i| i.is_active() && i.voice() == &*voice)
                .count();
            if active < max {
                break;
            }
            let stealing = match polyphony {
                PolyphonyConfig::Mono => StealingStrategy::Oldest,
                PolyphonyConfig::Poly { stealing, .. } => stealing,
            };
            let pitch = instance.params().pitch;
            let victim = self.pick_victim(&voice, stealing, pitch);
            match victim {
                Some(index) => self.instances[index].stop(self.output_rate),
                None => break,
            }
        }
        instance.order = self.next_order;
        self.next_order += 1;
        self.instances.push(instance);
    }

    fn pick_victim(&self, voice: &str, stealing: StealingStrategy, pitch: f32) -> Option<usize> {
        let candidates = self
            .instances
            .iter()
            .enumerate()
            .filter(|(_, i)| i.is_active() && i.voice() == voice);
        // `min_by` keeps the first minimum, i.e. the oldest on ties.
        match stealing {
            StealingStrategy::Oldest => candidates.min_by_key(|(_, i)| i.order),
            StealingStrategy::Quietest => {
                candidates.min_by(|(_, a), (_, b)| a.level().total_cmp(&b.level()))
            }
            StealingStrategy::Similar => candidates.min_by(|(_, a), (_, b)| {
                let da = (a.params().pitch - pitch).abs();
                let db = (b.params().pitch - pitch).abs();
                da.total_cmp(&db)
            }),
        }
        .map(|(index, _)| index)
    }

    /// Note-off for an instance. Unknown ids are ignored.
    pub fn release(&mut self, id: InstanceId) {
        let rate = self.output_rate;
        if let Some(i) = self.get_mut(id) {
            i.release(rate);
        }
    }

    /// Stops an instance. Unknown ids are ignored.
    pub fn stop(&mut self, id: InstanceId) {
        let rate = self.output_rate;
        if let Some(i) = self.get_mut(id) {
            i.stop(rate);
        }
    }

    /// Stops every instance of a voice.
    pub fn stop_voice(&mut self, voice: &str) {
        let rate = self.output_rate;
        for i in self.instances.iter_mut().filter(|i| i.voice() == voice) {
            i.stop(rate);
        }
    }

    /// Stops all instances.
    pub fn stop_all(&mut self) {
        let rate = self.output_rate;
        for i in &mut self.instances {
            i.stop(rate);
        }
    }

    /// Sets a parameter on a sounding instance. Unknown ids are ignored.
    pub fn set_param(&mut self, id: InstanceId, name: &str, value: ParamValue) {
        if let Some(i) = self.get_mut(id) {
            i.set_param(name, value);
        }
    }

    /// Looks up an instance.
    pub fn get(&self, id: InstanceId) -> Option<&VoiceInstance> {
        self.instances.iter().find(|i| i.id() == id)
    }

    fn get_mut(&mut self, id: InstanceId) -> Option<&mut VoiceInstance> {
        self.instances.iter_mut().find(|i| i.id() == id)
    }

    /// Whether an instance id was already used by a still-alive instance.
    pub fn contains(&self, id: InstanceId) -> bool {
        self.get(id).is_some()
    }

    /// Number of instances that are not finished yet.
    pub fn len(&self) -> usize {
        self.instances.len()
    }

    /// Whether no instance is alive.
    pub fn is_empty(&self) -> bool {
        self.instances.is_empty()
    }

    /// Iterates over alive instances in trigger order.
    pub fn iter(&self) -> impl Iterator<Item = &VoiceInstance> {
        self.instances.iter()
    }

    /// Renders all instances into their mixer tracks (`frames` frames) and
    /// drops finished instances afterwards.
    pub fn render_into(&mut self, mixer: &mut crate::Mixer, frames: usize) {
        for instance in &mut self.instances {
            instance.render(mixer.track_input(instance.track, frames));
        }
        self.instances
            .retain(|i| i.state() != InstanceState::Finished);
    }
}
