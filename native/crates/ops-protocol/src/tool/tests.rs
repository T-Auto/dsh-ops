use super::{Dispatch, Tool};

/// The published catalogue order, mirrored from `src/capabilities/registry.ts`.
const REGISTRY_ORDER: &[&str] = &[
    "inspect_local_file",
    "grep",
    "glob",
    "replace",
    "write_file",
    "edit_file",
    "diff",
    "stat",
    "copy",
    "move",
    "remove",
    "read_files",
    "read_table",
    "read_docx",
    "read_pdf",
    "batch",
    "result",
    "load_sdk",
    "bash",
    "discover_tools",
];
#[test]
fn the_catalogue_is_exactly_the_twenty_registry_names_in_order() {
    let names: Vec<_> = Tool::ALL.iter().map(|tool| tool.raw_name()).collect();
    assert_eq!(names, REGISTRY_ORDER);
    let unique: std::collections::BTreeSet<_> = names.iter().copied().collect();
    assert_eq!(unique.len(), 20);
}

#[test]
fn every_capability_round_trips_and_a_request_name_is_exact() {
    for tool in Tool::ALL {
        assert_eq!(Tool::parse(tool.raw_name()), Some(*tool));
        // A public prefix is not a worker capability name on the request plane.
        assert_eq!(Tool::parse(&format!("ops_{}", tool.raw_name())), None);
    }
    // The worker-only selector is parsed but is not one of the 20 capabilities.
    assert_eq!(Tool::parse("discover_tool"), Some(Tool::DiscoverTool));
    assert!(!Tool::ALL.contains(&Tool::DiscoverTool));
}

#[test]
fn the_discovery_selector_strips_the_public_prefix() {
    assert_eq!(Tool::parse_selector_name("stat"), Some(Tool::Stat));
    assert_eq!(Tool::parse_selector_name("ops_stat"), Some(Tool::Stat));
    assert_eq!(
        Tool::parse_selector_name("ops_read_files"),
        Some(Tool::ReadFiles)
    );
    assert_eq!(Tool::parse_selector_name("ops_"), None);
    assert_eq!(Tool::parse_selector_name("ops_nope"), None);
}

#[test]
fn unknown_names_are_rejected() {
    for name in [
        "",
        "ops_",
        "unknown",
        "ops_nope",
        "tool_info",
        "discover_tools_x",
    ] {
        assert_eq!(Tool::parse(name), None, "must reject {name}");
        assert_eq!(
            Tool::from_request(name).unwrap_err().code,
            "INVALID_ARGUMENT"
        );
    }
}

#[test]
fn mutation_and_dispatch_classify_every_variant() {
    let read_only = [
        Tool::InspectLocalFile,
        Tool::ReadFiles,
        Tool::ReadTable,
        Tool::ReadDocx,
        Tool::ReadPdf,
        Tool::Glob,
        Tool::Grep,
        Tool::Diff,
        Tool::Stat,
        Tool::DiscoverTool,
        Tool::DiscoverTools,
        Tool::LoadSdk,
    ];
    let variants = Tool::ALL.iter().copied().chain([Tool::DiscoverTool]);
    for tool in variants {
        assert_eq!(!tool.mutates(), read_only.contains(&tool), "{tool:?}");
    }
    assert_eq!(Tool::ReadTable.dispatch(), Dispatch::Documents);
    assert_eq!(Tool::ReadDocx.dispatch(), Dispatch::Documents);
    assert_eq!(Tool::ReadPdf.dispatch(), Dispatch::Documents);
    assert_eq!(Tool::Grep.dispatch(), Dispatch::Search);
    assert_eq!(Tool::Glob.dispatch(), Dispatch::Search);
    assert_eq!(Tool::Replace.dispatch(), Dispatch::Search);
    assert_eq!(Tool::Batch.dispatch(), Dispatch::Batch);
    assert_eq!(Tool::Result.dispatch(), Dispatch::Result);
    assert_eq!(Tool::DiscoverTool.dispatch(), Dispatch::Discover);
    assert_eq!(Tool::DiscoverTools.dispatch(), Dispatch::None);
    assert_eq!(Tool::LoadSdk.dispatch(), Dispatch::None);
    assert_eq!(Tool::Bash.dispatch(), Dispatch::None);
    for tool in [
        Tool::InspectLocalFile,
        Tool::ReadFiles,
        Tool::WriteFile,
        Tool::EditFile,
        Tool::Diff,
        Tool::Stat,
        Tool::Copy,
        Tool::Move,
        Tool::Remove,
    ] {
        assert_eq!(tool.dispatch(), Dispatch::Files, "{tool:?}");
    }
}

#[test]
fn the_discovery_selector_answers_for_file_document_and_result_tools_only() {
    let selectable: Vec<_> = Tool::ALL
        .iter()
        .filter(|tool| tool.is_discoverable())
        .map(|tool| tool.raw_name())
        .collect();
    assert_eq!(selectable.len(), 17);
    for name in [
        "inspect_local_file",
        "read_files",
        "read_table",
        "read_docx",
        "read_pdf",
        "glob",
        "grep",
        "replace",
        "write_file",
        "edit_file",
        "diff",
        "stat",
        "copy",
        "move",
        "remove",
        "result",
        "batch",
    ] {
        assert!(selectable.contains(&name), "{name}");
    }
    for name in ["bash", "load_sdk", "discover_tools"] {
        assert!(!selectable.contains(&name), "{name}");
    }
    assert!(!Tool::DiscoverTool.is_discoverable());
}
