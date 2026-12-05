use rust_xlsxwriter::{Color, Format, FormatAlign, Workbook};
use std::path::Path;

use crate::models::{LogEntryDto, ProductDto};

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

pub fn export_logs_to_xlsx(logs: &[LogEntryDto], dest_path: &Path) -> Result<(), String> {
    let mut workbook = Workbook::new();
    let worksheet = workbook.add_worksheet();
    worksheet
        .set_name("ประวัติ LOG")
        .map_err(|e| format!("ตั้งชื่อ Sheet ไม่สำเร็จ: {e}"))?;

    let header_fmt = Format::new()
        .set_bold()
        .set_font_color(Color::White)
        .set_background_color(Color::RGB(0x00543B))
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

    let headers = [
        ("ลำดับ", 8.0),
        ("วัน-เวลา", 26.0),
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
            .write_string_with_format(0, col_u16, *title, &header_fmt)
            .map_err(|e| format!("เขียนหัวตารางไม่สำเร็จ: {e}"))?;
        worksheet
            .set_column_width(col_u16, *width)
            .map_err(|e| format!("กำหนดความกว้างคอลัมน์ไม่สำเร็จ: {e}"))?;
    }

    for (idx, log) in logs.iter().enumerate() {
        let row = (idx + 1) as u32;
        worksheet
            .write_number_with_format(row, 0, (idx + 1) as f64, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 1, &log.timestamp, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 2, &log.time_source, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 3, &log.actor_username, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 4, action_label_th(&log.action_type), &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 5, &log.target_name, &text_fmt)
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
            .write_string_with_format(row, 8, &log.detail, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
    }

    worksheet.set_freeze_panes(1, 0).ok();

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
        .set_background_color(Color::RGB(0x00543B))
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

        worksheet
            .write_number_with_format(row, 0, (idx + 1) as f64, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 1, &item.item_code, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 2, &item.name, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 3, &item.description, &text_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_number_with_format(row, 4, item.quantity as f64, &num_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 5, &item.unit, &center_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_number_with_format(row, 6, item.min_qty as f64, &num_fmt)
            .map_err(|e| format!("เขียนข้อมูล Excel ไม่สำเร็จ: {e}"))?;
        worksheet
            .write_string_with_format(row, 7, &status, &center_fmt)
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
}
