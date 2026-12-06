//! MCP resources: the agent guide.

/// The MCP description of one resource.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResourceDef {
    /// Resource URI.
    pub uri: &'static str,
    /// Short name.
    pub name: &'static str,
    /// What it is.
    pub description: &'static str,
    /// MIME type.
    pub mime_type: &'static str,
}

const GUIDE: &str = include_str!("guide.md");

/// All resources.
pub fn list_resources() -> Vec<ResourceDef> {
    vec![ResourceDef {
        uri: "trommel://guide",
        name: "Trommel agent guide",
        description: "How Trommel projects, voices and patterns work and how to iterate on sound with the tools. Read this first.",
        mime_type: "text/markdown",
    }]
}

/// The text of resource `uri`.
pub fn read_resource(uri: &str) -> Option<(&'static str, String)> {
    match uri {
        "trommel://guide" => Some(("text/markdown", GUIDE.to_owned())),
        _ => None,
    }
}
