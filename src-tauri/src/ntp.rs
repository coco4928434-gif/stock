use chrono::{DateTime, Duration as ChronoDuration, Local, TimeZone, Utc};
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::models::TimeResult;

const NTP_SERVERS: &[&str] = &[
    "time.windows.com:123",
    "time.google.com:123",
    "pool.ntp.org:123",
];
const NTP_UNIX_EPOCH_DIFF: u64 = 2_208_988_800;
const NTP_TIMEOUT_MS: u64 = 2_500;
const NTP_CACHE_OK_SECS: u64 = 300;
const NTP_CACHE_FAIL_SECS: u64 = 60;

struct NtpCacheEntry {
    ntp_utc_at_check: Option<DateTime<Utc>>,
    checked_at: Instant,
}

static NTP_CACHE: OnceLock<Mutex<Option<NtpCacheEntry>>> = OnceLock::new();

fn ntp_cache() -> &'static Mutex<Option<NtpCacheEntry>> {
    NTP_CACHE.get_or_init(|| Mutex::new(None))
}

fn time_result_from_ntp_utc(ntp_utc: DateTime<Utc>) -> TimeResult {
    let offset_ms = ntp_utc.timestamp_millis() - Utc::now().timestamp_millis();
    let ntp_local: DateTime<Local> = ntp_utc.with_timezone(&Local);
    TimeResult {
        timestamp: ntp_local.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
        display_timestamp: ntp_local.format("%d/%m/%Y %H:%M:%S").to_string(),
        time_source: "NTP".to_string(),
        offset_ms,
    }
}

fn time_result_from_cache(entry: &NtpCacheEntry) -> Option<TimeResult> {
    let elapsed = entry.checked_at.elapsed();
    match entry.ntp_utc_at_check {
        Some(ntp_utc_at_check) => {
            if elapsed < Duration::from_secs(NTP_CACHE_OK_SECS) {
                let elapsed_chrono =
                    ChronoDuration::from_std(elapsed).unwrap_or_else(|_| ChronoDuration::zero());
                let monotonic_utc = ntp_utc_at_check + elapsed_chrono;
                Some(time_result_from_ntp_utc(monotonic_utc))
            } else {
                None
            }
        }
        None => {
            if elapsed < Duration::from_secs(NTP_CACHE_FAIL_SECS) {
                Some(local_time_result())
            } else {
                None
            }
        }
    }
}

/// Queries SNTP v4 servers (UDP port 123) with fallback servers and a short timeout.
/// Caches the monotonic `ntp_utc_at_check + checked_at.elapsed()` so cached NTP time
/// remains immune to local system clock edits.
pub fn fetch_time_or_local() -> TimeResult {
    {
        let guard = ntp_cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref entry) = *guard {
            if let Some(res) = time_result_from_cache(entry) {
                return res;
            }
        }
    }

    match query_sntp_with_fallbacks(Duration::from_millis(NTP_TIMEOUT_MS)) {
        Ok(ntp_utc) => {
            let mut guard = ntp_cache().lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(NtpCacheEntry {
                ntp_utc_at_check: Some(ntp_utc),
                checked_at: Instant::now(),
            });
            time_result_from_ntp_utc(ntp_utc)
        }
        Err(_) => {
            let mut guard = ntp_cache().lock().unwrap_or_else(|e| e.into_inner());
            *guard = Some(NtpCacheEntry {
                ntp_utc_at_check: None,
                checked_at: Instant::now(),
            });
            local_time_result()
        }
    }
}

pub fn local_time_result() -> TimeResult {
    let now = Local::now();
    TimeResult {
        timestamp: now.to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
        display_timestamp: now.format("%d/%m/%Y %H:%M:%S").to_string(),
        time_source: "LOCAL".to_string(),
        offset_ms: 0,
    }
}

fn query_sntp_with_fallbacks(timeout: Duration) -> Result<DateTime<Utc>, String> {
    let mut last_err = "No NTP servers configured".to_string();
    for server in NTP_SERVERS {
        match query_sntp(server, timeout) {
            Ok(dt) => return Ok(dt),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn parse_sntp_response(packet: &[u8]) -> Result<DateTime<Utc>, String> {
    if packet.len() < 48 {
        return Err("Invalid NTP packet length".to_string());
    }

    let li = (packet[0] >> 6) & 0x03;
    let mode = packet[0] & 0x07;
    let stratum = packet[1];

    if li == 3 {
        return Err("NTP server reports unsynchronized clock (LI=3)".to_string());
    }
    if mode != 4 {
        return Err(format!("Unexpected NTP mode: {mode}"));
    }
    if stratum == 0 {
        return Err("Invalid NTP stratum 0 (Kiss-o'-Death)".to_string());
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

fn query_sntp_addr(resolved: SocketAddr, timeout: Duration) -> Result<DateTime<Utc>, String> {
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
    packet[0] = 0x23; // LI=0, VN=4, Mode=3 (Client)

    socket
        .send_to(&packet, resolved)
        .map_err(|e| format!("UDP send failed: {e}"))?;

    let (len, peer_addr) = socket
        .recv_from(&mut packet)
        .map_err(|e| format!("UDP recv failed: {e}"))?;

    if peer_addr != resolved {
        return Err("SNTP response peer address mismatch".to_string());
    }

    parse_sntp_response(&packet[..len])
}

fn query_sntp(addr: &str, timeout: Duration) -> Result<DateTime<Utc>, String> {
    let resolved_addrs: Vec<SocketAddr> = addr
        .to_socket_addrs()
        .map_err(|e| format!("DNS resolve failed: {e}"))?
        .collect();

    if resolved_addrs.is_empty() {
        return Err("No socket address resolved".to_string());
    }

    let mut last_err = "No socket address succeeded".to_string();
    for resolved in resolved_addrs {
        match query_sntp_addr(resolved, timeout) {
            Ok(dt) => return Ok(dt),
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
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

    #[test]
    fn parse_sntp_validates_li_mode_and_stratum() {
        let mut pkt = [0u8; 48];
        let valid_secs = (NTP_UNIX_EPOCH_DIFF + 1_700_000_000) as u32;
        pkt[40..44].copy_from_slice(&valid_secs.to_be_bytes());

        // Valid: LI=0, VN=4, Mode=4 (0x24), Stratum=2
        pkt[0] = 0x24;
        pkt[1] = 2;
        assert!(parse_sntp_response(&pkt).is_ok());

        // Invalid LI=3
        pkt[0] = (3 << 6) | 0x24;
        assert!(parse_sntp_response(&pkt).is_err());

        // Invalid Mode=3 (client instead of server)
        pkt[0] = 0x23;
        assert!(parse_sntp_response(&pkt).is_err());

        // Invalid Stratum=0
        pkt[0] = 0x24;
        pkt[1] = 0;
        assert!(parse_sntp_response(&pkt).is_err());
    }

    #[test]
    fn cached_ntp_uses_monotonic_elapsed_time() {
        let base_utc = Utc.with_ymd_and_hms(2026, 6, 15, 12, 0, 0).unwrap();
        let entry = NtpCacheEntry {
            ntp_utc_at_check: Some(base_utc),
            checked_at: Instant::now(),
        };
        let res = time_result_from_cache(&entry).expect("cache hit");
        assert_eq!(res.time_source, "NTP");
        assert!(res.display_timestamp.starts_with("15/06/2026"));
    }
}
