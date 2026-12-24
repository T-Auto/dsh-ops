use super::*;
use std::cell::Cell;
use std::path::PathBuf;

fn fixture(name: &str) -> PathBuf {
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("dsh-ops-stat-{name}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    root
}

#[test]
fn stat_opens_the_checked_file_once_for_facts_and_metadata() {
    let root = fixture("once");
    let path = root.join("once.txt");
    std::fs::write(&path, "α\nβ\n").unwrap();
    let opens = Cell::new(0);
    let value = stat_checked(path.to_str().unwrap(), |target| {
        opens.set(opens.get() + 1);
        crate::file_path::read_file(target)
    })
    .unwrap();
    assert_eq!(
        opens.get(),
        1,
        "stat must open the checked file exactly once"
    );
    assert_eq!(
        value["revision"],
        json!(format!("{:x}", Sha256::digest("α\nβ\n")))
    );
    assert_eq!(value["bytes"], json!("α\nβ\n".len() as u64));
    assert_eq!(value["lineCount"], json!(2));
    let metadata = std::fs::metadata(&path).unwrap();
    assert_eq!(value["readonly"], json!(metadata.permissions().readonly()));
    assert_eq!(
        value["modifiedMs"],
        json!(
            metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|time| time.as_millis())
        )
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            value["mode"],
            json!(format!("{:04o}", metadata.permissions().mode() & 0o7777))
        );
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn stat_preserves_empty_unicode_and_binary_content_facts() {
    let root = fixture("content");
    let cases: [(&str, &[u8], Option<u64>); 3] = [
        ("empty", b"", Some(0)),
        ("unicode", "α\r\nβ\r\n".as_bytes(), Some(2)),
        ("binary", &[0xff, 0], None),
    ];
    for (name, bytes, line_count) in cases {
        let path = root.join(name);
        std::fs::write(&path, bytes).unwrap();
        let value = stat_checked(path.to_str().unwrap(), crate::file_path::read_file).unwrap();
        assert_eq!(value["status"], json!("completed"), "{name}");
        assert_eq!(value["complete"], json!(true), "{name}");
        assert_eq!(value["exists"], json!(true), "{name}");
        assert_eq!(value["path"], json!(path.to_str().unwrap()), "{name}");
        assert_eq!(value["bytes"], json!(bytes.len() as u64), "{name}");
        assert_eq!(
            value["revision"],
            json!(format!("{:x}", Sha256::digest(bytes))),
            "{name}"
        );
        assert_eq!(value["lineCount"], json!(line_count), "{name}");
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn stat_reports_absence_and_rejects_directories_before_opening() {
    let root = fixture("absent");
    let absent = root.join("absent");
    let value = stat_checked(absent.to_str().unwrap(), |_| {
        panic!("an absent stat must not open a file")
    })
    .unwrap();
    assert_eq!(value["exists"], json!(false));
    assert_eq!(value["revision"], json!("absent"));
    assert_eq!(value["items"], json!([]));

    let directory = root.join("directory");
    std::fs::create_dir(&directory).unwrap();
    let error = stat_checked(directory.to_str().unwrap(), crate::file_path::read_file).unwrap_err();
    assert_eq!(error.code, "IS_DIRECTORY");
    std::fs::remove_dir_all(&root).unwrap();
}

#[cfg(unix)]
#[test]
fn stat_refuses_a_linked_leaf_without_opening_it() {
    let root = fixture("link");
    let target = root.join("target.txt");
    std::fs::write(&target, b"keep").unwrap();
    let link = root.join("link.txt");
    std::os::unix::fs::symlink(&target, &link).unwrap();
    let error = stat_checked(link.to_str().unwrap(), |_| {
        panic!("a linked leaf must not be opened")
    })
    .unwrap_err();
    assert_eq!(error.code, "PATH_RESTRICTED");
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn stat_reports_a_read_only_file_from_the_same_handle() {
    let root = fixture("readonly");
    let path = root.join("locked.txt");
    std::fs::write(&path, b"locked").unwrap();
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&path, permissions.clone()).unwrap();
    let value = stat_checked(path.to_str().unwrap(), crate::file_path::read_file).unwrap();
    assert_eq!(value["readonly"], json!(true));
    permissions.set_readonly(false);
    std::fs::set_permissions(&path, permissions).unwrap();
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn stat_streams_oversized_content_through_one_handle() {
    let root = fixture("large");
    let path = root.join("large.bin");
    std::fs::File::create(&path)
        .unwrap()
        .set_len(MAX_FILE_BYTES + 1)
        .unwrap();
    let opens = Cell::new(0);
    let value = stat_checked(path.to_str().unwrap(), |target| {
        opens.set(opens.get() + 1);
        crate::file_path::read_file(target)
    })
    .unwrap();
    assert_eq!(opens.get(), 1);
    assert_eq!(value["bytes"], json!(MAX_FILE_BYTES + 1));
    assert_eq!(value["lineCount"], json!(1));
    assert_eq!(value["revision"].as_str().map(str::len), Some(64));
    std::fs::remove_dir_all(&root).unwrap();
}
