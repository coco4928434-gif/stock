use rust_xlsxwriter::{Color, Format, FormatAlign, Workbook, Worksheet};
use std::path::Path;

use crate::models::{LogEntryDto, ProductDto};

const EXCEL_MAX_CELL_CHARS: usize = 32_767;
const MAX_LOGS_PER_SHEET: usize = 1_000_000;

fn action_label_th(action: &str) -> &str {
    match action {
        "PRODUCT_ADD" => "เพิ่มรายการของ",
        "PRODUCT_EDIT" => "แก้ไขรายการของ",
        "PRODUCT_DELETE" => "ลบรายการของ",
        "STOCK_IN" => "รับของเข้า",
        "STOCK_OUT" => "ตัดของ",
        "USER_ADD" => "เพิ่มบัญชีผู้ใช้",
        "USER_PASSWORD_CHANGE" => "เปลี่ยนรหัสผ่าน",
        "USER_ROLE_CHANGE" => "เปลี่ยนสิทธิ์ผู้ใช้",
        "USER_AVATAR_CHANGE" => "เปลี่ยนรูปโปรไฟล์",
        "USER_DELETE" => "ลบบัญชีผู้ใช้",
        "LOGIN" => "เข้าสู่ระบบ",
        "LOGIN_FAILED" => "เข้าสู่ระบบไม่สำเร็จ",
        "LOGOUT" => "ออกจากระบบ",
        "BACKUP" => "สำรองข้อมูล",
        "RESTORE" => "กู้คืนข้อมูล",
        other => other,
    }
}

/// Sanitizes cell text for safe Excel export:
/// - Strips ASCII/Unicode control characters (preserving normal `\n` line breaks)
/// - Prefixes formula-leading `=`, `+`, `-`, `@`, `\t`, `\r` with `'` (except standalone `"-"`)
/// - Truncates to Excel's 32,767-character cell limit
pub fn sanitize_excel_text(input: &str) -> String {
    let raw_formula_lead = input != "-"
        && matches!(
            input.chars().next(),
            Some('=' | '+' | '-' | '@' | '\t' | '\r')
        );

    let cleaned: String = input
        .chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .collect();

    let cleaned_formula_lead = cleaned != "-"
        && matches!(
            cleaned.chars().next(),
            Some('=' | '+' | '-' | '@' | '\t' | '\r')
        );

    if raw_formula_lead || cleaned_formula_lead {
        let mut out = String::with_capacity(cleaned.len().min(EXCEL_MAX_CELL_CHARS) + 1);
        out.push('\'');
        for ch in cleaned.chars().take(EXCEL_MAX_CELL_CHARS - 1) {
            out.push(ch);
        }
        out
    } else if cleaned.chars().count() > EXCEL_MAX_CELL_CHARS {
        cleaned.chars().take(EXCEL_MAX_CELL_CHARS).collect()
    } else {
        cleaned
    }
}

pub fn format_excel_timestamp(ts: &str) -> String {
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(ts.trim()) {
        return dt.format("%d/%m/%Y %H:%M:%S").to_string();
    }
    let trimmed = ts.trim();
    if trimmed.len() >= 19
        && (trimmed.as_bytes().get(10) == Some(&b'T') || trimmed.as_bytes().get(10) == Some(&b' '))
        && trimmed.as_bytes().get(4) == Some(&b'-')
        && trimmed.as_bytes().get(7) == Some(&b'-')
    {
        let formatted = format!(
            "{}/{}/{} {}",
            &trimmed[8..10],
            &trimmed[5..7],
            &trimmed[0..4],
            &trimmed[11..19]
        );
        return sanitize_excel_text(&formatted);
    }
    sanitize_excel_text(trimmed)
}

fn setup_log_sheet_headers(worksheet: &mut Worksheet, header_fmt: &Format) -> Result<(), String> {
    let headers = [
        ("ลำดับ", 8.0),
        ("วัน-เวลา", 22.0),
        ("แหล่งเวลา", 12.0),
        ("ผู้ทำรายการ", 18.0),
        ("ประเภทการทำรายการ", 22.0),
        ("ชื่อสินค้า/เป้าหมาย", 32.0),
        ("จำนวนเปลี่ยนแปลง", 18.0),
        ("คงเหลือหลังทำ", 16.0),
        ("รายละเอียด", 34.0),
    ];

    worksheet
        .set_row_height(0, 26.0)
        .map_err(|e| format!("กำหนดความสูงแถวหัวตารางไม่สำเร็จ: {e}"))?;

    for (col, (title, width)) in headers.iter().enumerate() {
        let col_u16 = col as u16;
        worksheet
            .write_string_with_format(0, col_u16, *title, header_fmt)
            .map_err(|e| format!("เขียนหัวตารางไม่สำเร็จ: {e}"))?;
        worksheet
            .set_column_width(col_u16, *width)
            .map_err(|e| format!("กำหนดความกว้างคอลัมน์ไม่สำเร็จ: {e}"))?;
    }

    worksheet.set_freeze_panes(1, 0).ok();
    Ok(())
}

pub fn export_logs_to_xlsx(logs: &[LogEntryDto], dest_path: &Path) -> Result<(), String> {
    let mut workbook = Workbook::new();

    let header_fmt = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x0066D6))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);

    let text_fmt = Format::new().set_align(FormatAlign::VerticalCenter);
    let center_fmt = Format::new()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let num_fmt = Format::new()
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");
    let signed_num_fmt = Format::new()
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("+#,##0;-#,##0;0");

    let chunks: Vec<&[LogEntryDto]> = if logs.is_empty() {
        vec![&[]]
    } else {
        logs.chunks(MAX_LOGS_PER_SHEET).collect()
    };

    for (sheet_idx, chunk) in chunks.into_iter().enumerate() {
        let worksheet = workbook.add_worksheet();
        let sheet_name = if sheet_idx == 0 {
            "ประวัติ LOG".to_string()
        } else {
            format!("ประวัติ LOG ({})", sheet_idx + 1)
        };
        worksheet
            .set_name(&sheet_name)
            .map_err(|e| format!("ตั้งชื่อ Sheet ไม่สำเร็จ: {e}"))?;

        setup_log_sheet_headers(worksheet, &header_fmt)?;

        let row_offset = sheet_idx * MAX_LOGS_PER_SHEET;
        for (idx, log) in chunk.iter().enumerate() {
            let row = (idx + 1) as u32;
            let seq = (row_offset + idx + 1) as f64;
            let ts_str = format_excel_timestamp(&log.timestamp);
            let time_src = sanitize_excel_text(&log.time_source);
            let actor = sanitize_excel_text(&log.actor_username);
            let action = sanitize_excel_text(action_label_th(&log.action_type));
            let target = sanitize_excel_text(&log.target_name);
            let detail = sanitize_excel_text(&log.detail);

            worksheet
                .write_number_with_format(row, 0, seq, &center_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            worksheet
                .write_string_with_format(row, 1, &ts_str, &text_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            worksheet
                .write_string_with_format(row, 2, &time_src, &center_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            worksheet
                .write_string_with_format(row, 3, &actor, &text_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            worksheet
                .write_string_with_format(row, 4, &action, &text_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            worksheet
                .write_string_with_format(row, 5, &target, &text_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;

            if let Some(chg) = log.quantity_change {
                worksheet
                    .write_number_with_format(row, 6, chg as f64, &signed_num_fmt)
                    .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            } else {
                worksheet
                    .write_string_with_format(row, 6, "-", &center_fmt)
                    .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            }

            if let Some(after) = log.quantity_after {
                worksheet
                    .write_number_with_format(row, 7, after as f64, &num_fmt)
                    .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            } else {
                worksheet
                    .write_string_with_format(row, 7, "-", &center_fmt)
                    .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
            }

            worksheet
                .write_string_with_format(row, 8, &detail, &text_fmt)
                .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        }
    }

    workbook
        .save(dest_path)
        .map_err(|e| format!("บันทึกไฟล์ Excel ไม่สำเร็จ: {e}"))?;

    Ok(())
}

pub fn export_stock_to_xlsx(products: &[ProductDto], dest_path: &Path) -> Result<(), String> {
    let mut workbook = Workbook::new();
    let worksheet = workbook.add_worksheet();
    worksheet
        .set_name("ยอดคงเหลือคลังของใช้")
        .map_err(|e| format!("ตั้งชื่อ Sheet ไม่สำเร็จ: {e}"))?;

    let header_fmt = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x0066D6))
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);

    let text_fmt = Format::new().set_align(FormatAlign::VerticalCenter);
    let center_fmt = Format::new()
        .set_align(FormatAlign::Center)
        .set_align(FormatAlign::VerticalCenter);
    let num_fmt = Format::new()
        .set_align(FormatAlign::Right)
        .set_align(FormatAlign::VerticalCenter)
        .set_num_format("#,##0");

    let headers = [
        ("ลำดับ", 8.0),
        ("รหัส", 16.0),
        ("ชื่อของใช้", 34.0),
        ("รายละเอียด", 28.0),
        ("คงเหลือ", 14.0),
        ("หน่วยนับ", 14.0),
        ("เกณฑ์แจ้งเตือน", 16.0),
        ("สถานะ", 18.0),
    ];

    worksheet
        .set_row_height(0, 26.0)
        .map_err(|e| format!("กำหนดความสูงแถวหัวตารางไม่สำเร็จ: {e}"))?;

    for (col, (title, width)) in headers.iter().enumerate() {
        let col_u16 = col as u16;
        worksheet
            .write_string_with_format(0, col_u16, *title, &header_fmt)
            .map_err(|e| format!("เขียนหัวตารางไม่สำเร็จ: {e}"))?;
        worksheet
            .set_column_width(col_u16, *width)
            .map_err(|e| format!("กำหนดความกว้างคอลัมน์ไม่สำเร็จ: {e}"))?;
    }

    for (idx, item) in products.iter().enumerate() {
        let row = (idx + 1) as u32;
        let status = if item.quantity < item.min_qty {
            format!("ใกล้หมด (< {})", item.min_qty)
        } else {
            "ปกติ".to_string()
        };

        let code = sanitize_excel_text(&item.item_code);
        let name = sanitize_excel_text(&item.name);
        let desc = sanitize_excel_text(&item.description);
        let unit = sanitize_excel_text(&item.unit);
        let status_clean = sanitize_excel_text(&status);

        worksheet
            .write_number_with_format(row, 0, (idx + 1) as f64, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 1, &code, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 2, &name, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 3, &desc, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_number_with_format(row, 4, item.quantity as f64, &num_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 5, &unit, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_number_with_format(row, 6, item.min_qty as f64, &num_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 7, &status_clean, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
    }

    worksheet.set_freeze_panes(1, 0).ok();

    workbook
        .save(dest_path)
        .map_err(|e| format!("บันทึกไฟล์ Excel ไม่สำเร็จ: {e}"))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    #[test]
    fn writes_valid_xlsx_file() {
        let tmp = NamedTempFile::new().expect("temp file");
        let logs = vec![LogEntryDto {
            id: 1,
            action_type: "STOCK_IN".to_string(),
            actor_username: "admin".to_string(),
            target_name: "กระดาษ A4".to_string(),
            quantity_change: Some(20),
            quantity_after: Some(20),
            detail: "รับของเข้า".to_string(),
            timestamp: "2026-12-04T23:30:00+07:00".to_string(),
            time_source: "NTP".to_string(),
        }];
        export_logs_to_xlsx(&logs, tmp.path()).expect("export xlsx");
        let meta = std::fs::metadata(tmp.path()).expect("metadata");
        assert!(meta.len() > 1000);
    }

    #[test]
    fn writes_valid_stock_xlsx_file() {
        let tmp = NamedTempFile::new().expect("temp file");
        let items = vec![ProductDto {
            id: 1,
            item_code: "ITM-001".to_string(),
            name: "กระดาษ A4".to_string(),
            description: "80 แกรม".to_string(),
            unit: "รีม".to_string(),
            min_qty: 5,
            image_data_url: None,
            quantity: 3,
            created_at: "2026-12-05T10:00:00+07:00".to_string(),
            updated_at: "2026-12-05T10:00:00+07:00".to_string(),
        }];
        export_stock_to_xlsx(&items, tmp.path()).expect("export stock xlsx");
        let meta = std::fs::metadata(tmp.path()).expect("metadata");
        assert!(meta.len() > 1000);
    }

    #[test]
    fn sanitizes_excel_formulas_control_chars_and_length() {
        assert_eq!(sanitize_excel_text("=SUM(A1:A5)"), "'=SUM(A1:A5)");
        assert_eq!(sanitize_excel_text("+1+1"), "'+1+1");
        assert_eq!(sanitize_excel_text("-10"), "'-10");
        assert_eq!(sanitize_excel_text("@CMD"), "'@CMD");
        assert_eq!(sanitize_excel_text("\t=1+1"), "'=1+1");
        assert_eq!(sanitize_excel_text("\rhello"), "'hello");
        assert_eq!(sanitize_excel_text("-"), "-");
        assert_eq!(sanitize_excel_text("ปกติ\x00\x07ข้อความ"), "ปกติข้อความ");

        let huge = "A".repeat(40_000);
        assert_eq!(sanitize_excel_text(&huge).chars().count(), EXCEL_MAX_CELL_CHARS);

        let huge_formula = format!("={}", "B".repeat(40_000));
        let sanitized = sanitize_excel_text(&huge_formula);
        assert!(sanitized.starts_with("'="));
        assert_eq!(sanitized.chars().count(), EXCEL_MAX_CELL_CHARS);
    }

    #[test]
    fn formats_iso_timestamps_cleanly() {
        assert_eq!(
            format_excel_timestamp("2026-12-04T23:30:00+07:00"),
            "04/12/2026 23:30:00"
        );
    }
}
