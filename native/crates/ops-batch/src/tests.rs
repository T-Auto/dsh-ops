use super::*;
use cap_std::ambient_authority;
use serde_json::json;
use std::cell::Cell;
use std::path::Path;

fn fixture(body: impl FnOnce(&Path, &Dir, &Store, &Request)) {
    let root = std::fs::canonicalize(std::env::temp_dir())
        .unwrap()
        .join(format!("ops-batch-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    {
        let dir = Dir::open_ambient_dir(&root, ambient_authority()).unwrap();
        let store = Store::open(&dir, false).unwrap();
        let request: Request = serde_json::from_value(json!({
            "root": root.to_string_lossy().into_owned(),
            "scope": "batch-tests",
            "tool": "batch",
            "args": {},
        }))
        .unwrap();
        body(&root, &dir, &store, &request);
    }
    std::fs::remove_dir_all(root).unwrap();
}

fn item(op: Kind, path: &str, to: Option<&str>, state: State) -> Item {
    Item {
        operation: Operation {
            op,
            path: path.into(),
            to: to.map(String::from),
        },
        revision: "0".repeat(64),
        logical_bytes: 0,
        entries: 0,
        state,
        error: None,
    }
}

fn job(items: Vec<Item>) -> Job {
    Job {
        version: 1,
        id: format!("j-{}", uuid::Uuid::new_v4()),
        root: String::new(),
        root_identity: String::new(),
        scope: "batch-tests".into(),
        created: 0,
        protect: Vec::new(),
        items,
    }
}

#[test]
fn verified_completion_stays_unknown_when_settlement_cannot_be_persisted() {
    fixture(|root, dir, store, request| {
        let mut job = job(vec![item(
            Kind::Remove,
            "gone.txt",
            None,
            State::Unknown,
        )]);
        store.save(&job.id, &job).unwrap();
        let calls = Cell::new(0);
        let failure = execute_with(dir, &mut job, request, |_| {
            calls.set(calls.get() + 1);
            Err(Failure::new("OUTPUT_LIMIT", "audit store full"))
        })
        .unwrap_err();
        assert_eq!(calls.get(), 1);
        assert_eq!(&*failure.effect_state, "unknown");
        assert_eq!(failure.code, "OUTPUT_LIMIT");
        assert!(
            failure.message.contains("audit store full"),
            "{}",
            failure.message
        );
        assert!(!root.join("gone.txt").exists());
        // The failed settlement must leave the durable item unresolved, so a later
        // resume verifies it again without replaying a filesystem effect.
        let mut persisted: Job = store.read(&job.id).unwrap();
        assert_eq!(persisted.items[0].state, State::Unknown);
        execute_with(dir, &mut persisted, request, |job| store.save(&job.id, job)).unwrap();
        assert_eq!(persisted.items[0].state, State::Completed);
        assert!(persisted.items[0].error.is_none());
        assert!(!root.join("gone.txt").exists());
    });
}

#[test]
fn preflight_persistence_failure_keeps_unknown_after_an_earlier_effect() {
    fixture(|root, dir, store, request| {
        std::fs::write(root.join("kept.txt"), b"kept").unwrap();
        let mut job = job(vec![
            item(Kind::Remove, "kept.txt", None, State::Completed),
            item(Kind::Remove, "missing.txt", None, State::Pending),
        ]);
        store.save(&job.id, &job).unwrap();
        let calls = Cell::new(0);
        let failure = execute_with(dir, &mut job, request, |_| {
            calls.set(calls.get() + 1);
            Err(Failure::new("OUTPUT_LIMIT", "audit store full"))
        })
        .unwrap_err();
        assert_eq!(calls.get(), 1);
        assert_eq!(&*failure.effect_state, "unknown");
        assert_eq!(failure.code, "OUTPUT_LIMIT");
        assert!(
            failure.message.contains("audit store full"),
            "{}",
            failure.message
        );
        // A completed item is never executed again when a later item refuses.
        assert!(root.join("kept.txt").exists());
        let persisted: Job = store.read(&job.id).unwrap();
        assert_eq!(persisted.items[0].state, State::Completed);
        assert_eq!(persisted.items[1].state, State::Pending);
    });
}

#[test]
fn preflight_persistence_failure_without_effects_keeps_none() {
    fixture(|root, dir, store, request| {
        let mut job = job(vec![item(
            Kind::Remove,
            "missing.txt",
            None,
            State::Pending,
        )]);
        store.save(&job.id, &job).unwrap();
        let failure = execute_with(dir, &mut job, request, |_| {
            Err(Failure::new("OUTPUT_LIMIT", "audit store full"))
        })
        .unwrap_err();
        assert_eq!(&*failure.effect_state, "none");
        assert_eq!(failure.code, "OUTPUT_LIMIT");
        assert_eq!(failure.message, "audit store full");
        let persisted: Job = store.read(&job.id).unwrap();
        assert_eq!(persisted.items[0].state, State::Pending);
        assert!(!root.join("missing.txt").exists());
    });
}

#[test]
fn normal_preflight_refusal_still_settles_failed_without_effects() {
    fixture(|root, dir, store, request| {
        let mut job = job(vec![item(
            Kind::Remove,
            "missing.txt",
            None,
            State::Pending,
        )]);
        store.save(&job.id, &job).unwrap();
        execute_with(dir, &mut job, request, |job| store.save(&job.id, job)).unwrap();
        assert_eq!(job.items[0].state, State::Failed);
        let error = job.items[0].error.as_ref().unwrap();
        assert_eq!(error.code, "NOT_FOUND");
        assert_eq!(&*error.effect_state, "none");
        let persisted: Job = store.read(&job.id).unwrap();
        assert_eq!(persisted.items[0].state, State::Failed);
        assert!(!root.join("missing.txt").exists());
    });
}

#[test]
fn unresolved_unknown_is_only_verified_and_never_replayed() {
    fixture(|root, dir, store, request| {
        std::fs::write(root.join("source.txt"), b"source").unwrap();
        let mut job = job(vec![item(
            Kind::Copy,
            "source.txt",
            Some("copied.txt"),
            State::Unknown,
        )]);
        store.save(&job.id, &job).unwrap();
        execute_with(dir, &mut job, request, |_| {
            panic!("an unresolved unknown must only be verified")
        })
        .unwrap();
        assert_eq!(job.items[0].state, State::Unknown);
        assert!(!root.join("copied.txt").exists());
        let persisted: Job = store.read(&job.id).unwrap();
        assert_eq!(persisted.items[0].state, State::Unknown);
    });
}
