use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use std::io::Cursor;

use crate::models::MAX_IMAGE_DIM;

/// Decodes arbitrary supported image bytes (.jpg, .png, .webp, .bmp, .gif),
/// resizes proportionally so neither width nor height exceeds 500px,
/// and encodes as JPEG bytes suitable for SQLite BLOB storage.
pub fn normalize_product_image(raw_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if raw_bytes.is_empty() {
        return Err("ไฟล์รูปภาพว่างเปล่า".to_string());
    }

    let img = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาเลือกไฟล์ .jpg, .png หรือ .webp ({e})"))?;

    let resized = if img.width() > MAX_IMAGE_DIM || img.height() > MAX_IMAGE_DIM {
        img.resize(MAX_IMAGE_DIM, MAX_IMAGE_DIM, FilterType::Lanczos3)
    } else {
        img
    };

    let rgb = resized.to_rgb8();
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

pub fn data_url_to_blob(data_url: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let b64 = match data_url.split_once("base64,") {
        Some((_, payload)) => payload,
        None => data_url,
    };
    base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("แปลงข้อมูลรูปภาพจากชุดสำรองไม่สำเร็จ: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgb};

    #[test]
    fn resizes_large_image_to_within_500x500_jpeg() {
        let large: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_pixel(1200, 800, Rgb([10, 84, 59]));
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
        let small: ImageBuffer<Rgb<u8>, Vec<u8>> = ImageBuffer::from_pixel(240, 180, Rgb([200, 100, 50]));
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
    fn roundtrips_data_url() {
        let original = vec![1u8, 2, 3, 4, 5];
        let url = blob_to_data_url(&original);
        let decoded = data_url_to_blob(&url).expect("decode");
        assert_eq!(decoded, original);
    }
}
