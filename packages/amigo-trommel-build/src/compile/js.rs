//! Embedded QuickJS-NG (rquickjs) host that evaluates project modules.
//!
//! Module names are project-relative paths (`voices/drums/kick.ts`).
//! `@amigo/trommel` and `@strudel/*` resolve to the embedded runtime bundle
//! (`js/trommel-core.js`, built from `@amigo/trommel/core` + Strudel).

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::prelude::Rest;
use rquickjs::{Context, Ctx, Function, Module, Object, Runtime, Value};

use super::typescript::transpile;
use crate::error::{BuildError, Result};

/// The QuickJS-safe runtime bundle (see `pnpm --filter @amigo/trommel bundle:core`).
pub const CORE_BUNDLE: &str = include_str!("../../js/trommel-core.js");
const CORE: &str = "trommel:core";
const STRUDEL: &str = "trommel:strudel";

#[derive(Default)]
struct State {
    root: PathBuf,
    /// Transpiled project modules by name.
    compiled: HashMap<String, String>,
    entries: HashMap<String, String>,
    strudel_shim: String,
    last_error: Option<String>,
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

fn dirname(path: &str) -> &str {
    path.rfind('/').map_or("", |i| &path[..i])
}

struct ProjectResolver(Rc<RefCell<State>>);

impl Resolver for ProjectResolver {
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
        let state = self.0.borrow();
        let joined = if name.starts_with('.') {
            normalize(&format!("{}/{name}", dirname(base)))
        } else {
            normalize(name)
        };
        let stem = joined
            .strip_suffix(".js")
            .or_else(|| joined.strip_suffix(".mjs"))
            .unwrap_or(&joined);
        for candidate in [
            joined.clone(),
            format!("{stem}.ts"),
            format!("{stem}/index.ts"),
        ] {
            if candidate.ends_with(".ts") && state.root.join(&candidate).is_file() {
                return Ok(candidate);
            }
        }
        Err(rquickjs::Error::new_resolving_message(
            base,
            name,
            "module not found (only relative project imports, @amigo/trommel and @strudel/* are available)",
        ))
    }
}

struct ProjectLoader(Rc<RefCell<State>>);

impl Loader for ProjectLoader {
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
                n => {
                    if let Some(js) = state.compiled.get(n) {
                        js.clone()
                    } else {
                        let path = state.root.join(n);
                        let ts = std::fs::read_to_string(&path)
                            .map_err(|e| rquickjs::Error::new_loading_message(n, e.to_string()))?;
                        let js = transpile(&ts, n).map_err(|e| {
                            state.last_error = Some(e.to_string());
                            rquickjs::Error::new_loading_message(n, e.to_string())
                        })?;
                        state.compiled.insert(n.to_owned(), js.clone());
                        js
                    }
                }
            }
        };
        Module::declare(ctx.clone(), name, source)
    }
}

/// QuickJS runtime bound to one project directory.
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
    /// Creates a host for the project at `root`.
    pub fn new(root: &Path) -> Result<Self> {
        let js_err = |e: rquickjs::Error| BuildError::Js("quickjs".into(), e.to_string());
        let runtime = Runtime::new().map_err(js_err)?;
        let state = Rc::new(RefCell::new(State {
            root: root.to_owned(),
            ..State::default()
        }));
        runtime.set_loader(ProjectResolver(state.clone()), ProjectLoader(state.clone()));
        let context = Context::full(&runtime).map_err(js_err)?;
        context
            .with(|ctx| -> rquickjs::Result<()> {
                let console = Object::new(ctx.clone())?;
                for name in ["log", "info", "debug", "warn", "error"] {
                    console.set(name, Function::new(ctx.clone(), |_: Rest<Value>| {})?)?;
                }
                ctx.globals().set("console", console)
            })
            .map_err(js_err)?;
        let mut host = Self {
            _runtime: runtime,
            context,
            state,
            counter: 0,
        };
        // Strudel shim: re-export every name of the bundled Strudel core.
        let keys = host.eval(
            "import { strudelCore, initStrudel } from '@amigo/trommel'; initStrudel();\n\
             export const out = JSON.stringify(Object.keys(strudelCore).filter((k) => /^[A-Za-z_$][\\w$]*$/.test(k)));",
        )?;
        let names: Vec<String> = serde_json::from_str(&keys)
            .map_err(|e| BuildError::Js("strudel".into(), e.to_string()))?;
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
    pub fn eval(&mut self, code: &str) -> Result<String> {
        self.counter += 1;
        let name = format!("entry:{}", self.counter);
        self.state
            .borrow_mut()
            .entries
            .insert(name.clone(), code.to_owned());
        let state = self.state.clone();
        self.context.with(|ctx| {
            let result = Module::import(&ctx, name.as_str()).and_then(|p| p.finish::<Object>());
            match result {
                Ok(ns) => ns
                    .get::<_, String>("out")
                    .map_err(|e| BuildError::Js(name.clone(), exception_message(&ctx, e))),
                Err(e) => {
                    // Always take the pending exception, so it does not leak
                    // into the next evaluation.
                    let thrown = exception_message(&ctx, e);
                    let msg = state.borrow_mut().last_error.take().unwrap_or(thrown);
                    Err(BuildError::Js(name.clone(), msg))
                }
            }
        })
    }

    /// JS source of a project module after transpilation.
    pub fn compiled(&self, module: &str) -> Option<String> {
        self.state.borrow().compiled.get(module).cloned()
    }

    /// Names of all project modules loaded so far.
    pub fn loaded_modules(&self) -> Vec<String> {
        let mut v: Vec<String> = self.state.borrow().compiled.keys().cloned().collect();
        v.sort();
        v
    }
}

/// A JS string literal.
pub fn js_string(s: &str) -> String {
    serde_json::to_string(s).expect("strings serialize")
}
