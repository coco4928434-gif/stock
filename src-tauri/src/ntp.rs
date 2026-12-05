use chrono::{DateTime, Duration as ChronoDuration, Local, TimeZone, Utc};
use std::net::{ToSocketAddrs, UdpSocket};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::models::TimeResult;

const NTP_SERVER: &str = "time.windows.com:123";
const NTP_UNIX_EPOCH_DIFF: u64 = 2_208_988_800;
const NTP_TIMEOUT_MS: u64 = 2_500;
const NTP_CACHE_OK_SECS: u64 = 300;
const NTP_CACHE_FAIL_SECS: u64 = 60;

struct NtpCacheEntry {
    is_ntp: bool,
    offset_ms: i64,
    checked_at: Instant,
}

static NTP_CACHE: OnceLock<Mutex<Option<NtpCacheEntry>>> = OnceLock::new();

fn ntp_cache() -> &'static Mutex<Option<NtpCacheEntry>> {
    NTP_CACHE.get_or_init(|| Mutex::new(None))
}

fn time_result_from_offset(offset_ms: i64, is_ntp: bool) -> TimeResult {
    let adjusted = Local::now() + ChronoDuration::milliseconds(offset_ms);
    TimeResult {
        timestamp: adjusted.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
        display_timestamp: adjusted.format("%Y-%m-%d %H:%M:%S").to_string(),
        time_source: if is_ntp { "NTP" } else { "LOCAL" }.to_string(),
        offset_ms: if is_ntp { offset_ms } else { 0 },
    }
}

/// Queries `time.windows.com` via SNTP v4 (UDP port 123) with a short timeout
/// and caches the offset/offline status to prevent repeated UI delays when offline.
pub fn fetch_time_or_local() -> TimeResult {
    if let Ok(guard) = ntp_cache().lock() {
        if let Some(ref entry) = *guard {
            let ttl = if entry.is_ntp {
                Duration::from_secs(NTP_CACHE_OK_SECS)
            } else {
                Duration::from_secs(NTP_CACHE_FAIL_SECS)
            };
            if entry.checked_at.elapsed() < ttl {
                return time_result_from_offset(entry.offset_ms, entry.is_ntp);
            }
        }
    }

    match query_sntp(NTP_SERVER, Duration::from_millis(NTP_TIMEOUT_MS)) {
        Ok(ntp_utc) => {
            let offset_ms = ntp_utc.timestamp_millis() - Utc::now().timestamp_millis();
            if let Ok(mut guard) = ntp_cache().lock() {
                *guard = Some(NtpCacheEntry {
                    is_ntp: true,
                    offset_ms,
                    checked_at: Instant::now(),
                });
            }
            let ntp_local: DateTime<Local> = ntp_utc.with_timezone(&Local);
            TimeResult {
                timestamp: ntp_local.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
                display_timestamp: ntp_local.format("%Y-%m-%d %H:%M:%S").to_string(),
                time_source: "NTP".to_string(),
                offset_ms,
            }
        }
        Err(_) => {
            if let Ok(mut guard) = ntp_cache().lock() {
                *guard = Some(NtpCacheEntry {
                    is_ntp: false,
                    offset_ms: 0,
                    checked_at: Instant::now(),
                });
            }
            local_time_result()
        }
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

    let secs_since_1900 =
        u32::from_be_bytes([packet[40], packet[41], packet[42], packet[43]]) as u64;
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
