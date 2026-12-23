#![forbid(unsafe_code)]
use cap_std::{ambient_authority, fs::Dir};
use contract::*;
pub use ops_protocol as contract;
use ops_protocol::tool::{Dispatch, Tool};
use serde_json::Value;

pub fn dispatch(request: Request) -> Result<Value> {
    if request.scope.is_empty()
        || request.scope.len() > 256
        || !std::path::Path::new(&request.root).is_absolute()
    {
        return Err(Failure::new(
            "INVALID_ARGUMENT",
            "An absolute workspace root and a bounded scope identity are required",
        ));
    }
    let tool = Tool::from_request(&request.tool)?;
    if tool == Tool::DiscoverTool {
        return discover_tool(&request);
    }
    let root = std::fs::canonicalize(&request.root)?;
    let mut request = Request {
        root: root
            .to_str()
            .ok_or_else(|| Failure::new("INVALID_ARGUMENT", "Non-UTF8 root"))?
            .into(),
        ..request
    };
    let dir = Dir::open_ambient_dir(&root, ambient_authority())?;
    use cap_fs_ext::MetadataExt;
    let metadata = dir.dir_metadata()?;
    request.root_identity = format!("{}:{}", metadata.dev(), metadata.ino());
    if tool != Tool::Result && request.storage.is_some() && !request.read_only {
        request.output_sink = Some(std::rc::Rc::new(contract::capture::OutputSink::default()));
    }
    let value = execute(&dir, &request, tool)?;
    Ok(ops_results::spill::finish(&request, value))
}
/// Resolve exactly one model-requested capability. This deliberately has no
/// filesystem or result-store access: discovery must never perturb cached data.
fn discover_tool(request: &Request) -> Result<Value> {
    let name = request
        .args
        .as_object()
        .filter(|args| args.len() == 1)
        .and_then(|args| args.get("name"))
        .and_then(Value::as_str)
        .filter(|name| name.len() <= 64)
        .ok_or_else(|| Failure::new("INVALID_ARGUMENT", "Provide one exact tool name"))?;
    match Tool::parse_selector_name(name).filter(|tool| tool.is_discoverable()) {
        Some(tool) => Ok(serde_json::json!({"status":"selected","name":tool.raw_name()})),
        None => Ok(serde_json::json!({"status":"not_found","name":name})),
    }
}

fn execute(dir: &Dir, request: &Request, tool: Tool) -> Result<Value> {
    match tool.dispatch() {
        Dispatch::Documents => return ops_documents::dispatch(request),
        // File reads/searches do not create or consult the durable audit store.
        // This is important for read-only sessions and keeps observation separate
        // from mutation audit records.
        Dispatch::Search => return ops_search::dispatch(request),
        Dispatch::Files => return ops_files::dispatch(request),
        Dispatch::Batch | Dispatch::Result => {}
        // `Discover` is answered before any root/store access; reaching here is a contract error.
        Dispatch::Discover | Dispatch::None => {
            return Err(Failure::new("INVALID_ARGUMENT", "Unknown capability"));
        }
    }
    if tool == Tool::Result
        && ((request.storage.is_some()
            && request.args.get("action").and_then(Value::as_str) == Some("put"))
            || request.args.get("action").and_then(Value::as_str) == Some("purge")
            || request
                .args
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.starts_with("ref://")))
    {
        return ops_results::references::run(request);
    }
    if request.read_only
        && !(tool == Tool::Result
            && request.args.get("action").and_then(Value::as_str) == Some("page"))
    {
        return Err(Failure::policy(
            "read-only",
            "Read-only requests cannot mutate audit or result storage",
        ));
    }
    let store = ops_results::store::Store::open(dir, request.read_only)?;
    match tool {
        Tool::Batch => ops_batch::run(dir, &store, request),
        Tool::Result => ops_results::run(&store, request),
        _ => Err(Failure::new("INVALID_ARGUMENT", "Unknown capability")),
    }
}
