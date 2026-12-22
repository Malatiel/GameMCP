//! Compare fields on a pair of raw RGBA frames without encoding or copying the crops.
use crate::win32::safety::napi_safe_call;
use napi::bindgen_prelude::{Array, Buffer, FromNapiValue};
use napi::{Error, JsUnknown, Result, Status};
use napi_derive::napi;

const MAX_SIDE: usize = 32_768;
const MAX_PIXELS: usize = 33_554_432;

fn invalid(message: &'static str) -> Error {
    Error::new(Status::InvalidArg, message)
}

// Validate JS numbers before narrowing. Integer N-API conversions truncate and wrap.
fn integer(value: f64, max: usize) -> Result<usize> {
    if !(0.0..=max as f64).contains(&value) || value.fract() != 0.0 {
        return Err(invalid("Expected a bounded non-negative integer"));
    }
    Ok(value as usize)
}

fn changed_row(before: &[u8], after: &[u8], threshold: u8, include_alpha: bool) -> u32 {
    // Let memcmp skip the usual identical row. OCR also needs changes in alpha.
    if threshold == 255 || before == after {
        return 0;
    }
    let pairs = before.as_chunks::<4>().0.iter().zip(after.as_chunks::<4>().0);
    if threshold == 0 {
        let mask = if include_alpha { u32::MAX } else { 0x00ff_ffff };
        pairs
            .map(|(&a, &b)| u32::from((u32::from_le_bytes(a) ^ u32::from_le_bytes(b)) & mask != 0))
            .sum()
    } else {
        pairs
            .map(|(a, b)| {
                u32::from(
                    (a[0].abs_diff(b[0]) > threshold)
                        | (a[1].abs_diff(b[1]) > threshold)
                        | (a[2].abs_diff(b[2]) > threshold)
                        | (include_alpha && a[3].abs_diff(b[3]) > threshold),
                )
            })
            .sum()
    }
}

#[napi]
pub fn win32_limited_regions_changed(
    previous: JsUnknown,
    current: JsUnknown,
    width: f64,
    height: f64,
    rects: Array,
    threshold: f64,
    include_alpha: Option<bool>,
) -> Result<Vec<u32>> {
    napi_safe_call("win32_limited_regions_changed", || {
        let width = integer(width, MAX_SIDE)?;
        let height = integer(height, MAX_SIDE)?;
        let threshold = integer(threshold, 255)? as u8;
        let include_alpha = include_alpha.unwrap_or(false);
        // The side and pixel caps also bound every byte offset and count below.
        if width == 0 || height == 0 || width * height > MAX_PIXELS {
            return Err(invalid("Invalid frame dimensions"));
        }
        if !(4..=64 * 4).contains(&rects.len()) || rects.len() % 4 != 0 {
            return Err(invalid("Expected 1 to 64 rectangles as flat xywh values"));
        }
        let coord = |index| {
            let value = rects.get::<f64>(index)?.ok_or_else(|| invalid("Missing coordinate"))?;
            integer(value, MAX_SIDE)
        };
        let mut regions = Vec::with_capacity(rects.len() as usize / 4);
        let mut remaining = MAX_PIXELS;
        for i in (0..rects.len()).step_by(4) {
            let (x, y, w, h) = (coord(i)?, coord(i + 1)?, coord(i + 2)?, coord(i + 3)?);
            if w == 0 || h == 0 || x + w > width || y + h > height {
                return Err(invalid("Region outside frame"));
            }
            remaining = remaining
                .checked_sub(w * h)
                .ok_or_else(|| invalid("Region budget exceeded"))?;
            regions.push((x, y, w, h));
        }

        // Reading rectangle fields can invoke JS getters. Resolve the frame pointers
        // only after those reads, then finish the entire scan without calling JS.
        if !previous.is_buffer()? || !current.is_buffer()? {
            return Err(invalid("Expected two frame buffers"));
        }
        let previous = Buffer::from_unknown(previous)?;
        let current = Buffer::from_unknown(current)?;
        let bytes = width * height * 4;
        if previous.len() != bytes || current.len() != bytes {
            return Err(invalid("Expected tightly packed RGBA frames"));
        }
        let mut counts = Vec::with_capacity(regions.len());
        for (x, y, w, h) in regions {
            let mut changed = 0;
            for row in y..y + h {
                let start = (row * width + x) * 4;
                let end = start + w * 4;
                changed += changed_row(&previous[start..end], &current[start..end], threshold, include_alpha);
            }
            counts.push(changed);
        }
        Ok(counts)
    })
}
