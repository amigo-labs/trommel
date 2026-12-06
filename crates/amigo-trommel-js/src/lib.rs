//! Embedded QuickJS-NG (rquickjs) host shared by `amigo-trommel-build` and
//! `amigo-trommel-player`.
//!
//! * Module names are paths provided by a [`SourceProvider`] (project TS
//!   files transpiled by the build tool, or the `modules/` of a bundle).
//! * `@amigo/trommel` and `@strudel/*` resolve to the embedded runtime
//!   bundle ([`CORE_BUNDLE`], built from `@amigo/trommel/core` + Strudel).
//! * [`JsHost::install_native_bridge`] exposes an [`AudioEngine`] as
//!   `globalThis.__trommel_native__` (the `NativeAudioEngine` bridge of the
//!   runtime).

mod bridge;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::prelude::Rest;
use rquickjs::{Context, Ctx, Function, Module, Object, Runtime, Value};

pub use bridge::SharedEngine;

/// The QuickJS-safe runtime bundle (`pnpm --filter @amigo/trommel bundle:core`).
pub const CORE_BUNDLE: &str = include_str!("../js/trommel-core.js");
const CORE: &str = "trommel:core";
const STRUDEL: &str = "trommel:strudel";

/// Errors from JS evaluation (message includes the JS stack when known).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsError {
    /// Module or entry that failed.
    pub module: String,
    /// Message.
    pub message: String,
}

impl std::fmt::Display for JsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.module, self.message)
    }
}

impl std::error::Error for JsError {}

/// Supplies module sources by name.
pub trait SourceProvider {
    /// Resolves `name` imported from module `base` to a module name, or
    /// `None` if it does not exist.
    fn resolve(&self, base: &str, name: &str) -> Option<String>;
    /// JavaScript source of a module returned by `resolve`.
    fn load(&mut self, name: &str) -> Result<String, String>;
}

/// Normalises `a/b/../c` style paths (forward slashes, no leading `./`).
pub fn normalize(path: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            p => out.push(p),
        }
    }
    out.join("/")
}

/// Directory part of a module name.
pub fn dirname(path: &str) -> &str {
    path.rfind('/').map_or("", |i| &path[..i])
}

/// A JS string literal.
pub fn js_string(s: &str) -> String {
    serde_json::to_string(s).expect("strings serialize")
}

struct State {
    provider: Box<dyn SourceProvider>,
    loaded: HashMap<String, String>,
    entries: HashMap<String, String>,
    strudel_shim: String,
    last_error: Option<String>,
}

struct HostResolver(Rc<RefCell<State>>);

impl Resolver for HostResolver {
    fn resolve<'js>(
        &mut self,
        _ctx: &Ctx<'js>,
        base: &str,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<String> {
        match name {
            "@amigo/trommel" | "@amigo/trommel/core" => return Ok(CORE.into()),
            "@strudel/core" | "@strudel/mini" => return Ok(STRUDEL.into()),
            n if n.starts_with("trommel:") || n.starts_with("entry:") => return Ok(n.into()),
            _ => {}
        }
        let base = if base.starts_with("entry:") { "" } else { base };
        self.0.borrow().provider.resolve(base, name).ok_or_else(|| {
            rquickjs::Error::new_resolving_message(
                base,
                name,
                "module not found (only relative project imports, @amigo/trommel and @strudel/* are available)",
            )
        })
    }
}

struct HostLoader(Rc<RefCell<State>>);

impl Loader for HostLoader {
    fn load<'js>(
        &mut self,
        ctx: &Ctx<'js>,
        name: &str,
        _attributes: Option<ImportAttributes<'js>>,
    ) -> rquickjs::Result<Module<'js, Declared>> {
        let source = {
            let mut state = self.0.borrow_mut();
            match name {
                CORE => CORE_BUNDLE.to_owned(),
                STRUDEL => state.strudel_shim.clone(),
                n if n.starts_with("entry:") => state.entries.get(n).cloned().unwrap_or_default(),
                n => match state.provider.load(n) {
                    Ok(js) => {
                        state.loaded.insert(n.to_owned(), js.clone());
                        js
                    }
                    Err(msg) => {
                        state.last_error = Some(format!("{n}: {msg}"));
                        return Err(rquickjs::Error::new_loading_message(n, msg));
                    }
                },
            }
        };
        Module::declare(ctx.clone(), name, source)
    }
}

/// A QuickJS runtime with the Trommel module system.
pub struct JsHost {
    _runtime: Runtime,
    context: Context,
    state: Rc<RefCell<State>>,
    counter: usize,
}

fn exception_message(ctx: &Ctx<'_>, err: rquickjs::Error) -> String {
    if matches!(err, rquickjs::Error::Exception) {
        let value = ctx.catch();
        if let Some(ex) = value.as_exception() {
            let msg = ex.message().unwrap_or_default();
            let stack = ex.stack().unwrap_or_default();
            return format!("{msg}\n{stack}").trim().to_owned();
        }
        if let Ok(s) = value.get::<String>() {
            return s;
        }
    }
    err.to_string()
}

impl JsHost {
    /// Creates a host loading modules from `provider`.
    pub fn new(provider: Box<dyn SourceProvider>) -> Result<Self, JsError> {
        let err = |e: rquickjs::Error| JsError {
            module: "quickjs".into(),
            message: e.to_string(),
        };
        let runtime = Runtime::new().map_err(err)?;
        let state = Rc::new(RefCell::new(State {
            provider,
            loaded: HashMap::new(),
            entries: HashMap::new(),
            strudel_shim: String::new(),
            last_error: None,
        }));
        runtime.set_loader(HostResolver(state.clone()), HostLoader(state.clone()));
        let context = Context::full(&runtime).map_err(err)?;
        context
            .with(|ctx| -> rquickjs::Result<()> {
                let console = Object::new(ctx.clone())?;
                for name in ["log", "info", "debug", "warn", "error"] {
                    console.set(name, Function::new(ctx.clone(), |_: Rest<Value>| {})?)?;
                }
                ctx.globals().set("console", console)
            })
            .map_err(err)?;
        let mut host = Self {
            _runtime: runtime,
            context,
            state,
            counter: 0,
        };
        let keys = host.eval(
            "import { strudelCore, initStrudel } from '@amigo/trommel'; initStrudel();\n\
             export const out = JSON.stringify(Object.keys(strudelCore).filter((k) => /^[A-Za-z_$][\\w$]*$/.test(k)));",
        )?;
        let names: Vec<String> = serde_json::from_str(&keys).map_err(|e| JsError {
            module: "strudel".into(),
            message: e.to_string(),
        })?;
        host.state.borrow_mut().strudel_shim = format!(
            "import {{ strudelCore as m }} from '{CORE}';\n{}",
            names
                .iter()
                .map(|n| format!("export const {n} = m.{n};"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        Ok(host)
    }

    /// Evaluates an entry module that exports `out` (a string).
    pub fn eval(&mut self, code: &str) -> Result<String, JsError> {
        self.counter += 1;
        let name = format!("entry:{}", self.counter);
        self.state
            .borrow_mut()
            .entries
            .insert(name.clone(), code.to_owned());
        let state = self.state.clone();
        self.context.with(|ctx| {
            match Module::import(&ctx, name.as_str()).and_then(|p| p.finish::<Object>()) {
                Ok(ns) => ns.get::<_, String>("out").map_err(|e| JsError {
                    module: name.clone(),
                    message: exception_message(&ctx, e),
                }),
                Err(e) => {
                    // Always take the pending exception so it does not leak
                    // into the next evaluation.
                    let thrown = exception_message(&ctx, e);
                    let message = state.borrow_mut().last_error.take().unwrap_or(thrown);
                    Err(JsError {
                        module: name.clone(),
                        message,
                    })
                }
            }
        })
    }

    /// Calls `globalThis[name](arg)` where both argument and result are
    /// strings (used for per-block pattern queries).
    pub fn call_global(&mut self, name: &str, arg: &str) -> Result<String, JsError> {
        self.context.with(|ctx| {
            let f: Function = ctx.globals().get(name).map_err(|e| JsError {
                module: name.into(),
                message: exception_message(&ctx, e),
            })?;
            f.call::<_, String>((arg,)).map_err(|e| JsError {
                module: name.into(),
                message: exception_message(&ctx, e),
            })
        })
    }

    /// Source of a module loaded so far.
    pub fn loaded_source(&self, module: &str) -> Option<String> {
        self.state.borrow().loaded.get(module).cloned()
    }

    /// Names of the modules loaded so far (sorted).
    pub fn loaded_modules(&self) -> Vec<String> {
        let mut v: Vec<String> = self.state.borrow().loaded.keys().cloned().collect();
        v.sort();
        v
    }

    /// Exposes `engine` as `globalThis.__trommel_native__`.
    pub fn install_native_bridge(&self, engine: SharedEngine) -> Result<(), JsError> {
        self.context
            .with(|ctx| bridge::install(&ctx, engine))
            .map_err(|e| JsError {
                module: "__trommel_native__".into(),
                message: e.to_string(),
            })
    }
}

/// [`SourceProvider`] for a directory of plain JS modules (e.g. a bundle's
/// `modules/`): resolves relative imports with `.js` / `/index.js`.
pub struct JsDirProvider {
    root: std::path::PathBuf,
}

impl JsDirProvider {
    /// Serves modules below `root`.
    pub fn new(root: impl Into<std::path::PathBuf>) -> Self {
        Self { root: root.into() }
    }
}

impl SourceProvider for JsDirProvider {
    fn resolve(&self, base: &str, name: &str) -> Option<String> {
        let joined = if name.starts_with('.') {
            normalize(&format!("{}/{name}", dirname(base)))
        } else {
            normalize(name)
        };
        let stem = joined.strip_suffix(".js").unwrap_or(&joined);
        [
            joined.clone(),
            format!("{stem}.js"),
            format!("{stem}/index.js"),
        ]
        .into_iter()
        .find(|c| c.ends_with(".js") && self.root.join(c).is_file())
    }

    fn load(&mut self, name: &str) -> Result<String, String> {
        std::fs::read_to_string(self.root.join(name)).map_err(|e| e.to_string())
    }
}
