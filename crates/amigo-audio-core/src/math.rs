//! Platform-independent math helpers.
//!
//! `std`'s transcendental functions call into the platform libm and may
//! differ in the last bit between operating systems. Everything that feeds
//! the deterministic render path must use these wrappers instead.

/// Sine (f32), deterministic across platforms.
#[inline]
pub fn sinf(x: f32) -> f32 {
    libm::sinf(x)
}

/// Cosine (f32), deterministic across platforms.
#[inline]
pub fn cosf(x: f32) -> f32 {
    libm::cosf(x)
}

/// `2^x` (f64), deterministic across platforms.
#[inline]
pub fn exp2(x: f64) -> f64 {
    libm::exp2(x)
}

/// `e^x` (f32), deterministic across platforms.
#[inline]
pub fn expf(x: f32) -> f32 {
    libm::expf(x)
}

/// Power (f32), deterministic across platforms.
#[inline]
pub fn powf(x: f32, y: f32) -> f32 {
    libm::powf(x, y)
}

/// Tangent (f32), deterministic across platforms.
#[inline]
pub fn tanf(x: f32) -> f32 {
    libm::tanf(x)
}

/// Hyperbolic tangent (f32), deterministic across platforms.
#[inline]
pub fn tanhf(x: f32) -> f32 {
    libm::tanhf(x)
}

/// Base-10 logarithm (f32), deterministic across platforms.
#[inline]
pub fn log10f(x: f32) -> f32 {
    libm::log10f(x)
}

/// Decibels to linear gain.
#[inline]
pub fn db_to_gain(db: f32) -> f32 {
    libm::powf(10.0, db / 20.0)
}

/// Linear gain to decibels (`-200` for silence).
#[inline]
pub fn gain_to_db(gain: f32) -> f32 {
    if gain <= 1e-10 {
        -200.0
    } else {
        20.0 * log10f(gain)
    }
}

/// Converts a semitone offset into a playback-rate ratio.
#[inline]
pub fn semitones_to_ratio(semitones: f64) -> f64 {
    exp2(semitones / 12.0)
}

/// Constant-power pan law. `pan` in `-1..=1`; returns `(left, right)` gains.
///
/// At centre both gains are `cos(pi/4)` (≈ -3 dB).
#[inline]
pub fn pan_gains(pan: f32) -> (f32, f32) {
    let p = pan.clamp(-1.0, 1.0);
    let angle = (p + 1.0) * core::f32::consts::FRAC_PI_4;
    (cosf(angle), sinf(angle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pan_centre_is_equal_power() {
        let (l, r) = pan_gains(0.0);
        assert!((l - r).abs() < 1e-6);
        assert!((l * l + r * r - 1.0).abs() < 1e-6);
    }

    #[test]
    fn pan_hard_left_right() {
        let (l, r) = pan_gains(-1.0);
        assert!((l - 1.0).abs() < 1e-6 && r.abs() < 1e-6);
        let (l, r) = pan_gains(1.0);
        assert!(l.abs() < 1e-6 && (r - 1.0).abs() < 1e-6);
    }

    #[test]
    fn octave_ratio() {
        assert_eq!(semitones_to_ratio(12.0), 2.0);
        assert_eq!(semitones_to_ratio(0.0), 1.0);
    }
}
