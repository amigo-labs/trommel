//! TypeScript → JavaScript via `swc_core` (type stripping, ESM kept).

use swc_core::common::{FileName, GLOBALS, Globals, Mark, SourceMap, sync::Lrc};
use swc_core::ecma::ast::{Pass, Program};
use swc_core::ecma::codegen::{Emitter, text_writer::JsWriter};
use swc_core::ecma::parser::{Syntax, TsSyntax, parse_file_as_module};
use swc_core::ecma::transforms::base::resolver;
use swc_core::ecma::transforms::typescript::strip;

use crate::error::{BuildError, Result};

/// Strips TypeScript syntax and returns an ES module.
pub fn transpile(source: &str, filename: &str) -> Result<String> {
    let cm: Lrc<SourceMap> = Default::default();
    let fm = cm.new_source_file(
        Lrc::new(FileName::Custom(filename.into())),
        source.to_owned(),
    );
    let mut errors = Vec::new();
    let module = parse_file_as_module(
        &fm,
        Syntax::Typescript(TsSyntax::default()),
        Default::default(),
        None,
        &mut errors,
    )
    .map_err(|e| BuildError::Compile(filename.into(), format!("{:?}", e.kind())))?;
    if let Some(e) = errors.first() {
        return Err(BuildError::Compile(
            filename.into(),
            format!("{:?}", e.kind()),
        ));
    }
    GLOBALS.set(&Globals::new(), || {
        let unresolved = Mark::new();
        let top_level = Mark::new();
        let mut program = Program::Module(module);
        (
            resolver(unresolved, top_level, true),
            strip(unresolved, top_level),
        )
            .process(&mut program);
        let mut buf = Vec::new();
        {
            let mut emitter = Emitter {
                cfg: Default::default(),
                cm: cm.clone(),
                comments: None,
                wr: JsWriter::new(cm.clone(), "\n", &mut buf, None),
            };
            emitter
                .emit_program(&program)
                .map_err(|e| BuildError::Compile(filename.into(), e.to_string()))?;
        }
        String::from_utf8(buf).map_err(|e| BuildError::Compile(filename.into(), e.to_string()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_types() {
        let js = transpile(
            "import type { T } from './t';\nimport { a } from './a';\nexport const x: number = a as number;\nexport function id<T>(v: T): T { return v; }\n",
            "x.ts",
        )
        .unwrap();
        assert!(js.contains("import { a } from './a';"));
        assert!(!js.contains("import type"));
        assert!(js.contains("export const x = a;"));
        assert!(js.contains("function id(v)"));
    }

    #[test]
    fn reports_syntax_errors() {
        assert!(matches!(
            transpile("export const = ;", "bad.ts"),
            Err(BuildError::Compile(..))
        ));
    }
}
