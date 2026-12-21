//! One foreground action. The caller verifies the target and observed pixel area.
use crate::win32::handle::{hwnd_from_bigint, refused_or_null};
use crate::win32::safety::napi_safe_call;
use napi::bindgen_prelude::BigInt;
use napi_derive::napi;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MOUSEINPUT, MOUSE_EVENT_FLAGS,
    MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    VIRTUAL_KEY, VK_C, VK_CONTROL, VK_DOWN, VK_ESCAPE, VK_I, VK_LBUTTON, VK_LEFT, VK_LWIN,
    VK_M, VK_MBUTTON, VK_MENU, VK_RBUTTON, VK_RIGHT, VK_RWIN, VK_SHIFT, VK_SPACE, VK_UP,
    VK_XBUTTON1, VK_XBUTTON2, VK_A, KEYEVENTF_UNICODE, MOUSEEVENTF_WHEEL,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetCursorPos, GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId,
    WindowFromPoint, SetForegroundWindow, GA_ROOT, GUITHREADINFO,
};

fn keyboard_pair(vk: VIRTUAL_KEY) -> [INPUT; 2] {
    let flags = match vk {
        VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN => KEYEVENTF_EXTENDEDKEY,
        _ => KEYBD_EVENT_FLAGS::default(),
    };
    [flags, flags | KEYEVENTF_KEYUP].map(|dw_flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, dwFlags: dw_flags, ..Default::default() },
        },
    })
}

fn mouse_pair(down: MOUSE_EVENT_FLAGS, up: MOUSE_EVENT_FLAGS) -> [INPUT; 2] {
    [down, up].map(|dw_flags| INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dwFlags: dw_flags, ..Default::default() },
        },
    })
}

fn owned_by(hwnd: HWND, pid: f64) -> bool {
    let mut owner = 0;
    let thread = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut owner)) };
    thread != 0 && owner != 0 && f64::from(owner) == pid
}

fn held(vk: VIRTUAL_KEY) -> bool {
    unsafe { GetAsyncKeyState(i32::from(vk.0)) < 0 }
}

// One ordinary focus request. The OS may decline it. Never synthesize
// a global shortcut or attach input queues to force focus.
#[napi]
pub fn win32_limited_activate(hwnd: BigInt, pid: f64) -> napi::Result<bool> {
    napi_safe_call("win32_limited_activate", || {
        let target = hwnd_from_bigint(hwnd);
        if refused_or_null(target) || !owned_by(target,pid) ||
            [VK_SHIFT,VK_CONTROL,VK_MENU,VK_LWIN,VK_RWIN,VK_LBUTTON,VK_RBUTTON,VK_MBUTTON,
             VK_XBUTTON1,VK_XBUTTON2].into_iter().any(held) {
            return Ok(false);
        }
        Ok(unsafe { SetForegroundWindow(target) }.as_bool())
    })
}

fn belongs(h: HWND, target: HWND, pid: f64) -> bool {
    !refused_or_null(h) && owned_by(h, pid) && unsafe { GetAncestor(h, GA_ROOT) } == target
}

fn focused(target: HWND, pid: f64) -> Option<GUITHREADINFO> {
    ready(target,pid).ok()
}

fn ready(target: HWND, pid: f64) -> Result<GUITHREADINFO, &'static str> {
    if refused_or_null(target) || unsafe { GetForegroundWindow() } != target || !owned_by(target, pid) {
        return Err("target_inactive");
    }
    if [VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON,
        VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2].into_iter().any(held) {
        return Err("modifier_or_mouse_held");
    }
    let mut gui = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetGUIThreadInfo(0, &mut gui) }.is_err() || gui.hwndActive != target
        || !gui.hwndMenuOwner.0.is_null() || !gui.hwndMoveSize.0.is_null() {
        return Err("window_busy");
    }
    Ok(gui)
}

// Expose no key codes or pointer coordinates. A status never grants input.
#[napi]
pub fn win32_limited_ready(hwnd: BigInt, pid: f64) -> napi::Result<String> {
    napi_safe_call("win32_limited_ready", || {
        let state=match ready(hwnd_from_bigint(hwnd),pid) {
            Err(reason)=>reason,
            Ok(gui) if !gui.hwndCapture.0.is_null()=>"mouse_captured",
            Ok(_)=>"ready"
        };
        Ok(state.to_owned())
    })
}

fn valid_point(gui: &GUITHREADINFO, target: HWND, pid: f64, x:f64, y:f64) -> bool {
    let mut cursor = POINT::default();
    gui.hwndCapture.0.is_null() && unsafe { GetCursorPos(&mut cursor) }.is_ok()
        && f64::from(cursor.x) == x && f64::from(cursor.y) == y
        && belongs(unsafe { WindowFromPoint(cursor) }, target, pid)
}

fn search_text(text: &str) -> bool {
    (1..=45).contains(&text.chars().count())
        && text.chars().all(|c| matches!(c, 'a'..='z' | 'A'..='Z' | 'а'..='я' | 'А'..='Я'
            | 'ё' | 'Ё' | '0'..='9' | ' ' | '+' | '%' | '.' | '-'))
        && !text.trim().is_empty()
}

// Optional modifier down, key/button down, key/button up, modifier up, then pairs.
fn releases_after_partial(chord: bool, sent: usize, total: usize) -> std::ops::Range<usize> {
    if sent == 0 || sent >= total {return 0..0;}
    if chord && sent < 4 {
        return if sent == 2 {2..4} else {3..4};
    }
    if sent % 2 == 1 {sent..sent+1} else {0..0}
}

fn send_once(events: &[INPUT], chord: bool) -> bool {
    let size = size_of::<INPUT>() as i32;
    let sent = unsafe { SendInput(events, size) } as usize;
    for i in releases_after_partial(chord, sent, events.len()) {
        // Attempt modifier up even if the inner key/button release fails.
        unsafe { SendInput(&events[i..i+1], size) };
    }
    sent == events.len()
}

#[test]
fn partial_cleanup() {
    for (n,expected) in [0..0,3..4,2..4,3..4,0..0].into_iter().enumerate() {
        assert_eq!(releases_after_partial(true,n,4),expected);
    }
    for (n,expected) in [0..0,3..4,2..4,3..4,0..0,5..6,0..0,7..8,0..0].into_iter().enumerate() {
        assert_eq!(releases_after_partial(true,n,8),expected);
    }
    for (n,expected) in [0..0,1..2,0..0,3..4,0..0].into_iter().enumerate() {
        assert_eq!(releases_after_partial(false,n,4),expected);
    }
    assert!(releases_after_partial(false,0,1).is_empty());
    assert!(releases_after_partial(false,1,1).is_empty());
}

#[napi]
pub fn win32_limited_field(hwnd: BigInt, pid: f64, action: String, x: f64, y: f64,
    steps: f64, text: String) -> napi::Result<bool> {
    napi_safe_call("win32_limited_field", || {
        let target = hwnd_from_bigint(hwnd);
        let mut events = Vec::new();
        match action.as_str() {
            "wheel" if text.is_empty() && steps.fract() == 0. && (1.0..=5.0).contains(&steps.abs()) => {
                events.push(INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 {
                    mi: MOUSEINPUT { dwFlags: MOUSEEVENTF_WHEEL,
                        mouseData: (120 * steps as i32) as u32, ..Default::default() },
                }});
            }
            "text" | "replace" if steps == 0. && search_text(&text) => {
                if action == "replace" {
                    if held(VK_A) {return Ok(false);}
                    let [ctrl_down,ctrl_up] = keyboard_pair(VK_CONTROL);
                    let [a_down,a_up] = keyboard_pair(VK_A);
                    events.extend([ctrl_down,a_down,a_up,ctrl_up]);
                }
                for code in text.encode_utf16() {
                    for flags in [KEYEVENTF_UNICODE, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP] {
                        events.push(INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 {
                            ki: KEYBDINPUT { wScan: code, dwFlags: flags, ..Default::default() },
                        }});
                    }
                }
            }
            _ => return Ok(false),
        }
        let Some(gui) = focused(target,pid) else {return Ok(false)};
        if !belongs(gui.hwndFocus,target,pid) || !valid_point(&gui,target,pid,x,y)
            || unsafe { GetForegroundWindow() } != target || !owned_by(target,pid) {
            return Ok(false);
        }
        Ok(send_once(&events, action == "replace"))
    })
}

fn tap_events(key: &str) -> Option<(VIRTUAL_KEY, Vec<INPUT>)> {
    // A transfer can select one modifier and one mouse button. Keep the
    // button's virtual key so every combination takes the pointer checks.
    if let Some((prefix, button)) = key.split_once('-') {
        let modifier = match prefix {
            "mouse" => None,
            "ctrl" => Some(VK_CONTROL),
            "shift" => Some(VK_SHIFT),
            _ => return None,
        };
        let (vk, [down, up]) = match button {
            "left" => (VK_LBUTTON, mouse_pair(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)),
            "right" => (VK_RBUTTON, mouse_pair(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)),
            _ => return None,
        };
        return Some((vk, match modifier {
            Some(m) => {
                let [press, release] = keyboard_pair(m);
                vec![press, down, up, release]
            }
            None => vec![down, up],
        }));
    }
    let vk = match key {
        "i" => VK_I,
        "m" => VK_M,
        "c" => VK_C,
        "escape" => VK_ESCAPE,
        "space" => VK_SPACE,
        "up" => VK_UP,
        "down" => VK_DOWN,
        "left" => VK_LEFT,
        "right" => VK_RIGHT,
        _ => return None,
    };
    Some((vk, keyboard_pair(vk).to_vec()))
}

#[test]
fn limited_mouse_chords() {
    for (button, expected_vk, down, up) in [
        ("left", VK_LBUTTON, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        ("right", VK_RBUTTON, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
    ] {
        for (prefix, modifier) in [("ctrl", VK_CONTROL), ("shift", VK_SHIFT)] {
            let (vk, events) = tap_events(&format!("{prefix}-{button}")).unwrap();
            assert_eq!(vk, expected_vk);
            assert_eq!(events.iter().map(|e| e.r#type).collect::<Vec<_>>(),
                [INPUT_KEYBOARD, INPUT_MOUSE, INPUT_MOUSE, INPUT_KEYBOARD]);
            // The active union member for each event is checked above.
            unsafe {
                assert_eq!(events[0].Anonymous.ki.wVk, modifier);
                assert_eq!(events[0].Anonymous.ki.dwFlags, KEYBD_EVENT_FLAGS::default());
                assert_eq!(events[1].Anonymous.mi.dwFlags, down);
                assert_eq!(events[2].Anonymous.mi.dwFlags, up);
                assert_eq!(events[3].Anonymous.ki.wVk, modifier);
                assert_eq!(events[3].Anonymous.ki.dwFlags, KEYEVENTF_KEYUP);
            }
        }
    }
    for key in ["ctrl", "alt-left", "win-right", "ctrl-shift-left", "ctrl-i", "mouse-middle",
        "shift-up", "ctrl-right-left", "ctrl-mouse-left", "ctrl-", "-right", "SHIFT-right"] {
        assert!(tap_events(key).is_none());
    }
    for key in ["mouse-left", "mouse-right", "i", "m", "c", "escape", "space", "up", "down", "left", "right"] {
        assert_eq!(tap_events(key).unwrap().1.len(), 2);
    }
}

/// True means all events entered the input queue. Windows can still switch
/// windows between these checks and delivery. Never retry a failed press.
#[napi]
pub fn win32_limited_tap(hwnd: BigInt, pid: f64, key: String, x: f64, y: f64) -> napi::Result<bool> {
    napi_safe_call("win32_limited_tap", || {
        let target = hwnd_from_bigint(hwnd);
        let Some((vk, events)) = tap_events(&key) else {return Ok(false)};
        let Some(gui) = focused(target,pid) else {return Ok(false)};
        if held(vk) {return Ok(false);}
        if matches!(vk, VK_LBUTTON | VK_RBUTTON) {
            if !valid_point(&gui,target,pid,x,y) {
                return Ok(false);
            }
        } else if !belongs(gui.hwndFocus,target,pid) {
            return Ok(false);
        }
        if !owned_by(target, pid) || unsafe { GetForegroundWindow() } != target {
            return Ok(false);
        }
        Ok(send_once(&events, events.len() == 4))
    })
}
