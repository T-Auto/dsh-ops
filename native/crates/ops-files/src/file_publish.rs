//! Publication of a prepared staging sibling over its target, with a bounded wait
//! for a destination another process holds and an explicit answer when the rename's
//! effect cannot be proven.
use super::*;
use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions};
use std::io::ErrorKind;

/// Six waits over seven attempts: a target held for about a second by an editor,
/// indexer or on-access scanner still publishes, while a permanent denial does not
/// keep a caller waiting.
const PUBLISH_RETRY_DELAYS_MS: &[u64] = &[25, 50, 100, 200, 400, 800];

/// Why a rename failed, and therefore whether waiting can help.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PublishErrorClass {
    /// The target is in use right now; the holder may release it.
    Locked,
    /// `retryable` separates a server-side refusal that can clear on its own
    /// (SMB/CIFS oplocks) from a denial the ACL proves permanent. Windows resolves
    /// that with a DELETE probe; Unix can only remember which errno it saw.
    AccessDenied { retryable: bool },
    /// The staging sibling and the target are not on the same filesystem.
    CrossDevice,
    /// No evidence either way; never retried.
    Other,
}

/// What the filesystem says about a rename that reported an error.
enum PublishEffect {
    /// The staging link is still there, so this rename did not publish it.
    NotApplied,
    /// The staging link is gone and the target is the exact staged inode.
    Applied,
    /// Neither can be proven; the caller must look before repeating the write.
    Unknown(String),
}

/// The effectful steps of the retry loop, so tests can drive every branch without a
/// real locked handle or a real wait.
struct PublishSteps<'a> {
    delays: &'a [u64],
    rename: &'a mut dyn FnMut(&Dir, &str, &str) -> std::io::Result<()>,
    sleep: &'a mut dyn FnMut(u64),
    classify: &'a mut dyn FnMut(&std::io::Error) -> (PublishErrorClass, Option<String>),
}

/// Publishes the prepared staging sibling over `name`, waiting boundedly for a held
/// destination. Returns after a rename that is known to have happened; any other
/// outcome carries its own phase and `effect_state`, and only a proven non-effect
/// removes the staging link.
pub(super) fn publish_replacement(
    parent: &Dir,
    temporary: &str,
    name: &str,
    file: File,
) -> Result<()> {
    let mut steps = PublishSteps {
        delays: PUBLISH_RETRY_DELAYS_MS,
        // Publication stays handle-relative and never traverses the leaf.
        rename: &mut |parent: &Dir, from: &str, to: &str| parent.rename(from, parent, to),
        sleep: &mut |milliseconds: u64| {
            std::thread::sleep(std::time::Duration::from_millis(milliseconds))
        },
        classify: &mut |error: &std::io::Error| classify_publish_error(parent, name, error),
    };
    publish_replacement_with(parent, temporary, name, file, &mut steps)
}

fn publish_replacement_with(
    parent: &Dir,
    temporary: &str,
    name: &str,
    file: File,
    steps: &mut PublishSteps<'_>,
) -> Result<()> {
    // The target can be recognised as ours only by identity: the staging name is gone
    // once the rename lands, and the bytes themselves are not ours to compare.
    let staged_id = handle_identity(&file);
    let mut attempt = 0usize;
    loop {
        if attempt > 0 {
            // A retry must not replace a target that vanished, became a link or turned
            // into a special object while we waited.
            if let Err(failure) = parent
                .symlink_metadata(name)
                .map_err(Failure::from)
                .and_then(|metadata| crate::file_path::regular(&metadata, false))
            {
                publication::discard_sibling(parent, temporary, file)?;
                return Err(failure);
            }
        }
        let error = match (steps.rename)(parent, temporary, name) {
            Ok(()) => {
                drop(file);
                return Ok(());
            }
            Err(error) => error,
        };
        match verify_publish_effect(parent, temporary, name, staged_id) {
            PublishEffect::Applied => {
                drop(file);
                return Ok(());
            }
            PublishEffect::Unknown(detail) => {
                // Never discard here: on Windows discarding unlinks through the owned
                // staging handle, which would delete the bytes the rename may already
                // have published under the target name.
                drop(file);
                let mut failure = Failure::new(
                    "RESULT_UNKNOWN",
                    format!("Atomic replacement publish: {error} ({detail})"),
                );
                failure.phase = "publish".into();
                failure.effect_state = "unknown".into();
                failure.retryable = false;
                failure.next_action = "The rename outcome cannot be verified. Inspect the target and the staging sibling before repeating this write; a repeat could overwrite a change that already landed.".into();
                return Err(failure);
            }
            PublishEffect::NotApplied => {}
        }
        let (class, detail) = (steps.classify)(&error);
        let retryable = matches!(
            class,
            PublishErrorClass::Locked | PublishErrorClass::AccessDenied { retryable: true }
        );
        if retryable && attempt < steps.delays.len() {
            (steps.sleep)(steps.delays[attempt]);
            attempt += 1;
            continue;
        }
        publication::discard_sibling(parent, temporary, file)?;
        return Err(publish_failure(class, error, detail));
    }
}

/// The inode a handle names, or `None` when the filesystem does not report one.
fn handle_identity(file: &File) -> Option<(u64, u64)> {
    let metadata = file.metadata().ok()?;
    // A zero inode cannot distinguish the staged bytes from anything else.
    (metadata.ino() != 0).then(|| (metadata.dev(), metadata.ino()))
}

/// Reads the filesystem after a failed rename. The staging link surviving is proof
/// the rename did not happen; its absence plus an identical target inode is proof it
/// did; anything else leaves the caller with an unknown effect.
fn verify_publish_effect(
    parent: &Dir,
    temporary: &str,
    name: &str,
    staged_id: Option<(u64, u64)>,
) -> PublishEffect {
    match parent.symlink_metadata(temporary) {
        Ok(_) => PublishEffect::NotApplied,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            match parent.open_with(
                name,
                OpenOptions::new().read(true).follow(FollowSymlinks::No),
            ) {
                Ok(target) => {
                    let identity = handle_identity(&target);
                    if staged_id.is_some() && identity == staged_id {
                        PublishEffect::Applied
                    } else {
                        PublishEffect::Unknown(format!(
                            "the staging link is gone but the target is not the staged inode (staged {staged_id:?}, target {identity:?})"
                        ))
                    }
                }
                Err(error) => PublishEffect::Unknown(format!(
                    "the staging link is gone but the target could not be opened: {error}"
                )),
            }
        }
        Err(error) => PublishEffect::Unknown(format!("could not verify staging sibling: {error}")),
    }
}

#[cfg(windows)]
fn classify_publish_error(
    parent: &Dir,
    name: &str,
    error: &std::io::Error,
) -> (PublishErrorClass, Option<String>) {
    match error.raw_os_error() {
        // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION, ERROR_USER_MAPPED_FILE.
        Some(32 | 33 | 1224) => (PublishErrorClass::Locked, None),
        // ERROR_ACCESS_DENIED is the only ambiguous code: a filter driver, a volume
        // rule and an ACL denial all report it. NT checks the delete right before
        // sharing, so only the DELETE probe can tell them apart.
        Some(5) => match parent.try_clone().map(|parent| parent.into_std_file()) {
            Ok(parent) => match dsh_ops_windows_metadata::probe_delete_access(&parent, name) {
                Err(probe) if probe.raw_os_error() == Some(5) => {
                    (PublishErrorClass::AccessDenied { retryable: false }, None)
                }
                Err(probe) if matches!(probe.raw_os_error(), Some(32 | 33 | 1224)) => (
                    PublishErrorClass::Locked,
                    Some(format!("target locked: {probe}")),
                ),
                // DELETE is permitted, so no ACL refuses it: the refusal is transient
                // contention or a filter blocking this rename.
                Ok(()) => (PublishErrorClass::Locked, None),
                Err(_) => (PublishErrorClass::AccessDenied { retryable: false }, None),
            },
            Err(_) => (PublishErrorClass::AccessDenied { retryable: false }, None),
        },
        // ERROR_NOT_SAME_DEVICE.
        Some(17) => (PublishErrorClass::CrossDevice, None),
        _ => (PublishErrorClass::Other, None),
    }
}

#[cfg(unix)]
fn classify_publish_error(
    _parent: &Dir,
    _name: &str,
    error: &std::io::Error,
) -> (PublishErrorClass, Option<String>) {
    use rustix::io::Errno;
    match error
        .raw_os_error()
        .map(rustix::io::Errno::from_raw_os_error)
    {
        // EBUSY: a mount point or an open share; EAGAIN/EINTR: a lock or a signal.
        Some(Errno::BUSY | Errno::AGAIN | Errno::INTR) => (PublishErrorClass::Locked, None),
        // EACCES/EPERM: an SMB/CIFS oplock holder reports this and releases later, so
        // the wait is bounded and the endpoint stays a non-retryable ACCESS_DENIED.
        Some(Errno::ACCESS | Errno::PERM) => {
            (PublishErrorClass::AccessDenied { retryable: true }, None)
        }
        Some(Errno::XDEV) => (PublishErrorClass::CrossDevice, None),
        // EIO, ESTALE and friends mean the filesystem itself failed; waiting cannot repair it.
        _ => (PublishErrorClass::Other, None),
    }
}

fn publish_message(error: &std::io::Error, detail: Option<&str>) -> String {
    match detail {
        Some(detail) => format!("Atomic replacement publish: {error} ({detail})"),
        None => format!("Atomic replacement publish: {error}"),
    }
}

fn publish_failure(
    class: PublishErrorClass,
    error: std::io::Error,
    detail: Option<String>,
) -> Failure {
    let mut failure = match class {
        PublishErrorClass::Locked => {
            let mut failure =
                Failure::new("PUBLISH_LOCKED", publish_message(&error, detail.as_deref()));
            // The wait above already ran; a caller may still retry once the holder is gone.
            failure.retryable = true;
            failure
        }
        PublishErrorClass::AccessDenied { .. } => {
            Failure::new("ACCESS_DENIED", publish_message(&error, detail.as_deref()))
        }
        PublishErrorClass::CrossDevice => {
            Failure::new("CROSS_DEVICE", publish_message(&error, detail.as_deref()))
        }
        PublishErrorClass::Other => {
            let mut failure = Failure::from(error);
            failure.message = format!("Atomic replacement publish: {}", failure.message);
            failure
        }
    };
    failure.phase = "publish".into();
    failure
}

#[cfg(test)]
#[path = "file_publish_tests.rs"]
mod tests;
