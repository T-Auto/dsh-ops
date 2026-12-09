use super::*;
use std::cell::{Cell, RefCell};
use std::path::PathBuf;

/// A real target directory, a real staging sibling and therefore real discard
/// behaviour: the ownership rules are what the loop has to get right.
struct Publish {
    root: PathBuf,
    parent: Dir,
    target: String,
    staging: String,
    file: Option<File>,
}

impl Publish {
    fn new(label: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("ops-publish-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let parent = Dir::open_ambient_dir(&root, cap_std::ambient_authority()).unwrap();
        Self {
            root,
            parent,
            target: "target".into(),
            staging: format!(".target.dsh-ops-{}", uuid::Uuid::new_v4()),
            file: None,
        }
    }

    /// A published target holding `OLD` and a staged sibling holding `NEW`.
    fn primed(label: &str) -> Self {
        let mut publish = Self::new(label);
        std::fs::write(publish.root.join(&publish.target), b"OLD").unwrap();
        publish.stage(b"NEW");
        publish
    }

    fn stage(&mut self, bytes: &[u8]) {
        let mut file = publication::create_sibling(&self.parent, &self.staging, None).unwrap();
        file.write_all(bytes).unwrap();
        self.file = Some(file);
    }

    fn take(&mut self) -> File {
        self.file.take().expect("a staged sibling")
    }

    fn published(&self) -> String {
        std::fs::read_to_string(self.root.join(&self.target)).unwrap()
    }

    fn entries(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

impl Drop for Publish {
    fn drop(&mut self) {
        self.file = None;
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// What a held target reports: a sharing violation on Windows, `EBUSY` elsewhere.
fn held_error() -> std::io::Error {
    #[cfg(windows)]
    let raw = 32;
    #[cfg(unix)]
    let raw = rustix::io::Errno::BUSY.raw_os_error();
    std::io::Error::from_raw_os_error(raw)
}

fn access_denied_error() -> std::io::Error {
    #[cfg(windows)]
    let raw = 5;
    #[cfg(unix)]
    let raw = rustix::io::Errno::ACCESS.raw_os_error();
    std::io::Error::from_raw_os_error(raw)
}

fn device_error() -> std::io::Error {
    #[cfg(windows)]
    let raw = 1117;
    #[cfg(unix)]
    let raw = rustix::io::Errno::IO.raw_os_error();
    std::io::Error::from_raw_os_error(raw)
}

fn cross_device_error() -> std::io::Error {
    #[cfg(windows)]
    let raw = 17;
    #[cfg(unix)]
    let raw = rustix::io::Errno::XDEV.raw_os_error();
    std::io::Error::from_raw_os_error(raw)
}

fn assert_original_untouched(publish: &Publish) {
    assert_eq!(publish.published(), "OLD");
    assert_eq!(publish.entries(), vec![publish.target.clone()]);
}

#[test]
fn transient_lock_retries_and_publishes_once_the_holder_releases() {
    let mut publish = Publish::primed("transient-success");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |parent: &Dir, from: &str, to: &str| {
        attempts.set(attempts.get() + 1);
        if attempts.get() <= 2 {
            Err(held_error())
        } else {
            parent.rename(from, parent, to)
        }
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |_error| (PublishErrorClass::Locked, None),
    };
    let staged = publish.take();
    publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap();
    assert_eq!(attempts.get(), 3);
    assert_eq!(*slept.borrow(), vec![25, 50]);
    assert_eq!(publish.published(), "NEW");
    assert_eq!(publish.entries(), vec![publish.target.clone()]);
}

#[test]
fn exhausted_transient_lock_discards_staging_and_reports_publish_locked() {
    let mut publish = Publish::primed("transient-exhausted");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(held_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |_error| (PublishErrorClass::Locked, None),
    };
    let staged = publish.take();
    let failure = publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap_err();
    assert_eq!(attempts.get(), PUBLISH_RETRY_DELAYS_MS.len() + 1);
    assert_eq!(*slept.borrow(), PUBLISH_RETRY_DELAYS_MS.to_vec());
    assert_eq!(failure.code, "PUBLISH_LOCKED");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert!(failure.retryable);
    assert_eq!(failure.effect_state.as_ref(), "none");
    assert!(
        failure.message.starts_with("Atomic replacement publish: "),
        "{}",
        failure.message
    );
    assert!(!failure.next_action.is_empty());
    assert_original_untouched(&publish);
}

#[test]
fn proven_acl_denial_fails_at_once_instead_of_waiting() {
    let mut publish = Publish::primed("denied-once");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(access_denied_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |_error| (PublishErrorClass::AccessDenied { retryable: false }, None),
    };
    let staged = publish.take();
    let failure = publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap_err();
    assert_eq!(attempts.get(), 1);
    assert!(slept.borrow().is_empty());
    assert_eq!(failure.code, "ACCESS_DENIED");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert!(!failure.retryable);
    assert_eq!(failure.effect_state.as_ref(), "none");
    assert_original_untouched(&publish);
}

#[test]
fn retryable_access_denial_exhausts_its_budget_and_ends_non_retryable() {
    let mut publish = Publish::primed("denied-bounded");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(access_denied_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |_error| (PublishErrorClass::AccessDenied { retryable: true }, None),
    };
    let staged = publish.take();
    let failure = publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap_err();
    assert_eq!(attempts.get(), PUBLISH_RETRY_DELAYS_MS.len() + 1);
    assert_eq!(*slept.borrow(), PUBLISH_RETRY_DELAYS_MS.to_vec());
    assert_eq!(failure.code, "ACCESS_DENIED");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert!(!failure.retryable);
    assert_eq!(failure.effect_state.as_ref(), "none");
    assert_original_untouched(&publish);
}

#[test]
fn device_failure_is_an_io_error_and_is_never_retried_as_a_denial() {
    let mut publish = Publish::primed("device-failure");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(device_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let staged = publish.take();
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |error| classify_publish_error(&publish.parent, &publish.target, error),
    };
    let failure = publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap_err();
    assert_eq!(attempts.get(), 1);
    assert!(slept.borrow().is_empty());
    assert_eq!(failure.code, "IO_ERROR");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert!(!failure.retryable);
    assert_eq!(failure.effect_state.as_ref(), "none");
    assert_original_untouched(&publish);
}

#[test]
fn cross_device_refusal_names_the_class_and_is_never_retried() {
    let mut publish = Publish::primed("cross-device");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(cross_device_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let staged = publish.take();
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |error| classify_publish_error(&publish.parent, &publish.target, error),
    };
    let failure = publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap_err();
    assert_eq!(attempts.get(), 1);
    assert!(slept.borrow().is_empty());
    assert_eq!(failure.code, "CROSS_DEVICE");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert!(!failure.retryable);
    assert_eq!(failure.effect_state.as_ref(), "none");
    assert_original_untouched(&publish);
}

#[test]
fn committed_rename_reported_as_a_failure_is_recognised_as_applied() {
    let mut publish = Publish::primed("committed-despite-error");
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    // A server or filter can commit the rename and still report a transport error.
    let mut rename = |parent: &Dir, from: &str, to: &str| {
        attempts.set(attempts.get() + 1);
        parent.rename(from, parent, to).unwrap();
        Err(device_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let staged = publish.take();
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |error| classify_publish_error(&publish.parent, &publish.target, error),
    };
    publish_replacement_with(
        &publish.parent,
        &publish.staging,
        &publish.target,
        staged,
        &mut steps,
    )
    .unwrap();
    assert_eq!(attempts.get(), 1);
    assert!(slept.borrow().is_empty());
    assert_eq!(publish.published(), "NEW");
    assert_eq!(publish.entries(), vec![publish.target.clone()]);
}

#[test]
fn unprovable_effect_is_result_unknown_and_never_a_cleanup_failure() {
    // The staging link the rename was told to move no longer exists while the owned
    // handle still pins the staged inode; the target is a different inode.
    let mut publish = Publish::primed("unknown-effect");
    let gone = format!("{}.gone", publish.staging);
    let attempts = Cell::new(0usize);
    let slept = RefCell::new(Vec::new());
    let mut rename = |_: &Dir, _: &str, _: &str| {
        attempts.set(attempts.get() + 1);
        Err(device_error())
    };
    let mut sleep = |milliseconds: u64| slept.borrow_mut().push(milliseconds);
    let staged = publish.take();
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        rename: &mut rename,
        sleep: &mut sleep,
        classify: &mut |error| classify_publish_error(&publish.parent, &publish.target, error),
    };
    let failure =
        publish_replacement_with(&publish.parent, &gone, &publish.target, staged, &mut steps)
            .unwrap_err();
    assert_eq!(attempts.get(), 1);
    assert!(slept.borrow().is_empty());
    assert_eq!(failure.code, "RESULT_UNKNOWN");
    assert_eq!(failure.phase.as_ref(), "publish");
    assert_eq!(failure.effect_state.as_ref(), "unknown");
    assert!(!failure.retryable);
    assert!(
        failure.message.contains("Atomic replacement publish: "),
        "{}",
        failure.message
    );
    assert!(!failure.next_action.is_empty());
    assert_eq!(publish.published(), "OLD");
    // No discard ran: the owned staged sibling is still on disk.
    let mut expected = vec![publish.target.clone(), publish.staging.clone()];
    expected.sort();
    assert_eq!(publish.entries(), expected);
}

#[cfg(windows)]
#[test]
fn windows_error_codes_are_classified_before_any_retry_is_attempted() {
    use std::os::windows::fs::OpenOptionsExt;
    let publish = Publish::new("windows-classify");
    std::fs::write(publish.root.join(&publish.target), b"OLD").unwrap();
    let classified = |code: i32| {
        classify_publish_error(
            &publish.parent,
            &publish.target,
            &std::io::Error::from_raw_os_error(code),
        )
    };
    for code in [32, 33, 1224] {
        assert_eq!(classified(code), (PublishErrorClass::Locked, None));
    }
    assert_eq!(classified(17), (PublishErrorClass::CrossDevice, None));
    assert_eq!(classified(1117), (PublishErrorClass::Other, None));
    // Error 5 alone proves nothing: an unheld, deletable target means a filter or
    // transient contention, never a permanent ACL denial.
    assert_eq!(classified(5), (PublishErrorClass::Locked, None));
    // A holder that withholds FILE_SHARE_DELETE is the other transient shape, and the
    // probe's own error says which one the filesystem saw.
    let holder = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1 | 2)
        .open(publish.root.join(&publish.target))
        .unwrap();
    let (class, detail) = classified(5);
    assert_eq!(class, PublishErrorClass::Locked);
    let detail = detail.expect("a held probe must report the observed sharing violation");
    assert!(detail.contains("os error 32"), "{detail}");
    drop(holder);
    assert_eq!(classified(5), (PublishErrorClass::Locked, None));
}

#[cfg(unix)]
#[test]
fn unix_errno_classes_bound_the_wait_without_hiding_an_io_failure() {
    use rustix::io::Errno;
    let publish = Publish::new("unix-classify");
    let classify = |errno: rustix::io::Errno| {
        classify_publish_error(
            &publish.parent,
            &publish.target,
            &std::io::Error::from_raw_os_error(errno.raw_os_error()),
        )
    };
    for errno in [Errno::BUSY, Errno::AGAIN, Errno::INTR] {
        assert_eq!(classify(errno), (PublishErrorClass::Locked, None));
    }
    for errno in [Errno::ACCESS, Errno::PERM] {
        assert_eq!(
            classify(errno),
            (PublishErrorClass::AccessDenied { retryable: true }, None)
        );
    }
    assert_eq!(
        classify(Errno::XDEV),
        (PublishErrorClass::CrossDevice, None)
    );
    for errno in [Errno::IO, Errno::INVAL] {
        assert_eq!(classify(errno), (PublishErrorClass::Other, None));
    }
}
