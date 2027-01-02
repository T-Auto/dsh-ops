//! Capture, restore and verify the security and basic metadata an atomic
//! publish carries onto its replacement file.
use super::{VolumeCapabilities, control, descriptor, info, sddl, unsupported};
use crate::ea;
use std::{
    fs::File,
    io,
    mem::{size_of, zeroed},
    os::windows::io::AsRawHandle,
    ptr::addr_of_mut,
};
use windows_permissions::{LocalBox, SecurityDescriptor};
use windows_sys::Win32::{
    Security::{SetKernelObjectSecurity, SetSecurityDescriptorControl},
    Storage::FileSystem::{
        FILE_ATTRIBUTE_PINNED, FILE_ATTRIBUTE_UNPINNED, FILE_BASIC_INFO, FILE_STREAM_INFO,
        FileBasicInfo, FileStreamInfo, GetFileInformationByHandleEx, SetFileInformationByHandle,
    },
};

/// Basic attributes an atomic publish can carry onto its replacement file.
/// Anything outside this set (offline, encrypted, sparse, reparse point, ...)
/// describes storage the replacement would silently lose, so capture fails closed
/// instead of guessing. `PINNED` and `UNPINNED` are retention hints that
/// `SetFileInformationByHandle` round-trips, so they are preserved rather than
/// refused (#1096).
pub(crate) const PRESERVED_ATTRIBUTES: u32 = 0x1
    | 0x2
    | 0x4
    | 0x20
    | 0x80
    | 0x100
    | 0x2000
    | FILE_ATTRIBUTE_PINNED
    | FILE_ATTRIBUTE_UNPINNED;

/// Captures security and basic metadata supported by the source volume. Metadata
/// that genuinely exists but cannot be preserved still fails closed; capabilities
/// absent from the volume are reported as warnings instead.
pub struct Metadata {
    sd: Option<LocalBox<SecurityDescriptor>>,
    basic: FILE_BASIC_INFO,
    eas: ea::CapturedEas,
    warnings: Vec<String>,
    preserve_timestamps: bool,
}
impl Metadata {
    pub fn capture(file: &File) -> io::Result<Self> {
        let capabilities = VolumeCapabilities::query(file)?;
        // SAFETY: zero is a valid initial output struct; API writes its full size.
        let mut basic: FILE_BASIC_INFO = unsafe { zeroed() };
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                addr_of_mut!(basic).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if basic.FileAttributes & !PRESERVED_ATTRIBUTES != 0 {
            return Err(unsupported(
                "Special Windows storage attributes are not supported",
            ));
        }
        if capabilities.named_streams() {
            // SAFETY: aligned buffer is writable for its advertised byte size. The
            // only accepted record is one fixed, bounded unnamed data stream.
            let mut streams = vec![0u64; 8192];
            if unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileStreamInfo,
                    streams.as_mut_ptr().cast(),
                    (streams.len() * 8) as u32,
                )
            } == 0
            {
                let error = io::Error::last_os_error();
                if matches!(error.raw_os_error(), Some(234 | 122)) {
                    return Err(unsupported(
                        "Windows stream metadata exceeds the bounded capture budget",
                    ));
                }
                return Err(error);
            }
            // SAFETY: the aligned allocation holds a full FILE_STREAM_INFO; Windows
            // returned success, and name length/next offset are checked before use.
            let stream = unsafe { &*streams.as_ptr().cast::<FILE_STREAM_INFO>() };
            if stream.NextEntryOffset != 0 || stream.StreamNameLength != 14 {
                return Err(unsupported("Named Windows streams are not supported"));
            }
            // SAFETY: 14 name bytes fit in the 64KiB allocation after the fixed header.
            let name = unsafe { std::slice::from_raw_parts(stream.StreamName.as_ptr(), 7) };
            if name != "::$DATA".encode_utf16().collect::<Vec<_>>() {
                return Err(unsupported("Unknown Windows stream metadata"));
            }
        }
        // #874: user EAs are captured for an exact restore instead of refusing
        // the whole write; kernel-owned EAs degrade with named evidence.
        let eas = if capabilities.extended_attributes() {
            ea::capture(file)?
        } else {
            ea::CapturedEas::default()
        };
        let mut warnings = capabilities.warnings();
        warnings.extend(eas.warnings());
        Ok(Self {
            sd: if capabilities.persistent_acls() {
                Some(descriptor(file)?)
            } else {
                None
            },
            basic,
            eas,
            warnings,
            preserve_timestamps: true,
        })
    }
    /// Controls whether `LastWriteTime`, `LastAccessTime`, and `ChangeTime`
    /// are restored from the source handle instead of keeping the staged file's
    /// new write timestamp. `CreationTime` and `FileAttributes` stay preserved.
    pub fn with_timestamp_preservation(mut self, preserve: bool) -> Self {
        self.preserve_timestamps = preserve;
        self
    }
    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }
    pub fn has_persistent_acls(&self) -> bool {
        self.sd.is_some()
    }
    pub fn readonly(&self) -> bool {
        self.basic.FileAttributes & 1 != 0
    }
    pub fn restore(&self, file: &File) -> io::Result<()> {
        if let Some(sd) = &self.sd {
            let original_control = control(sd)?;
            let mut working: LocalBox<SecurityDescriptor> = sddl(sd)?.to_string_lossy().parse()?;
            // SAFETY: working is freshly allocated and exclusively owned here.
            // AR is an input request consumed by the kernel into AI.
            if unsafe {
                SetSecurityDescriptorControl(
                    &mut *working as *mut _ as *mut _,
                    0x0100,
                    if original_control & 0x0400 != 0 {
                        0x0100
                    } else {
                        0
                    },
                )
            } == 0
            {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: borrowed handle and OS-owned valid descriptor. No privilege is
            // enabled; inability to restore a different owner aborts publication.
            let result = unsafe {
                SetKernelObjectSecurity(
                    file.as_raw_handle(),
                    info().bits(),
                    &mut *working as *mut _ as *mut _,
                )
            };
            if result == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        let mut basic = self.basic;
        if !self.preserve_timestamps {
            // Zero tells SetFileInformationByHandle to leave the staged write/create
            // timestamps intact while still restoring CreationTime and FileAttributes.
            basic.LastAccessTime = 0;
            basic.LastWriteTime = 0;
            basic.ChangeTime = 0;
        }
        // SAFETY: FILE_BASIC_INFO is fully initialized and borrowed for the call.
        if unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileBasicInfo,
                &basic as *const _ as *const _,
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        // Restored before verification: the destination is our own staged file.
        ea::restore(file, &self.eas)?;
        self.verify(file)
    }
    pub fn verify(&self, file: &File) -> io::Result<()> {
        if let Some(sd) = &self.sd {
            let actual = descriptor(file)?;
            if actual.owner() != sd.owner()
                || actual.group() != sd.group()
                || sddl(&actual)? != sddl(sd)?
                || control(&actual)? != control(sd)?
            {
                return Err(unsupported(
                    "Windows owner/group/DACL/control preservation verification failed",
                ));
            }
        }
        // SAFETY: fixed-size initialized output for the borrowed live handle.
        let mut basic: FILE_BASIC_INFO = unsafe { zeroed() };
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileBasicInfo,
                addr_of_mut!(basic).cast(),
                size_of::<FILE_BASIC_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if basic.FileAttributes != self.basic.FileAttributes
            || basic.CreationTime != self.basic.CreationTime
            || (self.preserve_timestamps && basic.LastWriteTime != self.basic.LastWriteTime)
        {
            return Err(unsupported("Windows basic metadata verification failed"));
        }
        ea::verify(file, &self.eas)?;
        Ok(())
    }
}
