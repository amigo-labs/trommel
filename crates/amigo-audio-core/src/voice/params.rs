//! Trigger parameters.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Value of an externalized parameter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ParamValue {
    /// Continuous value.
    Number(f32),
    /// Boolean switch.
    Bool(bool),
    /// Enum value, e.g. `"grass"`.
    Text(String),
}

impl From<f32> for ParamValue {
    fn from(v: f32) -> Self {
        Self::Number(v)
    }
}

impl From<bool> for ParamValue {
    fn from(v: bool) -> Self {
        Self::Bool(v)
    }
}

impl From<&str> for ParamValue {
    fn from(v: &str) -> Self {
        Self::Text(v.to_owned())
    }
}

impl ParamValue {
    /// Numeric view of the value, if it is a number.
    pub fn as_number(&self) -> Option<f32> {
        match self {
            Self::Number(n) => Some(*n),
            _ => None,
        }
    }
}

/// Parameters passed to a voice trigger.
///
/// JSON is flat: `{ "pitch": 2, "velocity": 0.8, "punch": 0.5 }` — every key
/// other than the standard ones lands in [`VoiceParams::external`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceParams {
    /// Pitch offset in semitones.
    #[serde(default)]
    pub pitch: f32,
    /// Velocity `0..=1`.
    #[serde(default = "one")]
    pub velocity: f32,
    /// Stereo position `-1..=1`.
    #[serde(default)]
    pub pan: f32,
    /// Externalized custom parameters.
    #[serde(flatten)]
    pub external: BTreeMap<String, ParamValue>,
}

fn one() -> f32 {
    1.0
}

impl Default for VoiceParams {
    fn default() -> Self {
        Self {
            pitch: 0.0,
            velocity: 1.0,
            pan: 0.0,
            external: BTreeMap::new(),
        }
    }
}

impl VoiceParams {
    /// Parses trigger parameters from JSON (`""` and `"null"` mean defaults).
    pub fn from_json(json: &str) -> crate::Result<Self> {
        let trimmed = json.trim();
        if trimmed.is_empty() || trimmed == "null" {
            return Ok(Self::default());
        }
        Ok(serde_json::from_str(trimmed)?)
    }

    /// Builder: sets the velocity.
    pub fn with_velocity(mut self, velocity: f32) -> Self {
        self.velocity = velocity;
        self
    }

    /// Builder: sets the pitch in semitones.
    pub fn with_pitch(mut self, pitch: f32) -> Self {
        self.pitch = pitch;
        self
    }

    /// Builder: sets the pan.
    pub fn with_pan(mut self, pan: f32) -> Self {
        self.pan = pan;
        self
    }

    /// Velocity clamped to `0..=1`; non-finite values count as silent.
    pub(crate) fn safe_velocity(&self) -> f32 {
        if self.velocity.is_finite() {
            self.velocity.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }

    /// Pitch with non-finite values replaced by `0`.
    pub(crate) fn safe_pitch(&self) -> f32 {
        if self.pitch.is_finite() {
            self.pitch
        } else {
            0.0
        }
    }

    /// Pan with non-finite values replaced by `0`.
    pub(crate) fn safe_pan(&self) -> f32 {
        if self.pan.is_finite() { self.pan } else { 0.0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_json() {
        let p = VoiceParams::from_json(
            r#"{"pitch":2,"velocity":0.5,"punch":0.8,"surface":"grass","wet":true}"#,
        )
        .unwrap();
        assert_eq!(p.pitch, 2.0);
        assert_eq!(p.velocity, 0.5);
        assert_eq!(p.pan, 0.0);
        assert_eq!(p.external["punch"], ParamValue::Number(0.8));
        assert_eq!(p.external["surface"], ParamValue::Text("grass".into()));
        assert_eq!(p.external["wet"], ParamValue::Bool(true));
    }

    #[test]
    fn defaults() {
        assert_eq!(VoiceParams::from_json("").unwrap(), VoiceParams::default());
        assert_eq!(VoiceParams::from_json("{}").unwrap().velocity, 1.0);
        assert!(VoiceParams::from_json("[1]").is_err());
    }
}
