use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use hmac::{Hmac, Mac};
use qrcode::{render::svg, EcLevel, QrCode};
use rand::{rngs::OsRng, Rng, RngCore};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

/// Generates a 32-byte random shared key encoded as standard base64 (no newlines).
pub fn generate_shared_key_b64() -> String {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    STANDARD.encode(key)
}

/// Generates a lowercase hex string of `byte_len` random bytes.
pub fn generate_random_hex(byte_len: usize) -> String {
    let mut bytes = vec![0u8; byte_len];
    OsRng.fill_bytes(&mut bytes);
    hex_encode(&bytes)
}

/// Generates a 6-digit zero-padded pairing code `"000000".."999999"` using `OsRng`.
pub fn generate_pair_code() -> String {
    let code: u32 = OsRng.gen_range(0..1_000_000);
    format!("{code:06}")
}

/// Computes HMAC-SHA256 over `message` using a base64-encoded 32-byte key, returning lowercase hex.
pub fn hmac_sha256_hex(key_b64: &str, message: &str) -> Result<String, String> {
    let key = decode_key_32(key_b64)?;
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&key)
        .map_err(|e| format!("Invalid HMAC key: {e}"))?;
    mac.update(message.as_bytes());
    Ok(hex_encode(&mac.finalize().into_bytes()))
}

/// Verifies a lowercase hex HMAC-SHA256 tag in constant time.
pub fn verify_hmac_hex(key_b64: &str, message: &str, expected_hex: &str) -> Result<bool, String> {
    let key = decode_key_32(key_b64)?;
    let Ok(expected) = hex_decode(expected_hex.trim()) else {
        return Ok(false);
    };
    if expected.len() != 32 {
        return Ok(false);
    }
    let mut mac = <HmacSha256 as Mac>::new_from_slice(&key)
        .map_err(|e| format!("Invalid HMAC key: {e}"))?;
    mac.update(message.as_bytes());
    Ok(mac.verify_slice(&expected).is_ok())
}

/// Encrypts `plaintext` with AES-256-GCM using a 32-byte base64 key and random 12-byte IV.
/// Returns `(iv_b64, ct_b64)` in standard base64 with no line wrapping.
pub fn encrypt_frame(key_b64: &str, plaintext: &str) -> Result<(String, String), String> {
    let key = decode_key_32(key_b64)?;
    let cipher =
        Aes256Gcm::new_from_slice(&key).map_err(|e| format!("AES-256-GCM init failed: {e}"))?;
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);
    let ct = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_bytes(),
                aad: b"",
            },
        )
        .map_err(|e| format!("AES-256-GCM encryption failed: {e}"))?;
    Ok((STANDARD.encode(iv), STANDARD.encode(ct)))
}

/// Decrypts `(iv_b64, ct_b64)` with AES-256-GCM using a 32-byte base64 key and empty AAD.
pub fn decrypt_frame(key_b64: &str, iv_b64: &str, ct_b64: &str) -> Result<String, String> {
    let key = decode_key_32(key_b64)?;
    let iv = STANDARD
        .decode(iv_b64.trim())
        .map_err(|e| format!("Invalid IV base64: {e}"))?;
    if iv.len() != 12 {
        return Err(format!("Invalid IV length: expected 12, got {}", iv.len()));
    }
    let ct = STANDARD
        .decode(ct_b64.trim())
        .map_err(|e| format!("Invalid ciphertext base64: {e}"))?;
    let cipher =
        Aes256Gcm::new_from_slice(&key).map_err(|e| format!("AES-256-GCM init failed: {e}"))?;
    let pt = cipher
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &ct,
                aad: b"",
            },
        )
        .map_err(|_| "AES-256-GCM decryption failed".to_string())?;
    String::from_utf8(pt).map_err(|e| format!("Decrypted payload is not valid UTF-8: {e}"))
}

/// Wraps a base64 32-byte shared key using `SHA256("locus-pair:" + code + ":" + client_nonce)`.
/// Returns `(iv_b64, wrapped_b64)`.
pub fn wrap_key_with_code(
    code: &str,
    client_nonce: &str,
    key_b64: &str,
) -> Result<(String, String), String> {
    let raw_key = decode_key_32(key_b64)?;
    let wrap_key = derive_pair_wrap_key(code, client_nonce);
    let cipher = Aes256Gcm::new_from_slice(&wrap_key)
        .map_err(|e| format!("AES-256-GCM init failed: {e}"))?;
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut iv);
    let ct = cipher
        .encrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &raw_key,
                aad: b"",
            },
        )
        .map_err(|e| format!("Key wrap failed: {e}"))?;
    Ok((STANDARD.encode(iv), STANDARD.encode(ct)))
}

/// Unwraps a shared key wrapped with `wrap_key_with_code`, returning the base64 32-byte key.
pub fn unwrap_key_with_code(
    code: &str,
    client_nonce: &str,
    iv_b64: &str,
    wrapped_b64: &str,
) -> Result<String, String> {
    let wrap_key = derive_pair_wrap_key(code, client_nonce);
    let iv = STANDARD
        .decode(iv_b64.trim())
        .map_err(|e| format!("Invalid IV base64: {e}"))?;
    if iv.len() != 12 {
        return Err(format!("Invalid IV length: expected 12, got {}", iv.len()));
    }
    let wrapped = STANDARD
        .decode(wrapped_b64.trim())
        .map_err(|e| format!("Invalid wrapped key base64: {e}"))?;
    let cipher = Aes256Gcm::new_from_slice(&wrap_key)
        .map_err(|e| format!("AES-256-GCM init failed: {e}"))?;
    let raw_key = cipher
        .decrypt(
            Nonce::from_slice(&iv),
            Payload {
                msg: &wrapped,
                aad: b"",
            },
        )
        .map_err(|_| "Key unwrap failed".to_string())?;
    if raw_key.len() != 32 {
        return Err(format!(
            "Unwrapped key has invalid length: {}",
            raw_key.len()
        ));
    }
    Ok(STANDARD.encode(raw_key))
}

/// Renders a crisp QR code SVG (`EcLevel::M`, `#09090b` dark, `#ffffff` light, quiet zone on).
pub fn render_qr_svg(payload_json: &str) -> Result<String, String> {
    let code = QrCode::with_error_correction_level(payload_json.as_bytes(), EcLevel::M)
        .map_err(|e| format!("QR generation failed: {e}"))?;
    Ok(code
        .render::<svg::Color<'_>>()
        .quiet_zone(true)
        .dark_color(svg::Color("#09090b"))
        .light_color(svg::Color("#ffffff"))
        .build())
}

fn derive_pair_wrap_key(code: &str, client_nonce: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(format!("locus-pair:{code}:{client_nonce}").as_bytes());
    hasher.finalize().into()
}

fn decode_key_32(key_b64: &str) -> Result<[u8; 32], String> {
    let bytes = STANDARD
        .decode(key_b64.trim())
        .map_err(|e| format!("Invalid base64 key: {e}"))?;
    if bytes.len() != 32 {
        return Err(format!(
            "Invalid key length: expected 32 bytes, got {}",
            bytes.len()
        ));
    }
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&bytes);
    Ok(arr)
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn hex_decode(hex: &str) -> Result<Vec<u8>, String> {
    if hex.len() % 2 != 0 {
        return Err("Odd hex length".to_string());
    }
    let mut out = Vec::with_capacity(hex.len() / 2);
    let bytes = hex.as_bytes();
    for pair in bytes.chunks_exact(2) {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Result<u8, String> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err("Invalid hex character".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_encrypt_decrypt() {
        let key = generate_shared_key_b64();
        let msg = r#"{"n":1,"msg":{"type":"ping","tsMs":12345}}"#;
        let (iv, ct) = encrypt_frame(&key, msg).unwrap();
        let pt = decrypt_frame(&key, &iv, &ct).unwrap();
        assert_eq!(pt, msg);
    }

    #[test]
    fn hmac_sign_and_verify() {
        let key = generate_shared_key_b64();
        let msg = "locus-auth:dev1:nonce1:nonce2:1700000000000";
        let sig = hmac_sha256_hex(&key, msg).unwrap();
        assert_eq!(sig.len(), 64);
        assert!(verify_hmac_hex(&key, msg, &sig).unwrap());
        assert!(!verify_hmac_hex(&key, "tampered", &sig).unwrap());
        assert!(!verify_hmac_hex(&key, msg, "deadbeef").unwrap());
    }

    #[test]
    fn wrap_and_unwrap_key() {
        let key = generate_shared_key_b64();
        let code = generate_pair_code();
        assert_eq!(code.len(), 6);
        let nonce = generate_random_hex(16);
        let (iv, wrapped) = wrap_key_with_code(&code, &nonce, &key).unwrap();
        let unwrapped = unwrap_key_with_code(&code, &nonce, &iv, &wrapped).unwrap();
        assert_eq!(unwrapped, key);
        assert!(unwrap_key_with_code("000000", &nonce, &iv, &wrapped).is_err() || code == "000000");
    }

    #[test]
    fn qr_svg_renders() {
        let svg = render_qr_svg(r#"{"v":1,"id":"abc"}"#).unwrap();
        assert!(svg.contains("<svg"));
        assert!(svg.contains("#09090b"));
    }
}
