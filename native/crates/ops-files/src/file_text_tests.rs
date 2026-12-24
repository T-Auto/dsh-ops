//! Regression tests for text inspection reusing one UTF-8 validation and line count.
use super::*;

fn temp_file(name: &str, bytes: &[u8]) -> (PathBuf, PathBuf) {
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("dsh-ops-text-facts-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.join(name);
    std::fs::write(&path, bytes).unwrap();
    (root, path)
}

fn inspect_text(path: &Path, offset: usize, limit: usize) -> Result<Value> {
    inspect_args(
        InspectArgs {
            path: path.to_str().unwrap().to_string(),
            offset,
            limit,
            encoding: "utf-8".into(),
            view: "text".into(),
        },
        MAX_OUTPUT_BYTES,
        false,
        None,
    )
}

fn request(root: &Path, tool: &str, args: Value) -> Request {
    serde_json::from_value(json!({
        "root": root,
        "root_identity": "test",
        "scope": "test",
        "tool": tool,
        "args": args,
    }))
    .unwrap()
}

#[test]
fn text_inspection_keeps_facts_for_every_line_shape() {
    let cases: [(&str, &[u8]); 6] = [
        ("empty.txt", b""),
        ("chinese.txt", "第一行\n第二行\n".as_bytes()),
        ("crlf.txt", b"alpha\r\nbeta\r\n"),
        ("trailing-newline.txt", b"one\ntwo\n"),
        ("no-trailing-newline.txt", b"one\ntwo"),
        ("bare-cr.txt", b"one\rtwo\n"),
    ];
    for (name, bytes) in cases {
        let (root, path) = temp_file(name, bytes);
        let text = std::str::from_utf8(bytes).unwrap();
        let line_count = text.lines().count();
        let value = inspect_text(&path, 1, 200).unwrap();
        assert_eq!(
            value["revision"],
            json!(format!("{:x}", Sha256::digest(bytes))),
            "{name}"
        );
        assert_eq!(value["bytes"], json!(bytes.len()), "{name}");
        assert_eq!(value["lineCount"], json!(line_count), "{name}");
        assert_eq!(value["total"], json!(line_count), "{name}");
        assert_eq!(value["matched"], json!(line_count), "{name}");
        assert_eq!(value["skipped"], json!(0), "{name}");
        assert_eq!(value["omitted"], json!(0), "{name}");
        assert_eq!(value["complete"], json!(true), "{name}");
        assert_eq!(value["truncated"], json!(false), "{name}");
        assert!(value.get("path").is_none(), "{name}");
        let items = value["items"].as_array().unwrap();
        assert_eq!(items.len(), line_count, "{name}");
        for (index, (item, line)) in items.iter().zip(text.lines()).enumerate() {
            assert_eq!(item["line"], json!(index + 1), "{name}");
            assert_eq!(item["text"], json!(line), "{name}");
            assert_eq!(item["path"], json!(path.to_str().unwrap()), "{name}");
        }
        std::fs::remove_dir_all(root).ok();
    }
}

#[test]
fn text_inspection_paging_reuses_the_same_line_count() {
    let bytes = "第一行\n第二行\r\n第三行\n".as_bytes();
    let (root, path) = temp_file("paged.txt", bytes);
    let revision = json!(format!("{:x}", Sha256::digest(bytes)));
    let line_count = 3;

    let value = inspect_text(&path, 2, 1).unwrap();
    assert_eq!(value["revision"], revision);
    assert_eq!(value["bytes"], json!(bytes.len()));
    assert_eq!(value["lineCount"], json!(line_count));
    assert_eq!(value["total"], json!(line_count));
    assert_eq!(value["matched"], json!(line_count));
    assert_eq!(value["skipped"], json!(1));
    assert_eq!(value["omitted"], json!(1));
    assert_eq!(value["complete"], json!(false));
    assert_eq!(value["truncated"], json!(false));
    assert_eq!(value["nextOffset"], json!(3));
    assert!(value.get("nextAction").is_none());
    assert_eq!(value["items"].as_array().unwrap().len(), 1);
    assert_eq!(value["items"][0]["line"], json!(2));
    assert_eq!(value["items"][0]["text"], json!("第二行"));

    let legacy = inspect_text(&path, 0, 2).unwrap();
    assert_eq!(legacy["lineCount"], json!(line_count));
    assert_eq!(legacy["total"], json!(line_count));
    assert_eq!(legacy["skipped"], json!(0));
    assert_eq!(legacy["omitted"], json!(1));
    assert_eq!(legacy["nextOffset"], json!(3));
    assert_eq!(legacy["items"][0]["line"], json!(1));
    assert_eq!(legacy["items"][0]["text"], json!("第一行"));
    assert_eq!(legacy["items"][1]["line"], json!(2));
    assert_eq!(legacy["items"][1]["text"], json!("第二行"));

    let last = inspect_text(&path, 3, 1).unwrap();
    assert_eq!(last["lineCount"], json!(line_count));
    assert_eq!(last["omitted"], json!(0));
    assert_eq!(last["complete"], json!(true));
    assert_eq!(last["nextOffset"], json!(4));
    assert_eq!(last["items"][0]["line"], json!(3));
    assert_eq!(last["items"][0]["text"], json!("第三行"));
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn invalid_utf8_still_fails_with_the_same_error() {
    let (root, path) = temp_file("invalid.bin", b"valid\n\xff\xfe\n");
    let error = inspect_text(&path, 1, 200).unwrap_err();
    assert_eq!(error.code, "ERR_INVALID_ENCODING");
    assert_eq!(error.message, "File is not valid UTF-8");
    assert_eq!(&*error.effect_state, "none");
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn read_files_keeps_facts_and_invalid_utf8_errors() {
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("dsh-ops-read-files-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let empty = root.join("empty.txt");
    let chinese = root.join("chinese.txt");
    let bad = root.join("bad.txt");
    std::fs::write(&empty, b"").unwrap();
    let chinese_bytes = "第一行\r\n第二行\n".as_bytes();
    std::fs::write(&chinese, chinese_bytes).unwrap();
    std::fs::write(&bad, b"\xff\n").unwrap();
    let value = dispatch(&request(
        &root,
        "read_files",
        json!({"files":[
            {"path": empty.to_str().unwrap()},
            {"path": chinese.to_str().unwrap(), "offset": 2, "limit": 1},
            {"path": bad.to_str().unwrap()}
        ]}),
    ))
    .unwrap();
    assert_eq!(value["status"], json!("partial"));
    assert_eq!(value["matched"], json!(2));
    assert_eq!(value["failed"], json!(1));
    assert_eq!(value["nextIndex"], json!(3));
    assert_eq!(value["pending"], json!(0));

    let empty_item = &value["items"][0];
    assert_eq!(empty_item["lineCount"], json!(0));
    assert_eq!(empty_item["bytes"], json!(0));
    assert_eq!(
        empty_item["revision"],
        json!(format!("{:x}", Sha256::digest(b"")))
    );
    assert_eq!(empty_item["total"], json!(0));
    assert_eq!(empty_item["complete"], json!(true));
    assert_eq!(empty_item["items"].as_array().unwrap().len(), 0);

    let chinese_item = &value["items"][1];
    assert_eq!(
        chinese_item["revision"],
        json!(format!("{:x}", Sha256::digest(chinese_bytes)))
    );
    assert_eq!(chinese_item["bytes"], json!(chinese_bytes.len()));
    assert_eq!(chinese_item["lineCount"], json!(2));
    assert_eq!(chinese_item["total"], json!(2));
    assert_eq!(chinese_item["matched"], json!(2));
    assert_eq!(chinese_item["complete"], json!(true));
    assert_eq!(chinese_item["items"].as_array().unwrap().len(), 1);
    assert_eq!(chinese_item["items"][0]["line"], json!(2));
    assert_eq!(chinese_item["items"][0]["text"], json!("第二行"));

    let bad_item = &value["items"][2];
    assert_eq!(bad_item["status"], json!("error"));
    assert_eq!(bad_item["complete"], json!(false));
    assert_eq!(bad_item["error"]["code"], json!("ERR_INVALID_ENCODING"));
    assert_eq!(
        bad_item["error"]["message"],
        json!("File is not valid UTF-8")
    );
    assert_eq!(bad_item["items"].as_array().unwrap().len(), 0);
    std::fs::remove_dir_all(root).ok();
}

#[test]
fn content_facts_consumers_keep_hash_bytes_and_line_count_semantics() {
    let cases: [&[u8]; 5] = [
        b"",
        "中文\n".as_bytes(),
        b"alpha\r\nbeta\n",
        b"no-newline",
        b"\xff\xfe\n",
    ];
    for bytes in cases {
        let facts = super::single::content_facts(bytes);
        let expected_lines = std::str::from_utf8(bytes)
            .ok()
            .map(|text| text.lines().count());
        assert_eq!(
            facts["revision"],
            json!(format!("{:x}", Sha256::digest(bytes)))
        );
        assert_eq!(facts["bytes"], json!(bytes.len()));
        assert_eq!(facts["lineCount"], json!(expected_lines));
        if let Ok(text) = std::str::from_utf8(bytes) {
            assert_eq!(
                facts,
                super::single::content_facts_with_lines(bytes, text.lines().count())
            );
        }
    }
}
