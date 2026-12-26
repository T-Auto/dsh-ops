//! The single tool contract shared by the worker and the JS capability registry.
//!
//! Every capability the JS side publishes in `src/capabilities/registry.ts`
//! (the 20-item catalogue) is one variant of [`Tool`], listed in the same
//! order by [`Tool::ALL`]. The worker's dispatch, mutation classification and
//! discovery selector all match on that enum instead of carrying their own
//! string lists.
//!
//! [`Tool::DiscoverTool`] is not a capability: it is the read-only PTC selector
//! the worker also serves (`request.tool == "discover_tool"`). It is kept
//! outside [`Tool::ALL`] so the catalogue list stays exactly the 20 contracts;
//! `test/tool-contract.test.mjs` pins the Rust list and the JS registry
//! together so neither can grow alone.
use crate::{Failure, Result};

/// One raw capability name, without the public `ops_` prefix.
///
/// The variant names are the exact wire strings (`snake_case`). The enum is
/// exhaustive by design: dispatch, mutation classification and tool discovery
/// all match on it instead of carrying their own string lists.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Tool {
    InspectLocalFile,
    Grep,
    Glob,
    Replace,
    WriteFile,
    EditFile,
    Diff,
    Stat,
    Copy,
    Move,
    Remove,
    ReadFiles,
    ReadTable,
    ReadDocx,
    ReadPdf,
    Batch,
    Result,
    LoadSdk,
    DiscoverTools,
    Bash,
    /// Worker-only read-only selector; not one of the 20 capabilities.
    DiscoverTool,
}

impl Tool {
    /// The 20 capability contracts, in the order `src/capabilities/registry.ts`
    /// publishes them. Excludes the worker-only [`Tool::DiscoverTool`] selector.
    pub const ALL: &'static [Tool] = &[
        Tool::InspectLocalFile,
        Tool::Grep,
        Tool::Glob,
        Tool::Replace,
        Tool::WriteFile,
        Tool::EditFile,
        Tool::Diff,
        Tool::Stat,
        Tool::Copy,
        Tool::Move,
        Tool::Remove,
        Tool::ReadFiles,
        Tool::ReadTable,
        Tool::ReadDocx,
        Tool::ReadPdf,
        Tool::Batch,
        Tool::Result,
        Tool::LoadSdk,
        Tool::Bash,
        Tool::DiscoverTools,
    ];

    /// The wire name, without the public `ops_` prefix.
    pub const fn raw_name(self) -> &'static str {
        match self {
            Tool::InspectLocalFile => "inspect_local_file",
            Tool::Grep => "grep",
            Tool::Glob => "glob",
            Tool::Replace => "replace",
            Tool::WriteFile => "write_file",
            Tool::EditFile => "edit_file",
            Tool::Diff => "diff",
            Tool::Stat => "stat",
            Tool::Copy => "copy",
            Tool::Move => "move",
            Tool::Remove => "remove",
            Tool::ReadFiles => "read_files",
            Tool::ReadTable => "read_table",
            Tool::ReadDocx => "read_docx",
            Tool::ReadPdf => "read_pdf",
            Tool::Batch => "batch",
            Tool::Result => "result",
            Tool::LoadSdk => "load_sdk",
            Tool::DiscoverTools => "discover_tools",
            Tool::Bash => "bash",
            Tool::DiscoverTool => "discover_tool",
        }
    }

    /// Parse one request wire name. The name must be exact: a public `ops_`
    /// prefix is not a worker capability name.
    pub fn parse(name: &str) -> Option<Tool> {
        if name == Tool::DiscoverTool.raw_name() {
            return Some(Tool::DiscoverTool);
        }
        Tool::ALL
            .iter()
            .copied()
            .find(|tool| tool.raw_name() == name)
    }

    /// Parse one discovery-selector argument: the selector has always accepted
    /// the public `ops_` prefix and strips it before the lookup.
    pub fn parse_selector_name(name: &str) -> Option<Tool> {
        let raw = name.strip_prefix("ops_").unwrap_or(name);
        Tool::parse(raw)
    }

    /// Whether this capability can write or delete anything, cache included.
    ///
    /// Conservative per-tool answer: a tool that carries any mutating action
    /// is `true` even when one of its actions is read-only (e.g. `result`'s
    /// `page`). The worker still enforces `read_only` per request; this flag
    /// only decides whether a failure must report `effectState: "unknown"`.
    pub const fn mutates(self) -> bool {
        match self {
            Tool::InspectLocalFile
            | Tool::ReadFiles
            | Tool::ReadTable
            | Tool::ReadDocx
            | Tool::ReadPdf
            | Tool::Glob
            | Tool::Grep
            | Tool::Diff
            | Tool::Stat
            | Tool::DiscoverTools
            | Tool::DiscoverTool
            | Tool::LoadSdk => false,
            Tool::Replace
            | Tool::WriteFile
            | Tool::EditFile
            | Tool::Copy
            | Tool::Move
            | Tool::Remove
            | Tool::Batch
            | Tool::Result
            | Tool::Bash => true,
        }
    }

    /// Which worker implementation serves the tool.
    pub const fn dispatch(self) -> Dispatch {
        use Tool::*;
        match self {
            ReadTable | ReadDocx | ReadPdf => Dispatch::Documents,
            Glob | Grep | Replace => Dispatch::Search,
            Batch => Dispatch::Batch,
            Result => Dispatch::Result,
            DiscoverTool => Dispatch::Discover,
            LoadSdk | DiscoverTools | Bash => Dispatch::None,
            InspectLocalFile | ReadFiles | WriteFile | EditFile | Diff | Stat | Copy | Move
            | Remove => Dispatch::Files,
        }
    }

    /// Whether the worker-side discovery selector may name this capability.
    ///
    /// The selector answers for the file/document tools and the PTC result
    /// store only; host-owned capabilities are not selectable there.
    pub const fn is_discoverable(self) -> bool {
        match self {
            Tool::InspectLocalFile
            | Tool::ReadFiles
            | Tool::ReadTable
            | Tool::ReadDocx
            | Tool::ReadPdf
            | Tool::Glob
            | Tool::Grep
            | Tool::Replace
            | Tool::WriteFile
            | Tool::EditFile
            | Tool::Diff
            | Tool::Stat
            | Tool::Copy
            | Tool::Move
            | Tool::Remove
            | Tool::Result
            | Tool::Batch => true,
            Tool::DiscoverTool | Tool::LoadSdk | Tool::DiscoverTools | Tool::Bash => false,
        }
    }

    /// Parse a request's wire name, or fail with the caller-facing error.
    pub fn from_request(name: &str) -> Result<Tool> {
        Tool::parse(name).ok_or_else(|| Failure::new("INVALID_ARGUMENT", "Unknown capability"))
    }
}

/// The worker implementation a tool dispatches to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dispatch {
    Files,
    Documents,
    Search,
    Batch,
    Result,
    Discover,
    /// Not executed in the worker process (host-owned capability).
    None,
}

#[cfg(test)]
mod tests;
