//! `globalThis.__trommel_native__`: the native side of the runtime's
//! `NativeAudioEngine` (see `engine-bridge/native.ts`).

use std::cell::RefCell;
use std::rc::Rc;

use amigo_audio_core::render::time_to_frame;
use amigo_audio_core::sample::Interpolation;
use amigo_audio_core::{AudioEngine, MixerConfig, ParamValue, VoiceParams};
use rquickjs::{Ctx, Exception, Function, Object, TypedArray};

/// An engine shared between the host and JS.
pub type SharedEngine = Rc<RefCell<AudioEngine>>;

fn throw<T>(ctx: &Ctx<'_>, msg: impl std::fmt::Display) -> rquickjs::Result<T> {
    Err(Exception::throw_message(ctx, &msg.to_string()))
}

fn frame(engine: &AudioEngine, time: f64) -> Option<u64> {
    (time >= 0.0).then(|| time_to_frame(time, engine.sample_rate()))
}

pub(crate) fn install(ctx: &Ctx<'_>, engine: SharedEngine) -> rquickjs::Result<()> {
    let bridge = Object::new(ctx.clone())?;
    bridge.set("sampleRate", engine.borrow().sample_rate())?;

    let e = engine.clone();
    bridge.set(
        "currentTime",
        Function::new(ctx.clone(), move || {
            let e = e.borrow();
            e.current_frame() as f64 / f64::from(e.sample_rate())
        })?,
    )?;
    let e = engine.clone();
    bridge.set(
        "loadSample",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, key: String, bytes: TypedArray<'_, u8>| {
                // SAFETY: the bytes are copied immediately while the context is
                // borrowed on this thread, so the buffer cannot be detached or
                // resized by JS during the borrow.
                #[allow(unsafe_code)]
                let data = unsafe { bytes.as_bytes() }.unwrap_or_default().to_vec();
                e.borrow_mut()
                    .load_sample_bytes(key, &data)
                    .or_else(|err| throw(&ctx, err))
            },
        )?,
    )?;
    let e = engine.clone();
    bridge.set(
        "loadVoice",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, id: String, json: String| {
                e.borrow_mut()
                    .load_voice_json(id, &json)
                    .or_else(|err| throw(&ctx, err))
            },
        )?,
    )?;
    let e = engine.clone();
    bridge.set(
        "unloadVoice",
        Function::new(ctx.clone(), move |id: String| {
            e.borrow_mut().unload_voice(&id)
        })?,
    )?;
    let e = engine.clone();
    bridge.set(
        "trigger",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, voice: String, params: String, time: f64| {
                let params = VoiceParams::from_json(&params).or_else(|err| throw(&ctx, err))?;
                let mut e = e.borrow_mut();
                let result = match frame(&e, time) {
                    Some(f) => e.schedule_trigger(f, &voice, params),
                    None => e.trigger(&voice, params),
                };
                result.map(|id| id as f64).or_else(|err| throw(&ctx, err))
            },
        )?,
    )?;
    let e = engine.clone();
    bridge.set(
        "release",
        Function::new(ctx.clone(), move |id: f64, time: f64| {
            let mut e = e.borrow_mut();
            match frame(&e, time) {
                Some(f) => e.schedule_release(f, id as u64),
                None => e.release(id as u64),
            }
        })?,
    )?;
    let e = engine.clone();
    bridge.set(
        "stop",
        Function::new(ctx.clone(), move |id: f64| e.borrow_mut().stop(id as u64))?,
    )?;
    let e = engine.clone();
    bridge.set(
        "stopAll",
        Function::new(ctx.clone(), move || e.borrow_mut().stop_all())?,
    )?;
    let e = engine.clone();
    bridge.set(
        "setInstanceParam",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, id: f64, name: String, value: String| {
                let value: ParamValue =
                    serde_json::from_str(&value).or_else(|err| throw(&ctx, err))?;
                e.borrow_mut().set_instance_param(id as u64, &name, value);
                Ok::<_, rquickjs::Error>(())
            },
        )?,
    )?;
    let e = engine.clone();
    bridge.set(
        "setTrack",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'_>, track: String, json: String| {
                let settings: serde_json::Value =
                    serde_json::from_str(&json).or_else(|err| throw(&ctx, err))?;
                let config: MixerConfig =
                    serde_json::from_value(serde_json::json!({ "tracks": { track: settings } }))
                        .or_else(|err| throw(&ctx, err))?;
                e.borrow_mut()
                    .mixer_mut()
                    .apply_config(&config)
                    .or_else(|err| throw(&ctx, err))
            },
        )?,
    )?;
    let e = engine.clone();
    bridge.set(
        "setMasterGain",
        Function::new(ctx.clone(), move |g: f64| {
            e.borrow_mut().set_master_gain(g as f32)
        })?,
    )?;
    let e = engine.clone();
    bridge.set(
        "applyMixer",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, json: String| {
            let config: MixerConfig =
                serde_json::from_str(&json).or_else(|err| throw(&ctx, err))?;
            e.borrow_mut()
                .mixer_mut()
                .apply_config(&config)
                .or_else(|err| throw(&ctx, err))
        })?,
    )?;
    let e = engine.clone();
    bridge.set(
        "setTempo",
        Function::new(ctx.clone(), move |bpm: f64| {
            e.borrow_mut().set_tempo(bpm as f32)
        })?,
    )?;
    let e = engine;
    bridge.set(
        "setInterpolation",
        Function::new(ctx.clone(), move |ctx: Ctx<'_>, q: String| {
            let q: Interpolation =
                serde_json::from_str(&format!("\"{q}\"")).or_else(|err| throw(&ctx, err))?;
            e.borrow_mut().set_interpolation(q);
            Ok::<_, rquickjs::Error>(())
        })?,
    )?;
    ctx.globals().set("__trommel_native__", bridge)
}
