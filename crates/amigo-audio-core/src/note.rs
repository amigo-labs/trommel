//! Note names such as `C4`, `F#2` or `Bb-1`.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::EngineError;

/// A note name, stored as MIDI note number (`C4` = 60).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NoteName(i16);

impl NoteName {
    /// Middle C (`C4`, MIDI 60). The default root note of a sample.
    pub const C4: NoteName = NoteName(60);

    /// Builds a note from a MIDI note number.
    pub const fn from_midi(midi: i16) -> Self {
        NoteName(midi)
    }

    /// MIDI note number (`C4` = 60).
    pub const fn midi(self) -> i16 {
        self.0
    }
}

impl Default for NoteName {
    fn default() -> Self {
        Self::C4
    }
}

impl FromStr for NoteName {
    type Err = EngineError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let err = || EngineError::InvalidDefinition(format!("invalid note name `{s}`"));
        let mut chars = s.trim().chars().peekable();
        let base = match chars.next().map(|c| c.to_ascii_uppercase()) {
            Some('C') => 0,
            Some('D') => 2,
            Some('E') => 4,
            Some('F') => 5,
            Some('G') => 7,
            Some('A') => 9,
            Some('B') => 11,
            _ => return Err(err()),
        };
        let mut accidental = 0i16;
        while let Some(&c) = chars.peek() {
            match c {
                '#' | 's' => accidental += 1,
                'b' => accidental -= 1,
                _ => break,
            }
            chars.next();
        }
        let octave: String = chars.collect();
        let octave: i16 = octave.parse().map_err(|_| err())?;
        Ok(NoteName((octave + 1) * 12 + base + accidental))
    }
}

impl fmt::Display for NoteName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        const NAMES: [&str; 12] = [
            "C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B",
        ];
        let octave = self.0.div_euclid(12) - 1;
        let name = NAMES[self.0.rem_euclid(12) as usize];
        write!(f, "{name}{octave}")
    }
}

impl Serialize for NoteName {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for NoteName {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Name(String),
            Midi(i16),
        }
        match Repr::deserialize(deserializer)? {
            Repr::Name(s) => s.parse().map_err(serde::de::Error::custom),
            Repr::Midi(m) => Ok(NoteName(m)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_names() {
        assert_eq!("C4".parse::<NoteName>().unwrap().midi(), 60);
        assert_eq!("A4".parse::<NoteName>().unwrap().midi(), 69);
        assert_eq!("C2".parse::<NoteName>().unwrap().midi(), 36);
        assert_eq!("F#2".parse::<NoteName>().unwrap().midi(), 42);
        assert_eq!("Bb3".parse::<NoteName>().unwrap().midi(), 58);
        assert_eq!("C-1".parse::<NoteName>().unwrap().midi(), 0);
        assert!("H4".parse::<NoteName>().is_err());
        assert!("C".parse::<NoteName>().is_err());
    }

    #[test]
    fn display_roundtrip() {
        for m in 0..128 {
            let n = NoteName::from_midi(m);
            assert_eq!(n.to_string().parse::<NoteName>().unwrap(), n);
        }
    }
}
