//! In-process equivalent of tools/win-ocr/WinOcr.cs. Only PNG bytes and the
//! resulting JSON cross the worker boundary. No files or child processes.
use napi::bindgen_prelude::{AsyncTask, Buffer};
use napi::{Env, Task};
use napi_derive::napi;
use std::fmt::Write;
use windows::Globalization::Language;
use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat};
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows::core::{HSTRING, Result as WinResult};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\0'..='\u{1f}' => write!(out, "\\u{:04x}", ch as u32).unwrap(),
            _ => out.push(ch),
        }
    }
    out.push('"');
    out
}

fn error_json(message: &str) -> String {
    format!(r#"{{"error":{}}}"#, quote(message))
}

fn recognize(png: &[u8], language: &str) -> WinResult<String> {
    if png.is_empty() {
        return Ok(error_json("no input"));
    }
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") || png.len() > u32::MAX as usize {
        return Ok(error_json("Invalid PNG input"));
    }
    // libuv reuses its worker threads. Balance every successful initialization
    // after dropping the WinRT objects on this same thread.
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let _apartment = Apartment;
    let stream = InMemoryRandomAccessStream::new()?;
    {
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(png)?;
        if writer.StoreAsync()?.join()? as usize != png.len() || !writer.FlushAsync()?.join()? {
            return Ok(error_json("Could not buffer PNG"));
        }
        writer.DetachStream()?;
    }
    stream.Seek(0)?;
    let decoder = BitmapDecoder::CreateWithIdAsync(BitmapDecoder::PngDecoderId()?, &stream)?.join()?;
    let max = OcrEngine::MaxImageDimension()?;
    if decoder.PixelWidth()? > max || decoder.PixelHeight()? > max {
        return Ok(error_json("Image exceeds Windows OCR dimensions"));
    }
    let bitmap = decoder
        .GetSoftwareBitmapConvertedAsync(BitmapPixelFormat::Bgra8, BitmapAlphaMode::Ignore)?
        .join()?;
    let requested = Language::CreateLanguage(&HSTRING::from(language))?;
    // windows-rs represents a null WinRT reference as Error::empty() with
    // HRESULT 0. Propagate actual errors, including errors from the sandbox.
    let engine = match OcrEngine::TryCreateFromLanguage(&requested) {
        Err(e) if e.code().is_ok() => match OcrEngine::TryCreateFromUserProfileLanguages() {
            Err(e) if e.code().is_ok() => {
                return Ok(error_json(&format!("OCR language pack not installed for: {language}")));
            }
            other => other?,
        },
        other => other?,
    };
    let result = engine.RecognizeAsync(&bitmap)?.join()?;
    let angle = match result.TextAngle() {
        Ok(a) => Some(a.Value()?),
        Err(e) if e.code().is_ok() => None,
        Err(e) => return Err(e),
    };
    let angle = angle.filter(|a| a.is_finite()).map_or_else(|| "null".into(), |a| a.to_string());
    let mut json = format!(
        r#"{{"language":{},"textAngle":{},"imageWidth":{},"imageHeight":{},"words":["#,
        quote(&engine.RecognizerLanguage()?.LanguageTag()?.to_string_lossy()),
        angle, bitmap.PixelWidth()?, bitmap.PixelHeight()?,
    );
    let lines = result.Lines()?;
    let mut first = true;
    for i in 0..lines.Size()? {
        let line = lines.GetAt(i)?;
        let words = line.Words()?;
        let count = words.Size()?;
        let chars = line.Text()?.len(); // UTF-16 code units, as in C#.
        for j in 0..count {
            let word = words.GetAt(j)?;
            let rect = word.BoundingRect()?;
            if !first {
                json.push(',');
            }
            first = false;
            write!(
                json,
                r#"{{"text":{},"bbox":{{"x":{},"y":{},"width":{},"height":{}}},"lineWordCount":{},"lineCharCount":{}}}"#,
                quote(&word.Text()?.to_string_lossy()),
                rect.X.round_ties_even() as i32, rect.Y.round_ties_even() as i32,
                (rect.Width.round_ties_even() as i32).max(1),
                (rect.Height.round_ties_even() as i32).max(1),
                count, chars,
            ).unwrap();
        }
    }
    json.push_str("]}");
    Ok(json)
}

pub struct LimitedOcrTask {
    png: Vec<u8>,
    language: String,
}

impl Task for LimitedOcrTask {
    type Output = String;
    type JsValue = String;

    fn compute(&mut self) -> napi::Result<String> {
        crate::win32::safety::napi_safe_call("win32_limited_ocr", || {
            Ok(recognize(&self.png, &self.language).unwrap_or_else(|e| error_json(&e.to_string())))
        })
    }

    fn resolve(&mut self, _env: Env, output: String) -> napi::Result<String> {
        Ok(output)
    }
}

#[napi]
pub fn win32_limited_ocr(png_bytes: Buffer, language: String) -> AsyncTask<LimitedOcrTask> {
    AsyncTask::new(LimitedOcrTask { png: png_bytes.to_vec(), language })
}
