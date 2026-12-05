use chrono::{DateTime, Local, TimeZone, Utc};
use std::net::{ToSocketAddrs, UdpSocket};
use std::time::Duration;

use crate::models::TimeResult;

const NTP_SERVER: &str = "time.windows.com:123";
const NTP_UNIX_EPOCH_DIFF: u64 = 2_208_988_800;
const NTP_TIMEOUT_MS: u64 = 2_500;

/// Queries `time.windows.com` via SNTP v4 (UDP port 123) with a short timeout.
/// Automatically falls back to the local system clock when offline or timed out.
pub fn fetch_time_or_local() -> TimeResult {
    match query_sntp(NTP_SERVER, Duration::from_millis(NTP_TIMEOUT_MS)) {
        Ok(ntp_utc) => {
            let local_now = Local::now();
            let ntp_local: DateTime<Local> = ntp_utc.with_timezone(&Local);
            let offset_ms = ntp_utc.timestamp_millis() - Utc::now().timestamp_millis();
            let _ = local_now;
            TimeResult {
                timestamp: ntp_local.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
                display_timestamp: ntp_local.format("%Y-%m-%d %H:%M:%S").to_string(),
                time_source: "NTP".to_string(),
                offset_ms,
            }
        }
        Err(_) => local_time_result(),
    }
}

pub fn local_time_result() -> TimeResult {
    let now = Local::now();
    TimeResult {
        timestamp: now.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
        display_timestamp: now.format("%Y-%m-%d %H:%M:%S").to_string(),
        time_source: "LOCAL".to_string(),
        offset_ms: 0,
    }
}

fn query_sntp(addr: &str, timeout: Duration) -> Result<DateTime<Utc>, String> {
    let resolved = addr
        .to_socket_addrs()
        .map_err(|e| format!("DNS resolve failed: {e}"))?
        .next()
        .ok_or_else(|| "No socket address resolved".to_string())?;

    let bind_addr = if resolved.is_ipv6() {
        "[::]:0"
    } else {
        "0.0.0.0:0"
    };

    let socket = UdpSocket::bind(bind_addr).map_err(|e| format!("UDP bind failed: {e}"))?;
    socket
        .set_read_timeout(Some(timeout))
        .map_err(|e| format!("Set read timeout failed: {e}"))?;
    socket
        .set_write_timeout(Some(timeout))
        .map_err(|e| format!("Set write timeout failed: {e}"))?;

    // SNTP v4 client request: LI=0, VN=4, Mode=3 -> 0b00_100_011 = 0x23 (or 0x1B for v3)
    let mut packet = [0u8; 48];
    packet[0] = 0x23;

    socket
        .send_to(&packet, resolved)
        .map_err(|e| format!("UDP send failed: {e}"))?;

    let (len, _) = socket
        .recv_from(&mut packet)
        .map_err(|e| format!("UDP recv failed: {e}"))?;

    if len < 48 {
        return Err("Invalid NTP packet length".to_string());
    }

    let secs_since_1900 = u32::from_be_bytes([packet[40], packet[41], packet[42], packet[43]]) as u64;
    let frac = u32::from_be_bytes([packet[44], packet[45], packet[46], packet[47]]) as u64;

    if secs_since_1900 < NTP_UNIX_EPOCH_DIFF {
        return Err("Invalid NTP timestamp before Unix epoch".to_string());
    }

    let unix_secs = (secs_since_1900 - NTP_UNIX_EPOCH_DIFF) as i64;
    let nanos = ((frac * 1_000_000_000) >> 32) as u32;

    Utc.timestamp_opt(unix_secs, nanos)
        .single()
        .ok_or_else(|| "Out-of-range NTP timestamp".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_time_result_has_valid_format() {
        let res = local_time_result();
        assert_eq!(res.time_source, "LOCAL");
        assert_eq!(res.display_timestamp.len(), 19);
        assert!(res.timestamp.contains('T'));
    }

    #[test]
    fn query_sntp_invalid_host_falls_back_gracefully() {
        let res = query_sntp("nonexistent.invalid.local:123", Duration::from_millis(200));
        assert!(res.is_err());
    }
}
