use serde::Serialize;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

use crate::security::{mime_type_from_path, parse_http_range, resolve_allowed_media_file, RangeResult};

const STREAM_BUF_SIZE: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaServerConfig {
    pub base_url: String,
    pub token: String,
}

/// Inicia un servidor HTTP local (127.0.0.1 en puerto efímero) con token por sesión
/// que transmite archivos multimedia en chunks de 64 KB con soporte completo de HTTP Range (206).
/// Garantiza reproducción fluida y búsqueda instantánea en WebKitGTK/GStreamer, WebView2 y WebKit
/// sin cargar nunca videos completos en RAM.
pub fn start_media_server() -> MediaServerConfig {
    let listener = TcpListener::bind("127.0.0.1:0")
        .expect("No se pudo iniciar el servidor local de streaming multimedia");
    let port = listener.local_addr().unwrap().port();
    let token = Uuid::new_v4().simple().to_string();

    let server_token = token.clone();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let tok = server_token.clone();
            thread::spawn(move || {
                let _ = handle_connection(stream, &tok);
            });
        }
    });

    MediaServerConfig {
        base_url: format!("http://127.0.0.1:{port}/media"),
        token,
    }
}

fn send_simple(stream: &mut TcpStream, status: &str, body: &[u8]) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {status}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
         Access-Control-Allow-Headers: Range\r\n\
         Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
         Cross-Origin-Resource-Policy: cross-origin\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(resp.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    Ok(())
}

fn handle_connection(mut stream: TcpStream, expected_token: &str) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));

    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    if method.eq_ignore_ascii_case("OPTIONS") {
        return send_simple(&mut stream, "204 No Content", b"");
    }

    let is_head = method.eq_ignore_ascii_case("HEAD");
    if !method.eq_ignore_ascii_case("GET") && !is_head {
        return send_simple(&mut stream, "405 Method Not Allowed", b"Method Not Allowed");
    }

    let full_url = format!("http://127.0.0.1{target}");
    let Ok(parsed) = url::Url::parse(&full_url) else {
        return send_simple(&mut stream, "400 Bad Request", b"Bad Request");
    };

    if parsed.path() != "/media" {
        return send_simple(&mut stream, "404 Not Found", b"Not Found");
    }

    let mut req_token: Option<String> = None;
    let mut req_path: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        if k == "token" {
            req_token = Some(v.into_owned());
        } else if k == "path" {
            req_path = Some(v.into_owned());
        }
    }

    if req_token.as_deref() != Some(expected_token) {
        return send_simple(&mut stream, "403 Forbidden", b"Forbidden");
    }

    let Some(raw_path) = req_path else {
        return send_simple(&mut stream, "400 Bad Request", b"Missing path");
    };

    let Some(canonical) = resolve_allowed_media_file(&raw_path) else {
        return send_simple(&mut stream, "404 Not Found", b"Not Found");
    };

    let Ok(mut file) = File::open(&canonical) else {
        return send_simple(&mut stream, "404 Not Found", b"Unable to open");
    };
    let file_size = file.metadata()?.len();
    let mime = mime_type_from_path(&canonical);

    let (status_line, start, end, content_range_hdr) = if let Some(ref rh) = range_header {
        match parse_http_range(rh, file_size) {
            RangeResult::Unsatisfiable => {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Content-Range: bytes */{file_size}\r\n\
                     Content-Length: 0\r\n\
                     Connection: close\r\n\r\n"
                );
                return stream.write_all(resp.as_bytes());
            }
            RangeResult::Satisfiable(s, e) => (
                "206 Partial Content",
                s,
                e,
                format!("Content-Range: bytes {s}-{e}/{file_size}\r\n"),
            ),
        }
    } else if file_size == 0 {
        ("200 OK", 0, 0, String::new())
    } else {
        ("200 OK", 0, file_size - 1, String::new())
    };

    let mut remaining: u64 = if file_size == 0 { 0 } else { (end - start) + 1 };

    let header = format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: {mime}\r\n\
         Accept-Ranges: bytes\r\n\
         {content_range_hdr}\
         Content-Length: {remaining}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n\
         Cross-Origin-Resource-Policy: cross-origin\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n"
    );
    stream.write_all(header.as_bytes())?;

    if is_head || remaining == 0 {
        return Ok(());
    }

    if start > 0 {
        file.seek(SeekFrom::Start(start))?;
    }

    let mut buf = [0u8; STREAM_BUF_SIZE];
    while remaining > 0 {
        let to_read = (remaining as usize).min(STREAM_BUF_SIZE);
        let n = file.read(&mut buf[..to_read])?;
        if n == 0 {
            break;
        }
        if stream.write_all(&buf[..n]).is_err() {
            // El reproductor cerró la conexión tras hacer seek: comportamiento normal
            break;
        }
        remaining -= n as u64;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn media_server_enforces_token_and_streams_range() {
        let cfg = start_media_server();
        let tmp = std::env::temp_dir().join(format!("cortex_srv_test_{}.mp4", Uuid::new_v4().simple()));
        std::fs::write(&tmp, b"0123456789abcdefghij").unwrap();

        let addr = cfg.base_url.strip_prefix("http://").unwrap().split('/').next().unwrap();
        let encoded_path: String = url::form_urlencoded::byte_serialize(tmp.to_string_lossy().as_bytes()).collect();

        // 1. Token inválido -> 403
        {
            let mut s = TcpStream::connect(addr).unwrap();
            let req = format!("GET /media?token=wrong&path={encoded_path} HTTP/1.1\r\nHost: {addr}\r\n\r\n");
            s.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 403 Forbidden"));
        }

        // 2. Token válido + Range -> 206 Partial Content exacto
        {
            let mut s = TcpStream::connect(addr).unwrap();
            let req = format!(
                "GET /media?token={}&path={encoded_path} HTTP/1.1\r\nHost: {addr}\r\nRange: bytes=4-9\r\n\r\n",
                cfg.token
            );
            s.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 206 Partial Content"));
            assert!(resp.contains("Content-Range: bytes 4-9/20"));
            assert!(resp.ends_with("456789"));
        }

        let _ = std::fs::remove_file(&tmp);
    }
}
