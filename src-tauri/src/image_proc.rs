use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits, Rgb, RgbImage};
use std::io::Cursor;

use crate::models::{MAX_IMAGE_DIM, MAX_RESTORE_IMAGE_BYTES, MAX_UPLOAD_IMAGE_BYTES};

const MAX_DECODE_DIMENSION: u32 = 8_192;
const MAX_DECODE_ALLOC_BYTES: u64 = 64 * 1024 * 1024;

/// Decodes arbitrary supported image bytes (.jpg, .png, .webp, .bmp, .gif) with strict
/// size/dimension limits, applies EXIF orientation, resizes proportionally so neither
/// width nor height exceeds 500px, composites RGBA onto a white background, and encodes
/// as JPEG bytes suitable for SQLite BLOB storage.
pub fn normalize_product_image(raw_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if raw_bytes.is_empty() {
        return Err("ไฟล์รูปภาพว่างเปล่า".to_string());
    }
    if raw_bytes.len() > MAX_UPLOAD_IMAGE_BYTES {
        return Err("ไฟล์รูปภาพมีขนาดใหญ่เกิน 10 MB กรุณาเลือกไฟล์ที่เล็กลง".to_string());
    }

    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DECODE_DIMENSION);
    limits.max_image_height = Some(MAX_DECODE_DIMENSION);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);

    let mut reader = ImageReader::new(Cursor::new(raw_bytes))
        .with_guessed_format()
        .map_err(|e| format!("ไม่สามารถระบุชนิดไฟล์รูปภาพได้ ({e})"))?;
    reader.limits(limits);

    let mut decoder = reader.into_decoder().map_err(|e| {
        format!("ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาเลือกไฟล์ .jpg, .png หรือ .webp ({e})")
    })?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);

    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| {
        format!("ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาเลือกไฟล์ .jpg, .png หรือ .webp ({e})")
    })?;
    img.apply_orientation(orientation);

    let resized = if img.width() > MAX_IMAGE_DIM || img.height() > MAX_IMAGE_DIM {
        img.resize(MAX_IMAGE_DIM, MAX_IMAGE_DIM, FilterType::Lanczos3)
    } else {
        img
    };

    // Composite RGBA onto a solid white (255, 255, 255) background so transparent PNGs
    // do not turn black when encoded to JPEG.
    let rgba = resized.to_rgba8();
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    for (x, y, px) in rgba.enumerate_pixels() {
        let [r, g, b, a] = px.0;
        let alpha = a as u32;
        let inv = 255 - alpha;
        let out_r = ((r as u32 * alpha + 255 * inv + 127) / 255) as u8;
        let out_g = ((g as u32 * alpha + 255 * inv + 127) / 255) as u8;
        let out_b = ((b as u32 * alpha + 255 * inv + 127) / 255) as u8;
        rgb.put_pixel(x, y, Rgb([out_r, out_g, out_b]));
    }

    let mut out = Cursor::new(Vec::new());
    let mut encoder = JpegEncoder::new_with_quality(&mut out, 85);
    encoder
        .encode_image(&rgb)
        .map_err(|e| format!("แปลงรูปภาพเป็น .jpg ไม่สำเร็จ: {e}"))?;

    Ok(out.into_inner())
}

pub fn blob_to_data_url(blob: &[u8]) -> String {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(blob);
    format!("data:image/jpeg;base64,{encoded}")
}

pub fn data_url_to_blob_limited(
    data_url: &str,
    max_decoded_bytes: usize,
) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let b64 = match data_url.split_once("base64,") {
        Some((_, payload)) => payload,
        None => data_url,
    }
    .trim();

    let max_b64_len = (max_decoded_bytes / 3 + 2).saturating_mul(4);
    if b64.len() > max_b64_len {
        return Err("ข้อมูลรูปภาพในชุดสำรองมีขนาดใหญ่เกินกำหนด (สูงสุด 5 MB)".to_string());
    }

    let decoded = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("แปลงข้อมูลรูปภาพจากชุดสำรองไม่สำเร็จ: {e}"))?;

    if decoded.len() > max_decoded_bytes {
        return Err("ข้อมูลรูปภาพในชุดสำรองมีขนาดใหญ่เกินกำหนด (สูงสุด 5 MB)".to_string());
    }

    Ok(decoded)
}

pub fn data_url_to_blob(data_url: &str) -> Result<Vec<u8>, String> {
    data_url_to_blob_limited(data_url, MAX_RESTORE_IMAGE_BYTES)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};

    #[test]
    fn resizes_large_image_to_within_500x500_jpeg() {
        let large: ImageBuffer<Rgb<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(1200, 800, Rgb([10, 84, 59]));
        let mut png_bytes = Cursor::new(Vec::new());
        large
            .write_to(&mut png_bytes, image::ImageFormat::Png)
            .expect("encode png");

        let jpg_bytes = normalize_product_image(png_bytes.get_ref()).expect("normalize");
        let decoded = image::load_from_memory(&jpg_bytes).expect("decode jpeg");
        assert!(decoded.width() <= 500);
        assert!(decoded.height() <= 500);
        assert_eq!(decoded.width(), 500);
        assert_eq!(decoded.height(), 333);
    }

    #[test]
    fn preserves_small_image_dimensions() {
        let small: ImageBuffer<Rgb<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(240, 180, Rgb([200, 100, 50]));
        let mut png_bytes = Cursor::new(Vec::new());
        small
            .write_to(&mut png_bytes, image::ImageFormat::Png)
            .expect("encode png");

        let jpg_bytes = normalize_product_image(png_bytes.get_ref()).expect("normalize");
        let decoded = image::load_from_memory(&jpg_bytes).expect("decode jpeg");
        assert_eq!(decoded.width(), 240);
        assert_eq!(decoded.height(), 180);
    }

    #[test]
    fn composites_transparent_png_onto_white_background() {
        // Fully transparent black pixel (0, 0, 0, 0) must composite to white (255, 255, 255)
        let transparent: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_pixel(32, 32, Rgba([0, 0, 0, 0]));
        let mut png_bytes = Cursor::new(Vec::new());
        transparent
            .write_to(&mut png_bytes, image::ImageFormat::Png)
            .expect("encode transparent png");

        let jpg_bytes = normalize_product_image(png_bytes.get_ref()).expect("normalize");
        let decoded = image::load_from_memory(&jpg_bytes)
            .expect("decode jpeg")
            .to_rgb8();
        let px = decoded.get_pixel(16, 16).0;
        assert!(
            px[0] >= 250 && px[1] >= 250 && px[2] >= 250,
            "expected white background pixel, got {:?}",
            px
        );
    }

    #[test]
    fn rejects_oversized_raw_image_bytes() {
        let oversized = vec![0u8; MAX_UPLOAD_IMAGE_BYTES + 1];
        let err = normalize_product_image(&oversized).unwrap_err();
        assert!(err.contains("10 MB"));
    }

    #[test]
    fn roundtrips_data_url() {
        let original = vec![1u8, 2, 3, 4, 5];
        let url = blob_to_data_url(&original);
        let decoded = data_url_to_blob(&url).expect("decode");
        assert_eq!(decoded, original);
    }
}
