//! Directory walking and entry enumeration shared by `replace` and the
//! scan-side freshness checks.
use super::{MAX_DEPTH, MAX_ENTRIES};
use crate::exclusions::{dotdir, internal, reserved};
use cap_fs_ext::DirExt;
#[cfg(windows)]
use cap_fs_ext::MetadataExt;
use ops_protocol::{Failure, Request, Result};
#[cfg(windows)]
use std::os::windows::fs::MetadataExt as WindowsMetadataExt;
use std::{
    fs,
    path::{Path, PathBuf},
};

fn host_link_or_reparse(path: &Path, skipped: &mut Vec<PathBuf>, truncated: &mut bool) -> bool {
    host_link_or_reparse_with(path, |path| fs::symlink_metadata(path), skipped, truncated)
}
pub(crate) fn host_link_or_reparse_with<F>(
    path: &Path,
    metadata: F,
    skipped: &mut Vec<PathBuf>,
    truncated: &mut bool,
) -> bool
where
    F: FnOnce(&Path) -> std::io::Result<fs::Metadata>,
{
    let metadata = match metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return true,
        Err(_) => {
            skipped.push(path.to_path_buf());
            *truncated = true;
            return true;
        }
    };
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    if metadata.file_attributes() & 0x400 != 0 {
        return true;
    }
    false
}
pub(crate) struct WalkResult {
    pub(crate) files: Vec<PathBuf>,
    pub(crate) skipped: Vec<PathBuf>,
    pub(crate) truncated: bool,
}

pub(crate) fn walk(root: &Path, request: &Request) -> Result<WalkResult> {
    request.authorize_path(root)?;
    let target = crate::file_path::checked(
        root.to_str()
            .ok_or_else(|| Failure::new("INVALID_ARGUMENT", "Non-UTF8 path"))?,
    )?;
    let directory = target.parent.open_dir_nofollow(&target.name)?;
    let mut walked = WalkResult {
        files: Vec::new(),
        skipped: Vec::new(),
        truncated: false,
    };
    visit_dir(root, root, directory, 0, request, &mut walked)?;
    Ok(walked)
}
fn visit_dir(
    root: &Path,
    display: &Path,
    directory: cap_std::fs::Dir,
    depth: usize,
    request: &Request,
    walked: &mut WalkResult,
) -> Result<()> {
    if depth > MAX_DEPTH || walked.files.len() >= MAX_ENTRIES {
        walked.truncated = true;
        return Ok(());
    }
    // A directory can change while it is being read. A broken child directory
    // is skipped, while failure to enumerate the requested root remains visible.
    let mut entries = match read_entries(&directory, display) {
        Ok(entries) => entries,
        Err(error) if depth == 0 => return Err(error),
        Err(_) => return Ok(()),
    };
    let mut names = Vec::new();
    while let Some(name) = entries.next_name() {
        if let Ok(name) = name {
            names.push(name);
        }
    }
    #[cfg(windows)]
    if unc_display(display) {
        unchanged_directory(&directory, display)?;
    }
    names.sort();
    for name in names {
        if crate::file_path::validate_name(&name).is_err() || name == ".git" {
            continue;
        }
        let metadata = match directory.symlink_metadata(&name) {
            Ok(metadata) => metadata,
            Err(_) => continue,
        };
        if crate::file_path::link(&metadata) {
            continue;
        }
        let child = display.join(&name);
        if host_link_or_reparse(&child, &mut walked.skipped, &mut walked.truncated) {
            continue;
        }
        // A denied root is skipped by identity, not by name: the host names the
        // credential locations and the worker stays out of them entirely, so a
        // traversal cannot even report a private key below one.
        if request.denies_path(&child) {
            continue;
        }
        // This traversal serves `ops_replace`, which rewrites files. It never
        // takes the caller's `includeHidden`: an update lock is not editable
        // content, so the answer here stays constant.
        if dotdir(&child, root) || internal(&name) || reserved(&name) {
            continue;
        }
        if metadata.is_file() {
            if walked.files.len() >= MAX_ENTRIES {
                walked.truncated = true;
                return Ok(());
            }
            walked.files.push(child);
            continue;
        }
        if metadata.is_dir() {
            let Ok(child_dir) = directory.open_dir_nofollow(&name) else {
                continue;
            };
            visit_dir(root, &child, child_dir, depth + 1, request, walked)?;
            if walked.truncated && walked.files.len() >= MAX_ENTRIES {
                return Ok(());
            }
        }
    }
    Ok(())
}

/// Entry names of one directory. The caller sorts them.
///
/// cap-std's Windows enumerator maps the open handle back to a path, strips a
/// four-character `\\?\` prefix and joins `.`. For the verbatim
/// `\\?\UNC\server\share` form that leaves the relative `UNC\server\share`, so
/// `Dir::entries` fails with `ERROR_PATH_NOT_FOUND` on every UNC directory
/// (cap-std issue #348). The walk only needs names here: every candidate is
/// still checked and opened through the no-follow handle, so a UNC directory is
/// enumerated through its absolute path while the handle keeps driving the
/// traversal. cap-std's own Windows enumerator is path-based after mapping the
/// handle, so this adds no path step it did not already take.
pub(crate) enum DirectoryEntries {
    #[cfg(windows)]
    Ambient(std::fs::ReadDir),
    Handle(cap_std::fs::ReadDir),
}
impl DirectoryEntries {
    pub(crate) fn next_name(&mut self) -> Option<std::io::Result<String>> {
        match self {
            #[cfg(windows)]
            Self::Ambient(entries) => entries.next().map(|entry| {
                entry.and_then(|entry| entry.file_name().into_string().map_err(|_| non_utf8_name()))
            }),
            Self::Handle(entries) => entries.next().map(|entry| {
                entry.and_then(|entry| entry.file_name().into_string().map_err(|_| non_utf8_name()))
            }),
        }
    }
}
fn non_utf8_name() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, "Non-UTF8 path")
}
pub(crate) fn read_entries(
    directory: &cap_std::fs::Dir,
    display: &Path,
) -> Result<DirectoryEntries> {
    #[cfg(not(windows))]
    let _ = display;
    #[cfg(windows)]
    if unc_display(display) {
        unchanged_directory(directory, display)?;
        return Ok(DirectoryEntries::Ambient(fs::read_dir(display)?));
    }
    Ok(DirectoryEntries::Handle(directory.entries()?))
}

/// Fail when `display` no longer resolves to the directory `directory` holds.
///
/// The UNC enumeration reads names through the display path while every
/// per-entry check uses the opened handle. A rename plus a new directory at the
/// old path would mix those two views and could report a complete empty scan.
#[cfg(windows)]
pub(crate) fn unchanged_directory(directory: &cap_std::fs::Dir, display: &Path) -> Result<()> {
    let current = cap_std::fs::Dir::open_ambient_dir(display, cap_std::ambient_authority())?;
    let held = directory.dir_metadata()?;
    let current = current.dir_metadata()?;
    if held.dev() != current.dev() || held.ino() != current.ino() {
        return Err(Failure::new(
            "PATH_CHANGED",
            "The directory changed while it was being enumerated; no complete result is available. Restart the query.",
        ));
    }
    Ok(())
}

/// Whether `display` names a UNC share: `\\server\share`, `//server/share`, or
/// the verbatim `\\?\UNC\server\share` form.
#[cfg(windows)]
pub(crate) fn unc_display(display: &Path) -> bool {
    use std::path::{Component, Prefix};
    matches!(
        display.components().next(),
        Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..))
    )
}
