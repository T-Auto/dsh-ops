#![forbid(unsafe_code)]
use dsh_ops_core::{
    contract::{
        Failure, Request,
        envelope::{self, Budget},
        tool::Tool,
    },
    dispatch,
};
use serde_json::json;
use std::io::{Read, Write};

fn may_mutate(request: &Request) -> bool {
    if request.read_only {
        return false;
    }
    match Tool::parse(&request.tool) {
        // A read-only action of a mutating capability never changes storage.
        Some(tool)
            if tool == Tool::Result
                && request
                    .args
                    .get("action")
                    .and_then(serde_json::Value::as_str)
                    == Some("page") =>
        {
            false
        }
        Some(tool) => tool.mutates(),
        // An unknown tool fails before any write; it cannot have a mutation effect.
        None => false,
    }
}
fn main() {
    if std::env::args().any(|a| a == "--version") {
        println!("dsh-ops-worker {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    let mut budget = Budget::default();
    let mut mutating = false;
    let value = (|| {
        let mut bytes = Vec::new();
        std::io::stdin()
            .take((envelope::MAX_REQUEST_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(Failure::from)?;
        let mut decoded = envelope::decode(&bytes)?;
        budget = decoded.budget;
        decoded.request.output_budget = budget.max_bytes;
        mutating = may_mutate(&decoded.request);
        // The host also owns cancellation. This process-local deadline covers direct callers;
        // interruption exits nonzero so the bridge reports unknown effects, never completion.
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(budget.timeout_ms));
            std::process::exit(124);
        });
        dispatch(decoded.request)
    })();
    let output = match value {
        Ok(value) => value,
        Err(error) => json!({"status":"error","error":error}),
    };
    let encoded = envelope::encode_result(&output, budget, mutating)
        .unwrap_or_else(|_| b"{\"status\":\"error\",\"error\":{\"code\":\"RESULT_UNKNOWN\",\"effectState\":\"unknown\"}}\n".to_vec());
    let _ = std::io::stdout().lock().write_all(&encoded);
}
