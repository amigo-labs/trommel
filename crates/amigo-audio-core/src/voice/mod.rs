//! Voice definitions, instances and the polyphony-aware voice manager.

mod definition;
mod instance;
mod manager;
mod params;

pub use definition::{
    ContinuousBinding, EnumBinding, LinearMap, ParamBinding, ParamMap, PolyphonyConfig,
    STANDARD_PARAMS, SampleSource, StealingStrategy, VoiceDefinition, VoiceSource,
};
pub(crate) use instance::InstanceContext;
pub use instance::{CONTROL_BLOCK, InstanceState, VoiceInstance};
pub use manager::VoiceManager;
pub use params::{ParamValue, VoiceParams};

/// Identifier of a loaded voice (the voice name, e.g. `"kick"`).
pub type VoiceId = String;

/// Identifier of a triggered voice instance.
pub type InstanceId = u64;
