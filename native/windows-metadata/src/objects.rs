//! Private object creation under a held directory handle, and the DELETE probe
//! that separates a genuine ACL denial from transient sharing contention.
use super::{IoStatus, NtCreateFile, descriptor, discard, nt_error, sddl, unsupported};
use std::{
    fs::File,
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle},
    ptr::null_mut,
};
use winapi::shared::ntdef::{OBJECT_ATTRIBUTES, UNICODE_STRING};
use windows_permissions::{LocalBox, SecurityDescriptor};

/// A private cache directory, created relative to an already-held directory.
pub fn create_cache_object(
    parent: &File,
    name: &str,
    directory: bool,
    write_sid: Option<&str>,
) -> io::Result<File> {
    if let Some(capability) = write_sid {
        let _ = private_descriptor(Some(capability))?;
        // The envelope names the host's exact private-temp capability, and the held
        // parent must already grant it. Never synthesize workspace/public grants.
        let inherited = sddl(&*descriptor(parent)?)?
            .to_string_lossy()
            .split('(')
            .any(|ace| {
                let parts: Vec<_> = ace.trim_end_matches(')').split(';').collect();
                if parts.len() != 6 || parts[0] != "A" || parts[5] != capability {
                    return false;
                }
                let mask = if parts[2] == "FA" {
                    0x1f01ff
                } else {
                    u32::from_str_radix(parts[2].trim_start_matches("0x"), 16).unwrap_or(0)
                };
                mask & 0x116 == 0x116
            });
        if !inherited {
            return Err(unsupported(
                "Cache parent lacks the trusted private-temp write capability",
            ));
        }
    }
    create_private_object(parent, name, directory, write_sid, 7, true)
}
pub(crate) fn private_descriptor(
    write_sid: Option<&str>,
) -> io::Result<LocalBox<SecurityDescriptor>> {
    let sid = windows_permissions::utilities::current_process_sid()?;
    let extra = match write_sid {
        None => String::new(),
        Some(capability) => {
            let parts: Vec<_> = capability.split('-').collect();
            if parts.len() != 6
                || parts[..3] != ["S", "1", "4"]
                || parts[5] != "1"
                || !parts[3..5].iter().all(|part| {
                    part.parse::<u32>().is_ok_and(|value| {
                        value > 0 && value < 1 << 30 && value.to_string() == *part
                    })
                })
            {
                return Err(unsupported(
                    "Expected the host's private-temp capability SID",
                ));
            }
            format!("(A;;FA;;;{capability})")
        }
    };
    format!("D:P(A;;FA;;;{sid}){extra}").parse()
}
pub(crate) fn create_private_object(
    parent: &File,
    name: &str,
    directory: bool,
    write_sid: Option<&str>,
    share: u32,
    private_security: bool,
) -> io::Result<File> {
    if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || name == "." || name == ".." {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a single sibling name",
        ));
    }
    let private = if private_security {
        Some(private_descriptor(write_sid)?)
    } else {
        None
    };
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    let length = u16::try_from(wide.len() * 2)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Sibling name too long"))?;
    let mut unicode = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &mut unicode,
        Attributes: 0x40, // OBJ_CASE_INSENSITIVE
        SecurityDescriptor: private
            .as_ref()
            .map_or(null_mut(), |sd| &**sd as *const _ as *mut _),
        SecurityQualityOfService: null_mut(),
    };
    let mut handle = null_mut();
    let mut status = IoStatus {
        status: 0,
        information: 0,
    };
    // SAFETY: parent is borrowed for the syscall; unicode and descriptor storage
    // outlive the call. FILE_CREATE is exclusive; NON_DIRECTORY|OPEN_REPARSE_POINT
    // forbids traversal of the leaf. The returned handle is adopted exactly once.
    let result = unsafe {
        NtCreateFile(
            &mut handle,
            0xc00f0000 | 0x00100000, // GENERIC_READ|WRITE, STANDARD_RIGHTS_ALL, SYNCHRONIZE
            &attributes,
            &mut status,
            std::ptr::null(),
            if directory { 0x10 } else { 0x80 }, // DIRECTORY or NORMAL
            share, // publication excludes WRITE; cache retains READ|WRITE|DELETE
            2,     // FILE_CREATE (never overwrite)
            0x00200000 | (if directory { 0x1 } else { 0x40 }) | 0x20, // no-follow, object kind, synchronous
            std::ptr::null(),
            0,
        )
    };
    if result < 0 {
        return Err(nt_error(result));
    }
    // SAFETY: successful NtCreateFile transferred one live owned file handle.
    let file = unsafe { File::from_raw_handle(handle) };
    let verified = if private_security {
        verify_cache(&file, write_sid)
    } else {
        Ok(())
    };
    if let Err(error) = verified {
        let _ = discard(&file);
        return Err(error);
    }
    Ok(file)
}

/// Asks the volume whether this process could delete an existing sibling, without
/// unlinking anything: the returned handle is opened for `DELETE` and closed at once.
///
/// This is what separates a genuine ACL denial from transient contention. NT
/// evaluates `SeAccessCheck` before `IoCheckShareAccess`, so a target whose DACL
/// refuses `DELETE` answers `ERROR_ACCESS_DENIED` (5), while a target that is merely
/// open elsewhere without `FILE_SHARE_DELETE` answers `ERROR_SHARING_VIOLATION` (32).
pub fn probe_delete_access(parent: &File, name: &str) -> io::Result<()> {
    if name.is_empty() || name.contains(['/', '\\', ':', '\0']) || name == "." || name == ".." {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Expected a single sibling name",
        ));
    }
    let mut wide: Vec<u16> = name.encode_utf16().collect();
    let length = u16::try_from(wide.len() * 2)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "Sibling name too long"))?;
    let mut unicode = UNICODE_STRING {
        Length: length,
        MaximumLength: length,
        Buffer: wide.as_mut_ptr(),
    };
    let attributes = OBJECT_ATTRIBUTES {
        Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
        RootDirectory: parent.as_raw_handle(),
        ObjectName: &mut unicode,
        Attributes: 0x40, // OBJ_CASE_INSENSITIVE
        SecurityDescriptor: null_mut(),
        SecurityQualityOfService: null_mut(),
    };
    let mut handle = null_mut();
    let mut status = IoStatus {
        status: 0,
        information: 0,
    };
    // SAFETY: parent is borrowed for the syscall; unicode storage outlives the call.
    // FILE_OPEN never creates, truncates or writes; NON_DIRECTORY|OPEN_REPARSE_POINT
    // forbids traversing the leaf. The returned handle is adopted exactly once below.
    let result = unsafe {
        NtCreateFile(
            &mut handle,
            0x0001_0000, // DELETE
            &attributes,
            &mut status,
            std::ptr::null(),
            0,                    // file attributes are ignored by FILE_OPEN
            7,                    // FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
            1,                    // FILE_OPEN (never create or overwrite)
            0x0020_0000 | 0x0040, // no-follow, object kind
            std::ptr::null(),
            0,
        )
    };
    if result < 0 {
        return Err(nt_error(result));
    }
    // SAFETY: successful NtCreateFile transferred one live owned handle and closed it is
    // the only obligation left; the access was acquired for a probe, not to remove the link.
    drop(unsafe { File::from_raw_handle(handle) });
    Ok(())
}

/// Cache objects are private to the current user plus exactly the trusted temp capability.
pub fn verify_cache(file: &File, write_sid: Option<&str>) -> io::Result<()> {
    let private = private_descriptor(write_sid)?;
    let actual = descriptor(file)?;
    let actual_dacl = sddl(&actual)?
        .to_string_lossy()
        .split("D:")
        .nth(1)
        .unwrap_or("")
        .replace("AI", "");
    let expected = sddl(&private)?.to_string_lossy().into_owned();
    if actual_dacl != expected.trim_start_matches("D:") {
        return Err(unsupported("Private creation DACL verification failed"));
    }
    Ok(())
}
