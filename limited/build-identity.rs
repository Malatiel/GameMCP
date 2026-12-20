//! Read a local executable's metadata for cache invalidation. The host checks
//! ownership and foreground state before passing the target PID. No path, file
//! bytes, process memory or process-specific identifier leaves this module.
use crate::win32::process::ProcessHandleGuard;
use crate::win32::safety::napi_safe_call;
use napi_derive::napi;
use std::os::windows::fs::MetadataExt;
use windows::core::PWSTR;
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_NATIVE, PROCESS_QUERY_LIMITED_INFORMATION,
};

fn local_path(image: &str) -> Option<String> {
    // Native paths expose the redirector even for drive-mapped shares. Accept
    // only disk volumes, including volumes mounted without a drive letter.
    let tail = image.strip_prefix(r"\Device\HarddiskVolume")?;
    let (volume, file) = tail.split_once('\\')?;
    if volume.is_empty() || !volume.bytes().all(|c| c.is_ascii_digit())
        || file.contains(['/', ':', '\0'])
        || file.split('\\').any(|p| matches!(p, "" | "." | ".."))
    {
        return None;
    }
    Some(format!(r"\\?\GLOBALROOT{image}"))
}

fn game_build(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let _guard = ProcessHandleGuard(handle);
    let mut buffer = vec![0u16; 32768];
    let mut size = buffer.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(handle, PROCESS_NAME_NATIVE, PWSTR(buffer.as_mut_ptr()), &mut size)
    }.ok()?;
    let image = String::from_utf16(buffer.get(..size as usize)?).ok()?;
    let info = std::fs::symlink_metadata(local_path(&image)?).ok()?;
    if !info.is_file() || info.last_write_time() == 0 || info.file_size() == 0 {
        return None;
    }
    Some(format!("f1-{:016x}-{:016x}", info.last_write_time(), info.file_size()))
}

// Missing or unsupported metadata must never be treated as a stable build.
#[napi]
pub fn win32_game_build(pid: u32) -> napi::Result<String> {
    napi_safe_call("win32_game_build", || Ok(game_build(pid).unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disk_paths_only() {
        assert_eq!(
            local_path(r"\Device\HarddiskVolume12\Игры\Example.exe").as_deref(),
            Some(r"\\?\GLOBALROOT\Device\HarddiskVolume12\Игры\Example.exe")
        );
        for path in [
            r"\Device\Mup\host\game.exe", r"\Device\LanmanRedirector\host\game.exe",
            r"\\host\share\game.exe", r"\Device\HarddiskVolume\game.exe",
            r"\Device\HarddiskVolume1\..\file", r"\Device\HarddiskVolume3\a:b",
        ] {
            assert!(local_path(path).is_none());
        }
    }

    #[test]
    fn build_matches_executable_metadata() {
        assert!(game_build(0).is_none());
        let info = std::fs::metadata(std::env::current_exe().unwrap()).unwrap();
        let expected = format!("f1-{:016x}-{:016x}", info.last_write_time(), info.file_size());
        assert_eq!(game_build(std::process::id()), Some(expected));
    }
}
