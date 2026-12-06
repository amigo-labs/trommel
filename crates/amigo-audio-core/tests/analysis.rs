//! Audio analysis on synthetic signals with known answers.

use amigo_audio_core::analysis::{
    LoopMethod, analyze_all, analyze_beats, analyze_onsets, analyze_silence, slice_ranges,
    suggest_loop_points,
};

const SR: u32 = 44_100;

fn noise(seed: &mut u32) -> f32 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 17;
    *seed ^= *seed << 5;
    (*seed >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0
}

/// Decaying noise bursts at `bpm` for `secs`; every 4th beat louder.
fn click_track(bpm: f32, secs: f32) -> Vec<f32> {
    let mut x = vec![0.0f32; (secs * SR as f32) as usize];
    let period = 60.0 / bpm * SR as f32;
    let mut seed = 7;
    let mut k = 0;
    while (k as f32 * period) < x.len() as f32 {
        let start = (k as f32 * period) as usize;
        let amp = if k % 4 == 0 { 0.9 } else { 0.5 };
        for i in 0..(0.03 * SR as f32) as usize {
            if let Some(s) = x.get_mut(start + i) {
                *s = noise(&mut seed) * amp * (-(i as f32) / 300.0).exp();
            }
        }
        k += 1;
    }
    x
}

fn sine(freq: f32, secs: f32, amp: f32) -> Vec<f32> {
    (0..(secs * SR as f32) as usize)
        .map(|i| (core::f32::consts::TAU * freq * i as f32 / SR as f32).sin() * amp)
        .collect()
}

#[test]
fn bpm_of_click_tracks() {
    for bpm in [90.0f32, 120.0, 140.0] {
        let a = analyze_beats(&click_track(bpm, 10.0), SR);
        assert!((a.bpm - bpm).abs() <= 1.0, "expected {bpm}, got {}", a.bpm);
        assert!(a.confidence >= 0.5, "confidence {} at {bpm}", a.confidence);
        let period = 60.0 / bpm;
        let gaps: Vec<f32> = a
            .beats
            .windows(2)
            .map(|w| w[1].time_seconds - w[0].time_seconds)
            .collect();
        let mean_gap = gaps.iter().sum::<f32>() / gaps.len() as f32;
        assert!((mean_gap - period).abs() < 0.02, "{mean_gap} vs {period}");
        // Beats sit on the clicks.
        for b in &a.beats {
            let phase = (b.time_seconds / period).fract();
            assert!(
                !(0.06..=0.94).contains(&phase),
                "beat off the grid at {}",
                b.time_seconds
            );
        }
    }
}

#[test]
fn downbeats_follow_accents() {
    let a = analyze_beats(&click_track(120.0, 12.0), SR);
    assert!(!a.downbeats.is_empty());
    for &i in &a.downbeats {
        let t = a.beats[i].time_seconds;
        let bar = (t / 2.0).fract();
        assert!(!(0.05..=0.95).contains(&bar), "downbeat at {t}");
    }
}

#[test]
fn silence_and_noise_have_no_tempo() {
    assert_eq!(analyze_beats(&vec![0.0; SR as usize * 4], SR).bpm, 0.0);
    assert!(
        analyze_onsets(&vec![0.0; SR as usize], SR)
            .onsets
            .is_empty()
    );
}

#[test]
fn onsets_on_clicks_with_centroid_hint() {
    let x = click_track(120.0, 4.0);
    let onsets = analyze_onsets(&x, SR).onsets;
    assert_eq!(onsets.len(), 8, "{onsets:?}");
    for (k, o) in onsets.iter().enumerate() {
        assert!((o.time_seconds - k as f32 * 0.5).abs() < 0.015, "{o:?}");
        assert!(o.strength > 0.3);
    }
    // Low "kick" vs bright noise burst.
    let mut x = vec![0.0f32; SR as usize];
    let kick: Vec<f32> = sine(60.0, 0.3, 0.9)
        .iter()
        .enumerate()
        .map(|(i, s)| s * (-(i as f32) / 2_000.0).exp())
        .collect();
    x[..kick.len()].copy_from_slice(&kick);
    let mut seed = 3;
    for i in 0..2_000 {
        let n = noise(&mut seed);
        x[22_050 + i] = n * 0.5 * (-(i as f32) / 400.0).exp();
    }
    let o = analyze_onsets(&x, SR).onsets;
    assert_eq!(o.len(), 2, "{o:?}");
    assert!(o[0].spectral_centroid < 500.0, "{o:?}");
    assert!(o[1].spectral_centroid > 2_000.0, "{o:?}");
}

#[test]
fn silence_regions() {
    let mut x = vec![0.0f32; (0.5 * SR as f32) as usize];
    x.extend(sine(440.0, 1.0, 0.5));
    x.extend(vec![0.0; (0.3 * SR as f32) as usize]);
    x.extend(sine(440.0, 1.0, 0.5));
    x.extend(vec![0.0; (0.2 * SR as f32) as usize]);
    let s = analyze_silence(&x, SR);
    assert!((s.leading_silence - 0.5).abs() < 0.011, "{s:?}");
    assert!((s.trailing_silence - 0.2).abs() < 0.011, "{s:?}");
    assert_eq!(s.internal_silence.len(), 1);
    let r = &s.internal_silence[0];
    assert!(
        (r.start_seconds - 1.5).abs() < 0.011 && (r.end_seconds - 1.8).abs() < 0.011,
        "{r:?}"
    );
    let all = analyze_silence(&vec![0.0; 1_000], SR);
    assert_eq!(all.leading_silence, all.trailing_silence);
}

#[test]
fn loop_points_on_a_sine() {
    let x = sine(220.0, 2.0, 0.6);
    let l = suggest_loop_points(&x, SR, None).suggestions;
    assert!(!l.is_empty() && l.len() <= 5);
    let best = &l[0];
    assert!(best.quality > 0.8, "{best:?}");
    let end = (best.end_seconds * SR as f32).round() as usize;
    assert!(
        x[end - 1] < 0.0 && x[end] >= -1e-3,
        "end must be a rising zero crossing"
    );
    assert!(l.windows(2).all(|w| w[0].quality >= w[1].quality));

    let beats = suggest_loop_points(&x, SR, Some(120.0)).suggestions;
    assert!(
        beats.iter().any(|s| s.method == LoopMethod::BeatAligned),
        "{beats:?}"
    );
}

#[test]
fn full_analysis_and_slices() {
    let a = analyze_all(&click_track(120.0, 4.0), SR);
    assert_eq!(a.onsets.onsets.len(), 8);
    let points: Vec<f32> = a.onsets.onsets.iter().map(|o| o.time_seconds).collect();
    let slices = slice_ranges(&points, 4.0);
    assert_eq!(slices.len(), 8);
    assert_eq!(slices.last().unwrap().1, 4.0);
    assert!(
        serde_json::to_string(&a)
            .unwrap()
            .contains("\"spectralCentroid\"")
    );
}

#[test]
#[ignore = "performance check, run with --release --ignored"]
fn analysis_of_30_seconds_is_fast() {
    let x = click_track(128.0, 30.0);
    let t = std::time::Instant::now();
    analyze_all(&x, SR);
    assert!(t.elapsed().as_secs_f32() < 1.0, "{:?}", t.elapsed());
}
