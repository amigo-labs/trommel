//! Voice definitions, instances and the polyphony-aware voice manager.

mod definition;
mod instance;
mod manager;
mod params;

pub use definition::{
    PolyphonyConfig, SampleSource, StealingStrategy, VoiceDefinition, VoiceSource,
};
pub use instance::{InstanceState, VoiceInstance};
pub use manager::VoiceManager;
pub use params::{ParamValue, VoiceParams};

/// Identifier of a loaded voice (the voice name, e.g. `"kick"`).
pub type VoiceId = String;

/// Identifier of a triggered voice instance.
pub type InstanceId = u64;
