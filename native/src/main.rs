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
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};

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

fn handle_request_bytes(bytes: &[u8], arm_deadline: bool) -> Vec<u8> {
    let mut budget = Budget::default();
    let mut mutating = false;
    let value = (|| {
        let mut decoded = envelope::decode(bytes)?;
        budget = decoded.budget;
        decoded.request.output_budget = budget.max_bytes;
        mutating = may_mutate(&decoded.request);
        if arm_deadline {
            // The host also owns cancellation. This process-local deadline covers direct callers;
            // interruption exits nonzero so the bridge reports unknown effects, never completion.
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(budget.timeout_ms));
                std::process::exit(124);
            });
        }
        dispatch(decoded.request)
    })();
    let output = match value {
        Ok(value) => value,
        Err(error) => json!({"status":"error","error":error}),
    };
    envelope::encode_result(&output, budget, mutating)
        .unwrap_or_else(|_| b"{\"status\":\"error\",\"error\":{\"code\":\"RESULT_UNKNOWN\",\"effectState\":\"unknown\"}}\n".to_vec())
}

fn read_bounded_line<R: BufRead>(reader: &mut R, limit: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut line = Vec::new();
    let mut total = 0usize;
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if total == 0 { Ok(None) } else { Ok(Some(line)) };
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            let remaining = limit.saturating_sub(total);
            let copy_len = take.min(remaining);
            line.extend_from_slice(&available[..copy_len]);
            reader.consume(take);
            return Ok(Some(line));
        }
        let len = available.len();
        let remaining = limit.saturating_sub(total);
        let copy_len = len.min(remaining);
        line.extend_from_slice(&available[..copy_len]);
        total = total.saturating_add(len);
        reader.consume(len);
    }
}

fn serve_stream<R: BufRead, W: Write>(reader: &mut R, writer: &mut W) -> std::io::Result<()> {
    let limit = envelope::MAX_REQUEST_BYTES + 1;
    while let Some(mut line) = read_bounded_line(reader, limit)? {
        while matches!(line.last(), Some(b'\n' | b'\r')) {
            line.pop();
        }
        if line.is_empty() {
            continue;
        }
        let encoded = handle_request_bytes(&line, false);
        if let Err(err) = writer.write_all(&encoded).and_then(|()| writer.flush()) {
            if err.kind() == ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(err);
        }
    }
    Ok(())
}

fn main() {
    if std::env::args().any(|a| a == "--version") {
        println!("dsh-ops-worker {}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if std::env::args().any(|a| a == "--serve") {
        let stdin = std::io::stdin();
        let stdout = std::io::stdout();
        let mut reader = BufReader::new(stdin.lock());
        let mut writer = stdout.lock();
        let _ = serve_stream(&mut reader, &mut writer);
        return;
    }
    let mut bytes = Vec::new();
    let encoded = match std::io::stdin()
        .take((envelope::MAX_REQUEST_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
    {
        Ok(_) => handle_request_bytes(&bytes, true),
        Err(err) => {
            let output = json!({"status":"error","error":Failure::from(err)});
            envelope::encode_result(&output, Budget::default(), false)
                .unwrap_or_else(|_| b"{\"status\":\"error\",\"error\":{\"code\":\"RESULT_UNKNOWN\",\"effectState\":\"unknown\"}}\n".to_vec())
        }
    };
    let _ = std::io::stdout().lock().write_all(&encoded);
}

#[cfg(test)]
mod tests {
    use super::serve_stream;
    use std::io::Cursor;

    #[test]
    fn serve_stream_handles_multiple_requests_and_eof() {
        let input = b"\n{\"invalid\":true}\n{}\r\n";
        let mut reader = Cursor::new(&input[..]);
        let mut out = Vec::new();
        serve_stream(&mut reader, &mut out).expect("serve_stream should exit cleanly on EOF");
        let text = String::from_utf8(out).expect("utf-8 output");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines.len(),
            2,
            "expected one response per non-empty request line"
        );
        for line in lines {
            let value: serde_json::Value = serde_json::from_str(line).expect("valid JSON line");
            assert_eq!(value["status"], "error");
        }
    }
}
