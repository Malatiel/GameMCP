//! ADR-027 — Windows.Graphics.Capture (WGC) capture layer.
//!
//! Captures the *real* pixels of a window from the DWM composition surface,
//! filling the structural gap left by PrintWindow (returns black for GPU-
//! composited windows: Chrome / Electron / WinUI3) and BitBlt (can only read
//! on-screen, non-occluded windows). WGC reads what the compositor actually
//! shows, so it works for occluded and GPU-composited windows.
//!
//! ## Threading (ADR-027 D2 / §6.2)
//! A single dedicated worker thread (the `desktop-wgc` thread, same shape as
//! the Desktop Duplication worker in `src/duplication/thread.rs`) owns the
//! D3D11 device + immediate context + WinRT `IDirect3DDevice` and reuses them
//! across captures (R2/AC2). It is required — not merely convenient — because
//! windows-rs 0.62 raw COM interface wrappers (`ID3D11Device`, …) are **not**
//! `Send`/`Sync`, so they cannot be shared through a `Mutex`/`OnceLock`. The
//! napi `AsyncTask` (a libuv worker) marshals a capture *request*
//! (`hwnd` as `usize` + opts) over a crossbeam channel and blocks on the reply
//! (`Result<WgcFrame, String>` — `Vec<u8>` is `Send`, no COM crosses threads).
//!
//! Single grabs poll a fresh `CreateFreeThreaded` pool. An adaptive survey
//! keeps its own pool on this worker until close, error or a bounded timeout.
//! Its FrameArrived callback only wakes the worker.
//!
//! ## Pixel contract (ADR-027 D4)
//! Output is RGBA, top-down, opaque alpha, cropped to the frame's `ContentSize`
//! (NOT the frame-pool surface size, which may be padded). The returned buffer
//! always satisfies `data.len() == width * height * 4`.

#![cfg(windows)]

use std::sync::OnceLock;
use std::time::{Duration, Instant};

use crossbeam_channel::{bounded, Receiver, RecvTimeoutError, Sender};
use napi::bindgen_prelude::{AsyncTask, BigInt, Buffer};
use napi::{Env, Task};
use napi_derive::napi;

use windows::core::Interface;
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

use super::types::{NativeWgcCaptureOptions, NativeWgcResult};

// ─── Public value types ──────────────────────────────────────────────────────

/// Failure modes for a WGC capture attempt. Every variant means "WGC could not
/// produce a trustworthy frame; the TS ladder should fall to the next rung
/// (PrintWindow / BitBlt)".
#[derive(Debug)]
pub enum WgcError {
    /// `GraphicsCaptureSession::IsSupported()` is false (WGC needs Win10 1903+).
    Unsupported,
    /// `CreateForWindow` failed — window is gone or not capturable.
    InvalidWindow,
    /// An observed change of the active survey target is terminal.
    TargetChanged,
    /// No frame arrived within the timeout (idle / never-composited window).
    NoFrame,
    /// A windows-rs / COM call failed (device-level; the worker drops its
    /// cached device so the next call rebuilds it).
    Win(windows::core::Error),
    /// Any other invariant violation (e.g. zero-sized content).
    Other(String),
}

impl std::fmt::Display for WgcError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WgcError::Unsupported => write!(f, "WGC unsupported on this OS"),
            WgcError::InvalidWindow => write!(f, "WGC CreateForWindow failed"),
            WgcError::TargetChanged => write!(f, "WGC survey target changed"),
            WgcError::NoFrame => write!(f, "WGC produced no frame within timeout"),
            WgcError::Win(e) => write!(f, "WGC win32 error: {e}"),
            WgcError::Other(s) => write!(f, "WGC error: {s}"),
        }
    }
}

impl From<windows::core::Error> for WgcError {
    fn from(e: windows::core::Error) -> Self {
        WgcError::Win(e)
    }
}

/// A captured frame: RGBA, top-down, `data.len() == width * height * 4`.
pub struct WgcFrame {
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Per-capture knobs (Copy — cheap to thread through the channel and reuse).
#[derive(Clone, Copy)]
pub struct WgcCaptureOptions {
    /// Include the mouse cursor in the capture (default false).
    pub include_cursor: bool,
    /// Suppress the yellow capture border (Win11 ≥ 20348 only; best-effort —
    /// silently ignored on older builds, ADR-027 D5).
    pub remove_border: bool,
    /// Total time to wait for a fresh frame before giving up.
    pub timeout_ms: u32,
}

impl Default for WgcCaptureOptions {
    fn default() -> Self {
        WgcCaptureOptions {
            include_cursor: false,
            remove_border: true,
            timeout_ms: 1500,
        }
    }
}

/// Clamp range for the drain timeout — guards against a caller passing a value
/// that would wedge the single worker for an unreasonable span (Opus review P3).
const WGC_MIN_TIMEOUT_MS: u32 = 100;
const WGC_MAX_TIMEOUT_MS: u32 = 30_000;

impl From<Option<NativeWgcCaptureOptions>> for WgcCaptureOptions {
    fn from(opts: Option<NativeWgcCaptureOptions>) -> Self {
        let d = WgcCaptureOptions::default();
        match opts {
            None => d,
            Some(o) => WgcCaptureOptions {
                include_cursor: o.include_cursor.unwrap_or(d.include_cursor),
                remove_border: o.remove_border.unwrap_or(d.remove_border),
                timeout_ms: o
                    .timeout_ms
                    .unwrap_or(d.timeout_ms)
                    .clamp(WGC_MIN_TIMEOUT_MS, WGC_MAX_TIMEOUT_MS),
            },
        }
    }
}

/// Whether WGC is available on this OS at all (Win10 1903+). Must be called on
/// a COM-initialised thread (the worker is MTA-initialised). The capability is
/// fixed for the process, so cache it after the first probe (Opus review P3).
fn is_supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| GraphicsCaptureSession::IsSupported().unwrap_or(false))
}

// ─── RAII close-guards (ADR-027 D6 cleanup uniformity, Opus review P2) ─────────
// WGC objects implement WinRT `IClosable`. Dropping them already calls Release
// but explicit `Close()` is the documented disposal. Wrapping pool/session/frame
// in guards makes teardown uniform on EVERY exit path — including the `?`
// early-returns between frame acquisition and the end of the function — mirroring
// the RAII guard style in `gdi.rs` (DcGuard / BitmapGuard / SelectGuard). Drop is
// LIFO, so declaring pool → session → frame tears down frame → session → pool,
// the correct order.

struct PoolGuard(Direct3D11CaptureFramePool);
impl Drop for PoolGuard {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}
impl std::ops::Deref for PoolGuard {
    type Target = Direct3D11CaptureFramePool;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

struct SessionGuard(GraphicsCaptureSession);
impl Drop for SessionGuard {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}
impl std::ops::Deref for SessionGuard {
    type Target = GraphicsCaptureSession;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

struct FrameGuard(Direct3D11CaptureFrame);
impl Drop for FrameGuard {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}
impl std::ops::Deref for FrameGuard {
    type Target = Direct3D11CaptureFrame;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

// ─── Reusable device bundle (lives on the worker thread only) ─────────────────

/// D3D11 device + immediate context + WinRT device, created once and reused
/// across captures. Never crosses a thread boundary (raw COM is not `Send`).
struct WgcDevice {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    rt_device: IDirect3DDevice,
}

fn build_device() -> Result<WgcDevice, WgcError> {
    unsafe {
        // BGRA support is mandatory for the WinRT D3D interop. Default hardware
        // adapter (null adapter → DriverType HARDWARE), matching the WGC sample.
        let mut device_opt: Option<ID3D11Device> = None;
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device_opt),
            None,
            None,
        )?;
        let device = device_opt.ok_or_else(|| WgcError::Other("D3D11 device null".into()))?;
        let context: ID3D11DeviceContext = device.GetImmediateContext()?;
        let dxgi_device: IDXGIDevice = device.cast()?;
        let inspectable = CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device)?;
        let rt_device: IDirect3DDevice = inspectable.cast()?;
        Ok(WgcDevice {
            device,
            context,
            rt_device,
        })
    }
}

// Struct fields drop in declaration order. Unsubscribe first, then close
// the session before its pool, including when StartCapture fails.
struct CaptureSource {
    session: SessionGuard,
    pool: PoolGuard,
    subscription: Option<i64>,
}

impl Drop for CaptureSource {
    fn drop(&mut self) {
        if let Some(token) = self.subscription {
            let _ = self.pool.RemoveFrameArrived(token);
        }
    }
}

fn open_source(
    dev: &WgcDevice,
    hwnd: HWND,
    opts: WgcCaptureOptions,
    wake: Option<Sender<()>>,
) -> Result<CaptureSource, WgcError> {
    unsafe {
        // 1. GraphicsCaptureItem for this window (per-window — never locks the
        //    whole output, so it doesn't collide with DXGI duplication, §4).
        let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        let item: GraphicsCaptureItem = interop
            .CreateForWindow(hwnd)
            .map_err(|_| WgcError::InvalidWindow)?;
        let item_size = item.Size()?;
        if item_size.Width <= 0 || item_size.Height <= 0 {
            return Err(WgcError::Other(format!(
                "WGC item size invalid: {}x{}",
                item_size.Width, item_size.Height
            )));
        }

        // 2. Free-threaded frame pool (no message pump needed) + session. Both
        //    are RAII-guarded (PoolGuard/SessionGuard) so Close() runs on every
        //    exit path below, including the `?` early-returns (Opus review P2).
        let pool = PoolGuard(Direct3D11CaptureFramePool::CreateFreeThreaded(
            &dev.rt_device,
            DirectXPixelFormat::B8G8R8A8UIntNormalized,
            2,
            item_size,
        )?);
        let session = SessionGuard(pool.CreateCaptureSession(&item)?);

        // Feature-detect knobs (ADR-027 D5): both exist in the API surface but
        // may throw on older builds — ignore failures and degrade.
        if !opts.include_cursor {
            let _ = session.SetIsCursorCaptureEnabled(false);
        }
        if opts.remove_border {
            let _ = session.SetIsBorderRequired(false);
        }

        let mut source = CaptureSource { session, pool, subscription: None };
        if let Some(tx) = wake {
            source.subscription = Some(source.pool.FrameArrived(&TypedEventHandler::new(
                move |_, _| {
                    // Coalesce notifications. The pool owns the frames and
                    // the worker drains it, even if a notification is late.
                    let _ = tx.try_send(());
                    Ok(())
                },
            ))?);
        }
        source.session.StartCapture()?;
        Ok(source)
    }
}

fn capture_with_device(
    dev: &WgcDevice,
    hwnd: HWND,
    opts: WgcCaptureOptions,
) -> Result<WgcFrame, WgcError> {
    let source = open_source(dev, hwnd, opts, None)?;
    let pool = &source.pool;
    {

        // 3. Drain. The first frame after StartCapture can be stale; poll until
        //    a frame appears, then wait briefly and take the freshest buffered
        //    frame. `TryGetNextFrame` returns Err when the pool is momentarily
        //    empty (null → E_POINTER), which we treat as "not ready yet".
        //    Intermediate frames are Dropped (Release) here, recycling the
        //    pool's 2 buffers; only the chosen frame is Close-guarded.
        let deadline = Instant::now() + Duration::from_millis(opts.timeout_ms as u64);
        let mut latest: Option<Direct3D11CaptureFrame> = None;
        loop {
            while let Ok(f) = pool.TryGetNextFrame() {
                latest = Some(f);
            }
            if latest.is_some() {
                std::thread::sleep(Duration::from_millis(20));
                while let Ok(f) = pool.TryGetNextFrame() {
                    latest = Some(f);
                }
                break;
            }
            if Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        // Guard the chosen frame; the pool/session guards close on scope exit, so
        // the NoFrame path needs no manual cleanup.
        let frame = FrameGuard(latest.ok_or(WgcError::NoFrame)?);
        read_frame(dev, &frame)
    }
}

fn read_frame(dev: &WgcDevice, frame: &Direct3D11CaptureFrame) -> Result<WgcFrame, WgcError> {
    unsafe {
        // 4. Content size (real captured pixels) — NOT item.Size(), which can
        //    be padded (ADR-027 D4).
        let content = frame.ContentSize()?;

        // 5. Frame surface → ID3D11Texture2D via the DXGI interface-access shim.
        let surface = frame.Surface()?;
        let access: IDirect3DDxgiInterfaceAccess = surface.cast()?;
        let texture: ID3D11Texture2D = access.GetInterface()?;

        // 6. Staging copy so the CPU can read it.
        let mut desc = D3D11_TEXTURE2D_DESC::default();
        texture.GetDesc(&mut desc);
        let surface_w = desc.Width;
        let surface_h = desc.Height;
        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.MiscFlags = 0;
        let mut staging_opt: Option<ID3D11Texture2D> = None;
        dev.device
            .CreateTexture2D(&desc, None, Some(&mut staging_opt))?;
        let staging = staging_opt.ok_or_else(|| WgcError::Other("staging texture null".into()))?;

        dev.context.CopyResource(&staging, &texture);

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        dev.context
            .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))?;

        // 7. Crop to content size, BGRA → RGBA, opaque alpha (top-down).
        let content_w = (content.Width.max(0) as u32).min(surface_w);
        let content_h = (content.Height.max(0) as u32).min(surface_h);
        if content_w == 0 || content_h == 0 {
            dev.context.Unmap(&staging, 0);
            // pool/session/frame guards close on scope exit.
            return Err(WgcError::Other("WGC content size zero".into()));
        }
        let row_pitch = mapped.RowPitch as usize;
        let src = mapped.pData as *const u8;
        let mut out = vec![0u8; content_w as usize * content_h as usize * 4];
        for y in 0..content_h as usize {
            let src_row = src.add(y * row_pitch);
            let dst_off = y * content_w as usize * 4;
            for x in 0..content_w as usize {
                let s = src_row.add(x * 4);
                let b = *s;
                let g = *s.add(1);
                let r = *s.add(2);
                let o = dst_off + x * 4;
                out[o] = r;
                out[o + 1] = g;
                out[o + 2] = b;
                out[o + 3] = 255;
            }
        }
        dev.context.Unmap(&staging, 0);

        // pool/session/frame guards close on scope exit (LIFO: frame → session
        // → pool), so no manual Close() is needed here.
        debug_assert_eq!(out.len(), content_w as usize * content_h as usize * 4);
        Ok(WgcFrame {
            data: out,
            width: content_w,
            height: content_h,
        })
    }
}

// ─── One foreground survey ────────────────────────────────────────────────────

// SystemRelativeTime is QPC in 100 ns units. Match the kernel32 bindings in
// windows-rs without enabling the full Win32_System_Performance feature.
#[link(name = "kernel32")]
unsafe extern "system" {
    fn QueryPerformanceCounter(value: *mut i64) -> i32;
    fn QueryPerformanceFrequency(value: *mut i64) -> i32;
}

fn qpc_100ns(count: i64, frequency: i64) -> Option<i64> {
    if count < 0 || frequency <= 0 {
        return None;
    }
    // Round up the barrier. A frame at the boundary cannot prove freshness.
    let hz = i128::from(frequency);
    ((i128::from(count) * 10_000_000 + hz - 1) / hz).try_into().ok()
}

fn qpc_now() -> Result<i64, WgcError> {
    let (mut count, mut frequency) = (0, 0);
    // SAFETY: both out pointers are valid aligned LARGE_INTEGER storage.
    if unsafe { QueryPerformanceFrequency(&mut frequency) != 0 && QueryPerformanceCounter(&mut count) != 0 }
        && let Some(time) = qpc_100ns(count, frequency)
    {
        return Ok(time);
    }
    Err(WgcError::Other("QPC unavailable".into()))
}

#[derive(PartialEq, Eq)]
struct SurveyKey {
    token: String,
    hwnd_raw: usize,
    pid: u32,
}

impl SurveyKey {
    fn check(&self) -> Result<HWND, WgcError> {
        let hwnd = HWND(self.hwnd_raw as *mut std::ffi::c_void);
        let mut pid = 0;
        // SAFETY: the OS validates the handle and writes to local storage.
        unsafe {
            if GetForegroundWindow() != hwnd
                || GetWindowThreadProcessId(hwnd, Some(&mut pid)) == 0
                || pid != self.pid
            {
                return Err(WgcError::TargetChanged);
            }
        }
        Ok(hwnd)
    }
}

const SURVEY_IDLE: Duration = Duration::from_secs(2);
const SURVEY_LIMIT: Duration = Duration::from_secs(32);

// On some compositors a new frame carries a presentation timestamp a few
// milliseconds ahead of the CPU. Never publish it until the counter catches
// up. A larger clock mismatch is a reason to fall back to single captures.
fn presentation_delay(stamp: i64, sampled: i64) -> Result<Duration, WgcError> {
    let ahead = stamp.saturating_sub(sampled).max(0);
    if ahead > 200_000 {
        return Err(WgcError::Other("Invalid WGC timestamp".into()));
    }
    Ok(Duration::from_nanos(ahead as u64 * 100))
}

struct Survey {
    key: SurveyKey,
    source: CaptureSource,
    wake: Receiver<()>,
    last_time: i64,
    expires: Instant,
    idle: Instant,
}

impl Survey {
    fn open(dev: &WgcDevice, key: SurveyKey) -> Result<Self, WgcError> {
        let now = Instant::now();
        let (tx, wake) = bounded(1);
        let source = open_source(dev, key.check()?, WgcCaptureOptions::default(), Some(tx))?;
        Ok(Self {
            key, source, wake, last_time: 0,
            expires: now + SURVEY_LIMIT,
            idle: now + SURVEY_IDLE,
        })
    }

    fn frame(&mut self, dev: &WgcDevice, barrier: i64, deadline: Instant) -> Result<WgcFrame, WgcError> {
        let deadline = deadline.min(self.expires);
        // Do not mistake an already queued frame with a leading presentation
        // timestamp for a new frame after an input. Drain the two pool slots.
        for _ in 0..2 {
            let Ok(frame) = self.source.pool.TryGetNextFrame() else { break };
            drop(FrameGuard(frame));
        }
        let after = barrier.max(self.last_time).max(qpc_now()?);
        loop {
            if Instant::now() >= deadline {
                return Err(WgcError::NoFrame);
            }
            self.key.check()?;
            if let Ok(frame) = self.source.pool.TryGetNextFrame() {
                let frame = FrameGuard(frame);
                let stamp = frame.SystemRelativeTime()?.Duration;
                if stamp <= after {
                    continue;
                }
                presentation_delay(stamp, qpc_now()?)?;
                let result = read_frame(dev, &frame)?;
                let delay = presentation_delay(stamp, qpc_now()?)?;
                if !delay.is_zero() {
                    if Instant::now() + delay >= deadline {
                        return Err(WgcError::NoFrame);
                    }
                    std::thread::sleep(delay);
                    if stamp > qpc_now()? {
                        return Err(WgcError::NoFrame);
                    }
                }
                self.key.check()?;
                let now = Instant::now();
                if now >= deadline {
                    return Err(WgcError::NoFrame);
                }
                self.last_time = stamp;
                self.idle = now + SURVEY_IDLE;
                return Ok(result);
            }
            // A notification may describe a frame just drained. Always
            // check the pool again, keeping the original absolute deadline.
            self.wake.recv_deadline(deadline).map_err(|_| WgcError::NoFrame)?;
        }
    }
}

// ─── Dedicated worker thread ──────────────────────────────────────────────────

enum WgcCmd {
    Capture {
        hwnd_raw: usize,
        opts: WgcCaptureOptions,
        reply: Sender<Result<WgcFrame, String>>,
    },
    SurveyFrame {
        key: SurveyKey,
        deadline: Instant,
        reply: Sender<Result<WgcFrame, String>>,
    },
    SurveyClose {
        token: String,
        reply: Sender<()>,
    },
}

struct WgcWorker {
    tx: Sender<WgcCmd>,
}

static WGC_WORKER: OnceLock<WgcWorker> = OnceLock::new();

/// Lazily spawn (once) and return the process-wide WGC worker. The thread is
/// idle (blocked on `recv`) when no capture is in flight, like the duplication
/// thread.
fn worker() -> &'static WgcWorker {
    WGC_WORKER.get_or_init(|| {
        let (tx, rx) = bounded::<WgcCmd>(32);
        let spawned = std::thread::Builder::new()
            .name("desktop-wgc".into())
            .spawn(move || {
                // WGC / WinRT activation needs a COM-initialised thread. MTA
                // matches the free-threaded frame pool (no message pump).
                unsafe {
                    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                }
                let mut dev: Option<WgcDevice> = None;
                let mut survey: Option<Survey> = None;
                loop {
                    let cmd = if let Some(active) = &survey {
                        match rx.recv_deadline(active.idle.min(active.expires)) {
                            Ok(cmd) => cmd,
                            Err(RecvTimeoutError::Disconnected) => break,
                            Err(RecvTimeoutError::Timeout) => {
                                survey = None;
                                continue;
                            }
                        }
                    } else {
                        let Ok(cmd) = rx.recv() else { break };
                        cmd
                    };
                    match cmd {
                        WgcCmd::SurveyClose { token, reply } => {
                            if survey.as_ref().is_some_and(|s| s.key.token == token) {
                                survey = None;
                            }
                            // Acknowledge only after the pool and session close.
                            let _ = reply.send(());
                        }
                        WgcCmd::SurveyFrame { key, deadline, reply } => {
                            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                run_survey(&mut dev, &mut survey, key, deadline)
                            })).unwrap_or_else(|_| Err(WgcError::Other("WGC survey panicked".into())));
                            if result.is_err() {
                                survey = None;
                                dev = None;
                            }
                            if reply.send(result.map_err(|e| e.to_string())).is_err() {
                                survey = None;
                            }
                        }
                        WgcCmd::Capture {
                            hwnd_raw,
                            opts,
                            reply,
                        } => {
                            survey = None;
                            // Defensive: a panic in capture (a bug) must not
                            // permanently wedge the worker. catch_unwind keeps
                            // the thread alive; the cached device is dropped
                            // since its state is unknown after an unwind. Same
                            // boundary philosophy as napi_safe_call for sync
                            // exports.
                            let result = match std::panic::catch_unwind(
                                std::panic::AssertUnwindSafe(|| {
                                    run_capture(&mut dev, hwnd_raw, opts)
                                }),
                            ) {
                                Ok(r) => r,
                                Err(_) => {
                                    dev = None;
                                    Err("WGC capture panicked".to_string())
                                }
                            };
                            let _ = reply.send(result);
                        }
                    }
                }
            });
        if let Err(e) = spawned {
            // Spawn failure is extraordinary; surface it on the first capture
            // via a closed channel (recv error → "worker unavailable").
            eprintln!("[wgc] worker thread spawn failed: {e}");
        }
        WgcWorker { tx }
    })
}

/// Worker-thread capture body: ensure a device (rebuild if a prior device-level
/// error invalidated it), capture, and stringify the error for the channel.
fn run_capture(
    dev: &mut Option<WgcDevice>,
    hwnd_raw: usize,
    opts: WgcCaptureOptions,
) -> Result<WgcFrame, String> {
    let d = ensure_device(dev).map_err(|e| e.to_string())?;
    let hwnd = HWND(hwnd_raw as *mut std::ffi::c_void);
    match capture_with_device(d, hwnd, opts) {
        Ok(f) => Ok(f),
        Err(e) => {
            // A device-level COM error (e.g. device removed / reset) means the
            // cached device may be dead — drop it so the next call rebuilds.
            // InvalidWindow / NoFrame / Other keep the (healthy) device.
            if matches!(e, WgcError::Win(_)) {
                *dev = None;
            }
            Err(e.to_string())
        }
    }
}

fn ensure_device(dev: &mut Option<WgcDevice>) -> Result<&WgcDevice, WgcError> {
    if !is_supported() {
        return Err(WgcError::Unsupported);
    }
    if dev.is_none() {
        *dev = Some(build_device()?);
    }
    Ok(dev.as_ref().expect("device just ensured"))
}

fn run_survey(
    dev: &mut Option<WgcDevice>,
    survey: &mut Option<Survey>,
    key: SurveyKey,
    deadline: Instant,
) -> Result<WgcFrame, WgcError> {
    if Instant::now() >= deadline {
        return Err(WgcError::NoFrame);
    }
    // Sample on the worker after the caller has finished the preceding move,
    // before startup so that a first frame generated during startup is valid.
    let barrier = qpc_now()?;
    let device = ensure_device(dev)?;
    let active = match survey {
        Some(active) if active.key == key => active,
        Some(_) => return Err(WgcError::TargetChanged),
        None => survey.insert(Survey::open(device, key)?),
    };
    active.frame(device, barrier, deadline)
}

/// Send a capture request to the worker and block for the reply. Called from a
/// libuv worker thread (inside `AsyncTask::compute`), so blocking is fine.
pub fn capture_via_worker(hwnd_raw: usize, opts: WgcCaptureOptions) -> Result<WgcFrame, String> {
    let (reply_tx, reply_rx) = bounded::<Result<WgcFrame, String>>(1);
    worker()
        .tx
        .send(WgcCmd::Capture {
            hwnd_raw,
            opts,
            reply: reply_tx,
        })
        .map_err(|_| "WGC worker unavailable".to_string())?;
    // Bound the wait so a wedged capture can't pin the libuv worker forever.
    // The single worker serialises captures, so allow for one in-flight capture
    // ahead of us plus our own (2× drain budget) + a fixed slack. `timeout_ms`
    // is clamped ≤30s upstream, so this wait is ≤63s. Captures are human-paced
    // (the Phase 2 ladder fires them per screenshot, not in bursts); if many
    // libuv threads ever issue WGC captures concurrently a valid one could be
    // mis-reported as timed-out → harmless extra PrintWindow fallback, never a
    // crash (Opus review P3, accepted for the human-paced caller profile).
    let wait = Duration::from_millis(opts.timeout_ms as u64 * 2 + 3000);
    match reply_rx.recv_timeout(wait) {
        Ok(r) => r,
        Err(_) => Err("WGC worker timed out".to_string()),
    }
}

// ─── napi surface ─────────────────────────────────────────────────────────────

pub enum Win32WgcCaptureTask {
    Single {
        hwnd_raw: Option<usize>,
        opts: WgcCaptureOptions,
    },
    Survey {
        frames: Receiver<Result<WgcFrame, String>>,
        deadline: Instant,
    },
}

impl Task for Win32WgcCaptureTask {
    type Output = NativeWgcResult;
    type JsValue = NativeWgcResult;

    fn compute(&mut self) -> napi::Result<Self::Output> {
        let frame = match self {
            Self::Single { hwnd_raw, opts } => {
                let raw = hwnd_raw.ok_or_else(super::handle::not_a_handle)?;
                capture_via_worker(raw, *opts)
            }
            Self::Survey { frames, deadline } => frames
                .recv_deadline(*deadline + Duration::from_millis(250))
                .map_err(|_| napi::Error::from_reason("WGC survey worker timed out"))?,
        }.map_err(napi::Error::from_reason)?;
        Ok(NativeWgcResult {
            data: Buffer::from(frame.data),
            width: frame.width,
            height: frame.height,
        })
    }

    fn resolve(&mut self, _env: Env, output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(output)
    }
}

/// Capture a window via Windows.Graphics.Capture. Returns a Promise; the
/// capture runs on the dedicated `desktop-wgc` worker thread (device reused),
/// dispatched from a libuv worker so the V8 main thread is never blocked.
///
/// Rejects (napi error, reason string) when WGC can't produce a trustworthy
/// frame — the TS capture ladder interprets the reason and falls back to
/// PrintWindow / BitBlt.
#[napi]
pub fn win32_wgc_capture_window(
    hwnd: BigInt,
    opts: Option<NativeWgcCaptureOptions>,
) -> AsyncTask<Win32WgcCaptureTask> {
    // internal #303 — the shared rule; a value that names no window fails in compute, as capture errors do.
    AsyncTask::new(Win32WgcCaptureTask::Single {
        hwnd_raw: super::handle::handle_value(&hwnd).map(|v| v as usize),
        opts: opts.into(),
    })
}

fn valid_token(token: &str) -> bool {
    token.len() == 24 && token.bytes().all(|c| c.is_ascii_hexdigit())
}

/// Lazily open a per-survey capture session. Queue from the calling thread
/// so a following close cannot overtake the frame on the libuv thread pool.
#[napi]
pub fn win32_wgc_survey_frame(
    hwnd: BigInt,
    pid: f64,
    token: String,
    timeout_ms: f64,
) -> napi::Result<AsyncTask<Win32WgcCaptureTask>> {
    let hwnd_raw = super::handle::handle_value(&hwnd)
        .filter(|&v| v != 0)
        .ok_or_else(super::handle::not_a_handle)? as usize;
    if !valid_token(&token)
        || !(1.0..=u32::MAX as f64).contains(&pid) || pid.fract() != 0.0
        || !(1.0..=1500.0).contains(&timeout_ms) || timeout_ms.fract() != 0.0
    {
        return Err(napi::Error::from_reason("Invalid WGC survey options"));
    }
    let key = SurveyKey { token, hwnd_raw, pid: pid as u32 };
    let deadline = Instant::now() + Duration::from_millis(timeout_ms as u64);
    let (reply, frames) = bounded(1);
    worker().tx.try_send(WgcCmd::SurveyFrame { key, deadline, reply })
        .map_err(|_| napi::Error::from_reason("WGC worker unavailable"))?;
    Ok(AsyncTask::new(Win32WgcCaptureTask::Survey { frames, deadline }))
}

pub struct Win32WgcCloseTask(Receiver<()>);

impl Task for Win32WgcCloseTask {
    type Output = bool;
    type JsValue = bool;

    fn compute(&mut self) -> napi::Result<bool> {
        self.0.recv_timeout(SURVEY_IDLE)
            .map_err(|_| napi::Error::from_reason("WGC survey close timed out"))?;
        Ok(true)
    }

    fn resolve(&mut self, _env: Env, closed: bool) -> napi::Result<bool> {
        Ok(closed)
    }
}

/// Idempotent. A late close from a previous survey cannot stop the next one.
#[napi]
pub fn win32_wgc_survey_close(token: String) -> napi::Result<AsyncTask<Win32WgcCloseTask>> {
    if !valid_token(&token) {
        return Err(napi::Error::from_reason("Invalid WGC survey token"));
    }
    let (reply, closed) = bounded(1);
    worker().tx.try_send(WgcCmd::SurveyClose { token, reply })
        .map_err(|_| napi::Error::from_reason("WGC worker unavailable"))?;
    Ok(AsyncTask::new(Win32WgcCloseTask(closed)))
}

#[cfg(test)]
mod tests {
    use super::*;

    // These checks require no graphics device or capture of a live window.

    #[test]
    fn survey_barrier_rounds_up_in_frame_time_units_without_overflow() {
        assert_eq!(qpc_100ns(10_000_000, 10_000_000), Some(10_000_000));
        assert_eq!(qpc_100ns(1, 3), Some(3_333_334));
        assert_eq!(qpc_100ns(i64::MAX, 10_000_000), Some(i64::MAX));
        assert_eq!(qpc_100ns(i64::MAX, 1), None);
        assert_eq!(qpc_100ns(1, 0), None);
        assert_eq!(qpc_100ns(-1, 10_000_000), None);
        let start = qpc_now().unwrap();
        assert!(qpc_now().unwrap() >= start);
    }

    #[test]
    fn small_presentation_leads_wait_but_clock_mismatches_are_rejected() {
        assert_eq!(presentation_delay(4, 8).unwrap(), Duration::ZERO);
        assert_eq!(presentation_delay(34_309, 1).unwrap(), Duration::from_nanos(3_430_800));
        assert!(presentation_delay(200_001, 0).is_err());
        assert!(presentation_delay(i64::MAX, 1).is_err());
    }

    #[test]
    fn survey_refuses_invalid_session_tokens() {
        assert!(valid_token("0123456789abcdef01234567"));
        assert!(!valid_token("0123456789abcdef0123456"));
        assert!(!valid_token("0123456789abcdef012345678"));
        assert!(!valid_token("0123456789abcdef0123456g"));
    }

    #[test]
    fn expired_survey_request_never_opens_a_capture_session() {
        let key = SurveyKey {
            token: "0123456789abcdef01234567".into(),
            hwnd_raw: 0,
            pid: 1,
        };
        let (mut device, mut survey) = (None, None);
        let result = run_survey(&mut device, &mut survey, key, Instant::now());
        assert!(matches!(result, Err(WgcError::NoFrame)));
        assert!(survey.is_none() && device.is_none());
    }

    #[test]
    fn options_default_when_none() {
        let o: WgcCaptureOptions = None.into();
        assert!(!o.include_cursor);
        assert!(o.remove_border);
        assert_eq!(o.timeout_ms, 1500);
    }

    #[test]
    fn options_partial_override_keeps_other_defaults() {
        let o: WgcCaptureOptions = Some(NativeWgcCaptureOptions {
            include_cursor: Some(true),
            remove_border: None,
            timeout_ms: None,
        })
        .into();
        assert!(o.include_cursor); // overridden
        assert!(o.remove_border); // default kept
        assert_eq!(o.timeout_ms, 1500); // default kept
    }

    #[test]
    fn options_full_override() {
        let o: WgcCaptureOptions = Some(NativeWgcCaptureOptions {
            include_cursor: Some(false),
            remove_border: Some(false),
            timeout_ms: Some(500),
        })
        .into();
        assert!(!o.include_cursor);
        assert!(!o.remove_border);
        assert_eq!(o.timeout_ms, 500);
    }

    #[test]
    fn timeout_is_clamped_to_sane_range() {
        let hi: WgcCaptureOptions = Some(NativeWgcCaptureOptions {
            include_cursor: None,
            remove_border: None,
            timeout_ms: Some(10_000_000),
        })
        .into();
        assert_eq!(hi.timeout_ms, WGC_MAX_TIMEOUT_MS);

        let lo: WgcCaptureOptions = Some(NativeWgcCaptureOptions {
            include_cursor: None,
            remove_border: None,
            timeout_ms: Some(1),
        })
        .into();
        assert_eq!(lo.timeout_ms, WGC_MIN_TIMEOUT_MS);
    }
}
