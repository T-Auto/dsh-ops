//! Windows-only FFI boundary. Callers supply owned/borrowed file handles; no
//! model paths, shells, privilege enabling, or publication policy live here.
#![cfg(windows)]
mod ea;
mod inheritance;
mod metadata;
mod objects;
pub use inheritance::inherit_new_file_dacl;
pub use metadata::Metadata;
use objects::create_private_object;
pub use objects::{create_cache_object, probe_delete_access, verify_cache};
use std::{ffi::c_void, fs::File, io, mem::size_of, os::windows::io::AsRawHandle, ptr::null_mut};
use winapi::shared::ntdef::OBJECT_ATTRIBUTES;
use windows_permissions::{
    LocalBox, SecurityDescriptor,
    constants::{SeObjectType::SE_FILE_OBJECT, SecurityInformation as Info},
    wrappers,
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    Security::GetSecurityDescriptorControl,
    Storage::FileSystem::{GetVolumeInformationByHandleW, SetFileInformationByHandle},
    System::SystemServices::{
        FILE_NAMED_STREAMS, FILE_PERSISTENT_ACLS, FILE_SUPPORTS_EXTENDED_ATTRIBUTES,
    },
};

#[repr(C)]
struct IoStatus {
    status: usize,
    information: usize,
}
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtCreateFile(
        handle: *mut HANDLE,
        access: u32,
        attributes: *const OBJECT_ATTRIBUTES,
        status: *mut IoStatus,
        size: *const i64,
        file_attributes: u32,
        share: u32,
        disposition: u32,
        options: u32,
        ea: *const c_void,
        ea_length: u32,
    ) -> i32;
    fn NtQueryInformationFile(
        handle: HANDLE,
        status: *mut IoStatus,
        information: *mut c_void,
        length: u32,
        class: u32,
    ) -> i32;
    fn RtlNtStatusToDosError(status: i32) -> u32;
}
fn unsupported(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, message)
}
fn nt_error(status: i32) -> io::Error {
    // SAFETY: total scalar conversion, no pointer arguments.
    io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32)
}

/// Metadata capabilities reported by the volume itself, rather than inferred
/// from an operation's errno after the fact.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VolumeCapabilities {
    flags: u32,
}
impl VolumeCapabilities {
    pub fn query(file: &File) -> io::Result<Self> {
        let mut flags = 0;
        // SAFETY: every optional output except the flags pointer is null; the
        // handle is borrowed and flags is a live u32 for the duration of the call.
        if unsafe {
            GetVolumeInformationByHandleW(
                file.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                null_mut(),
                0,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(Self { flags })
    }
    pub fn named_streams(self) -> bool {
        self.flags & FILE_NAMED_STREAMS != 0
    }
    pub fn persistent_acls(self) -> bool {
        self.flags & FILE_PERSISTENT_ACLS != 0
    }
    pub fn extended_attributes(self) -> bool {
        self.flags & FILE_SUPPORTS_EXTENDED_ATTRIBUTES != 0
    }
    pub fn warnings(self) -> Vec<String> {
        let mut warnings = Vec::new();
        if !self.named_streams() {
            warnings.push(
                "Volume does not support named streams; no alternate stream metadata exists to preserve"
                    .into(),
            );
        }
        if !self.extended_attributes() {
            warnings.push(
                "Volume does not support extended attributes; no extended-attribute metadata exists to preserve"
                    .into(),
            );
        }
        if !self.persistent_acls() {
            warnings.push(
                "Volume does not support persistent ACLs; owner/group/DACL metadata is unavailable"
                    .into(),
            );
        }
        warnings
    }
}
fn info() -> Info {
    Info::Owner | Info::Group | Info::Dacl
}
fn descriptor(file: &File) -> io::Result<LocalBox<SecurityDescriptor>> {
    wrappers::GetSecurityInfo(file, SE_FILE_OBJECT, info())
}
fn sddl(sd: &SecurityDescriptor) -> io::Result<std::ffi::OsString> {
    wrappers::ConvertSecurityDescriptorToStringSecurityDescriptor(sd, info())
}
fn control(sd: &SecurityDescriptor) -> io::Result<u16> {
    let mut flags = 0;
    let mut revision = 0;
    // SAFETY: sd is an OS-allocated valid descriptor, output scalars are live.
    if unsafe { GetSecurityDescriptorControl(sd as *const _ as *mut _, &mut flags, &mut revision) }
        == 0
    {
        return Err(io::Error::last_os_error());
    }
    // DACL present/defaulted, auto-inherit requested/inherited, protected.
    Ok(flags & 0x150f)
}

/// CREATE_NEW relative to a held directory. On volumes with persistent ACLs,
/// creation uses a protected current-process user DACL before any bytes can be
/// written. ACL-less volumes cannot provide that isolation and report it through
/// the publication metadata warnings instead.
pub fn create_private(parent: &File, name: &str) -> io::Result<File> {
    // Exclude FILE_SHARE_WRITE for the entire publication lifetime, including after
    // the final DACL is restored/expanded. Readers and hard-link/rename cleanup remain allowed.
    let capabilities = VolumeCapabilities::query(parent)?;
    create_private_object(parent, name, false, None, 5, capabilities.persistent_acls())
}

/// Remove only the link associated with this staged handle, even if captured
/// readonly attributes were restored. Other hardlinks keep their attributes.
pub fn discard(file: &File) -> io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
        FILE_DISPOSITION_FLAG_POSIX_SEMANTICS, FILE_DISPOSITION_INFO_EX, FileDispositionInfoEx,
    };
    let disposition = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE
            | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS
            | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
    };
    // SAFETY: borrowed live DELETE-capable staging handle; initialized fixed-size
    // input. This unlinks its own staging name, never changes inode permissions.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfoEx,
            &disposition as *const _ as *const _,
            size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metadata::PRESERVED_ATTRIBUTES;
    use std::{
        io::Write,
        mem::zeroed,
        os::windows::fs::OpenOptionsExt,
        ptr::addr_of_mut,
        time::{SystemTime, UNIX_EPOCH},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_PINNED, FILE_ATTRIBUTE_UNPINNED, FILE_BASIC_INFO, FileBasicInfo,
        GetFileInformationByHandleEx,
    };

    fn canonical_dacl(sd: &SecurityDescriptor) -> String {
        // Auto-inherited describes how an ACL was computed; P still prevents
        // inheritance and every ACE must match. create_private verifies the same.
        wrappers::ConvertSecurityDescriptorToStringSecurityDescriptor(sd, Info::Dacl)
            .unwrap()
            .to_string_lossy()
            .replace("D:PAI", "D:P")
    }

    #[test]
    fn dacl_comparison_normalizes_sid_aliases_without_accepting_other_grants() {
        let canonical = |text: &str| {
            let sd: LocalBox<SecurityDescriptor> = text.parse().unwrap();
            canonical_dacl(&sd)
        };
        assert_eq!(
            canonical("D:P(A;;FA;;;S-1-5-18)"),
            canonical("D:P(A;;FA;;;SY)")
        );
        assert_eq!(canonical("D:PAI(A;;FA;;;SY)"), canonical("D:P(A;;FA;;;SY)"));
        assert_ne!(
            canonical("D:P(A;;FA;;;SY)"),
            canonical("D:P(A;;FA;;;SY)(A;;FR;;;WD)")
        );
        assert_ne!(canonical("D:P(A;;FA;;;SY)"), canonical("D:(A;;FA;;;SY)"));
    }

    #[test]
    fn volume_flags_select_queries_and_warnings_without_errno_guesses() {
        let all = VolumeCapabilities {
            flags: FILE_NAMED_STREAMS | FILE_PERSISTENT_ACLS | FILE_SUPPORTS_EXTENDED_ATTRIBUTES,
        };
        assert!(all.named_streams());
        assert!(all.persistent_acls());
        assert!(all.extended_attributes());
        assert!(all.warnings().is_empty());

        let basic = VolumeCapabilities { flags: 0 };
        assert!(!basic.named_streams());
        assert!(!basic.persistent_acls());
        assert!(!basic.extended_attributes());
        assert_eq!(basic.warnings().len(), 3);

        let streams_only = VolumeCapabilities {
            flags: FILE_NAMED_STREAMS,
        };
        assert!(streams_only.named_streams());
        assert!(!streams_only.persistent_acls());
        assert!(!streams_only.extended_attributes());
        assert_eq!(streams_only.warnings().len(), 2);
    }

    #[test]
    fn real_named_streams_on_a_capable_volume_still_fail_closed() {
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-stream-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("streamed");
        std::fs::write(&path, b"main").unwrap();
        let alternate = path.with_file_name("streamed:private");
        std::fs::write(&alternate, b"secret").unwrap();
        let file = File::open(&path).unwrap();
        assert!(VolumeCapabilities::query(&file).unwrap().named_streams());
        let error = match Metadata::capture(&file) {
            Ok(_) => panic!("named streams must not be discarded"),
            Err(error) => error,
        };
        assert_eq!(error.kind(), io::ErrorKind::Unsupported);
        assert!(error.to_string().contains("Named Windows streams"));
        drop(file);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn staging_is_private_before_bytes_and_exclusive() {
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();
        let mut file = create_private(&parent, "private").unwrap();
        let sd = descriptor(&file).unwrap();
        let sid = windows_permissions::utilities::current_process_sid().unwrap();
        // Windows may render well-known/account SIDs as SDDL aliases. Compare
        // the exact canonical DACL, not a numeric SID's spelling in full SDDL.
        let expected: LocalBox<SecurityDescriptor> = format!("D:P(A;;FA;;;{sid})").parse().unwrap();
        assert_eq!(canonical_dacl(&sd), canonical_dacl(&expected));
        assert_eq!(file.metadata().unwrap().len(), 0);
        assert_eq!(
            create_private(&parent, "private").unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        file.write_all(b"private bytes").unwrap();
        assert!(create_private(&parent, "../escape").is_err());
        discard(&file).unwrap();
        drop(file);
        drop(parent);
        assert!(!root.join("private").exists());
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn probe_delete_access_reports_sharing_violation_while_held_without_delete_share() {
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-probe-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("target"), b"held").unwrap();
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();
        assert_eq!(
            probe_delete_access(&parent, "../escape")
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidInput
        );
        // Read/write sharing only: the held handle withholds FILE_SHARE_DELETE, so the
        // DELETE probe can only fail its share check (32), never the ACL check (5).
        let holder = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(1 | 2)
            .open(root.join("target"))
            .unwrap();
        let held = probe_delete_access(&parent, "target").unwrap_err();
        assert_eq!(held.raw_os_error(), Some(32), "{held}");
        drop(holder);
        probe_delete_access(&parent, "target").unwrap();
        drop(parent);
        std::fs::remove_dir_all(&root).unwrap();
    }

    // Test-local fixture FFI: it only creates the EA set; the capture and
    // restore code under test never calls it, and the signature matches the
    // crate's own NtSetEaFile declaration exactly.
    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn NtSetEaFile(
            handle: HANDLE,
            status: *mut IoStatus,
            buffer: *const c_void,
            length: u32,
        ) -> i32;
    }
    fn probe_error(result: i32) -> io::Error {
        // SAFETY: total scalar conversion, no pointer arguments.
        io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(result) } as i32)
    }
    /// Build one FILE_FULL_EA_INFORMATION entry and set it on a file.
    fn set_ea(path: &std::path::Path, name: &[u8], value: &[u8]) -> io::Result<()> {
        let mut buffer = Vec::with_capacity(8 + name.len() + 1 + value.len());
        buffer.extend_from_slice(&0u32.to_le_bytes());
        buffer.push(0);
        buffer.push(name.len() as u8);
        buffer.extend_from_slice(&(value.len() as u16).to_le_bytes());
        buffer.extend_from_slice(name);
        buffer.push(0);
        buffer.extend_from_slice(value);
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)?;
        let mut status = IoStatus {
            status: 0,
            information: 0,
        };
        // SAFETY: borrowed handle; buffer and status outlive the call.
        let result = unsafe {
            NtSetEaFile(
                file.as_raw_handle(),
                &mut status,
                buffer.as_ptr().cast(),
                buffer.len() as u32,
            )
        };
        if result < 0 {
            return Err(probe_error(result));
        }
        Ok(())
    }
    #[test]
    fn user_extended_attributes_round_trip_instead_of_refusing_the_write() {
        // #874: files carrying user EAs were all refused; they must round-trip.
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-ea-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("tagged");
        std::fs::write(&path, b"payload").unwrap();
        set_ea(&path, b"dsh-ops.test", b"fixture")
            .expect("this volume must accept user EAs for the fixture");
        // NTFS folds user EA names to uppercase when storing and querying them.
        let observed = ea::capture(&File::open(&path).unwrap()).unwrap();
        assert_eq!(observed.entries.len(), 1);
        assert_eq!(observed.entries[0].name, b"DSH-OPS.TEST".to_vec());
        assert_eq!(observed.entries[0].value, b"fixture".to_vec());
        assert!(observed.kernel.is_empty());
        // #874: capture must describe the EA set instead of refusing the file.
        let file = File::open(&path).unwrap();
        assert!(
            VolumeCapabilities::query(&file)
                .unwrap()
                .extended_attributes()
        );
        let captured = Metadata::capture(&file).expect("user EAs must be captured, not rejected");
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();
        let mut staging = create_private(&parent, "staged").unwrap();
        staging.write_all(b"payload").unwrap();
        captured.restore(&staging).unwrap();
        captured.verify(&staging).unwrap();
        drop(staging);
        drop(file);
        let restored = ea::capture(&File::open(root.join("staged")).unwrap()).unwrap();
        assert_eq!(restored.entries.len(), 1);
        assert_eq!(restored.entries[0].name, b"DSH-OPS.TEST".to_vec());
        assert_eq!(restored.entries[0].value, b"fixture".to_vec());
        assert_eq!(std::fs::read(root.join("staged")).unwrap(), b"payload");
        drop(parent);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn kernel_named_eas_belong_to_the_kernel_not_user_mode() {
        // The $KERNEL.* namespace is kernel-owned. A user-mode NtSetEaFile with
        // such a name is either refused or silently dropped (observed here:
        // the call succeeds and nothing is stored), so real kernel EAs on disk
        // (EFS's PurgeEFSProxyCache, SmartLocker tags) can never be restored
        // from user mode. Capture therefore classifies them by name and the
        // publication reports each one; that classification and its warnings
        // are asserted in the ea:: unit tests (#874).
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-kernel-ea-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("kernel-tagged");
        std::fs::write(&path, b"payload").unwrap();
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();
        if let Err(refusal) = set_ea(&path, b"$KERNEL.SimTag", b"v") {
            // The kernel refused user-mode $KERNEL.* creation itself: that is
            // the documented reason no restore path can preserve them either.
            assert!(refusal.raw_os_error().is_some(), "{refusal}");
            drop(parent);
            std::fs::remove_dir_all(&root).unwrap();
            return;
        }
        // On this build the user-mode set reports success while the kernel
        // silently drops the reserved name: nothing exists to capture, and an
        // empty EA set must not be refused either.
        let observed = ea::capture(&File::open(&path).unwrap()).unwrap();
        assert!(
            observed.entries.is_empty() && observed.kernel.is_empty(),
            "the kernel must own the $KERNEL namespace: {observed:?}"
        );
        let file = File::open(&path).unwrap();
        let captured = Metadata::capture(&file).expect("an empty EA set must not be refused");
        assert!(captured.warnings().is_empty());
        let mut staging = create_private(&parent, "kernel-staged").unwrap();
        staging.write_all(b"payload").unwrap();
        captured.restore(&staging).unwrap();
        captured.verify(&staging).unwrap();
        drop(staging);
        drop(file);
        assert_eq!(
            std::fs::read(root.join("kernel-staged")).unwrap(),
            b"payload"
        );
        drop(parent);
        std::fs::remove_dir_all(&root).unwrap();
    }

    fn read_basic_info(file: &File) -> FILE_BASIC_INFO {
        let mut basic: FILE_BASIC_INFO = unsafe { zeroed() };
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                addr_of_mut!(basic).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        };
        assert_ne!(ok, 0);
        basic
    }

    #[test]
    fn replacing_mode_keeps_creation_attributes_and_ea_while_advancing_write_time() {
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-mtime-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("target.txt");
        std::fs::write(&path, b"AAAA").unwrap();
        let has_ea = set_ea(&path, b"dsh-ops.mtime", b"kept").is_ok();
        let writable = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        let mut seeded = read_basic_info(&writable);
        seeded.LastWriteTime -= 86_400 * 10_000_000;
        seeded.FileAttributes |= 0x2; // FILE_ATTRIBUTE_HIDDEN
        let ok = unsafe {
            SetFileInformationByHandle(
                writable.as_raw_handle(),
                FileBasicInfo,
                &seeded as *const _ as *const _,
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        };
        assert_ne!(ok, 0);
        drop(writable);

        let file = File::open(&path).unwrap();
        let before = read_basic_info(&file);
        let copy_meta = Metadata::capture(&file).unwrap();
        let replace_meta = Metadata::capture(&file)
            .unwrap()
            .with_timestamp_preservation(false);
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();

        for (name, bytes) in [("nonempty", b"BBBB" as &[u8]), ("empty", b"")] {
            let mut staged = create_private(&parent, name).unwrap();
            if !bytes.is_empty() {
                staged.write_all(bytes).unwrap();
            }
            replace_meta.restore(&staged).unwrap();
            let after = read_basic_info(&staged);
            assert_eq!(after.CreationTime, before.CreationTime);
            assert_eq!(after.FileAttributes, before.FileAttributes);
            assert!(
                after.LastWriteTime > before.LastWriteTime,
                "{name} must keep the new write timestamp instead of restoring stale mtime"
            );
            drop(staged);
            if has_ea {
                let eas = ea::capture(&File::open(root.join(name)).unwrap()).unwrap();
                assert_eq!(eas.entries[0].value, b"kept");
            }
        }

        let mut copied = create_private(&parent, "copied").unwrap();
        copied.write_all(b"AAAA").unwrap();
        copy_meta.restore(&copied).unwrap();
        let copied_basic = read_basic_info(&copied);
        assert_eq!(copied_basic.CreationTime, before.CreationTime);
        assert_eq!(copied_basic.LastWriteTime, before.LastWriteTime);
        drop(copied);
        drop(file);
        drop(parent);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn pinned_and_unpinned_attributes_survive_capture_and_restore() {
        // Regression for #1096: PINNED (0x80000) and UNPINNED (0x100000) are
        // retention hints, not storage semantics, so publication must keep them
        // instead of refusing the source as a special attribute.
        let root = std::env::temp_dir().join(format!(
            "dsh-metadata-attributes-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let parent = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(0x02000000)
            .open(&root)
            .unwrap();
        // Widening the whitelist must stay a deliberate list, not "accept every
        // attribute": encrypted and sparse files still describe storage a rename
        // cannot carry, so capture keeps refusing them.
        assert_ne!(0x4000 & !PRESERVED_ATTRIBUTES, 0); // FILE_ATTRIBUTE_ENCRYPTED
        assert_ne!(0x40 & !PRESERVED_ATTRIBUTES, 0); // FILE_ATTRIBUTE_SPARSE_FILE
        for (name, attribute) in [
            ("pinned", FILE_ATTRIBUTE_PINNED),
            ("unpinned", FILE_ATTRIBUTE_UNPINNED),
        ] {
            // The source keeps a distinct name: create_private refuses an existing
            // entry, so the staging file cannot reuse the source's name.
            let path = root.join(format!("{name}-source"));
            std::fs::write(&path, b"AAAA").unwrap();
            let writable = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
                .unwrap();
            let mut seeded = read_basic_info(&writable);
            // Keep ARCHIVE and add exactly one retention hint.
            seeded.FileAttributes = 0x20 | attribute;
            let ok = unsafe {
                SetFileInformationByHandle(
                    writable.as_raw_handle(),
                    FileBasicInfo,
                    &seeded as *const _ as *const _,
                    size_of::<FILE_BASIC_INFO>() as u32,
                )
            };
            assert_ne!(ok, 0, "{name} attribute fixture could not be created");
            drop(writable);
            let source = File::open(&path).unwrap();
            let captured = Metadata::capture(&source)
                .expect("PINNED/UNPINNED must be captured, not refused as special storage");
            let mut staged = create_private(&parent, &format!("{name}-staged")).unwrap();
            staged.write_all(b"BBBB").unwrap();
            // restore() ends in verify(), which compares FileAttributes exactly, so
            // this asserts both the restore and the verification path.
            captured.restore(&staged).unwrap();
            assert_eq!(
                read_basic_info(&staged).FileAttributes & attribute,
                attribute,
                "{name} attribute must survive publication"
            );
            drop(staged);
        }
        drop(parent);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
