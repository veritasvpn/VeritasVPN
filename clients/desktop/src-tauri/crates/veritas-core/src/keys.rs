use base64::{engine::general_purpose::STANDARD, Engine};
use x25519_dalek::{PublicKey, StaticSecret};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyPair {
    pub private_key: String,
    pub public_key: String,
}

fn encode_wg_key(bytes: &[u8; 32]) -> String {
    STANDARD.encode(bytes)
}

fn decode_wg_key(b64: &str) -> Result<[u8; 32], String> {
    let bytes = STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("invalid key: {e}"))?;
    bytes
        .try_into()
        .map_err(|_| "WireGuard key must be 32 bytes".into())
}

pub fn generate_keypair() -> KeyPair {
    let secret = StaticSecret::random();
    let public = PublicKey::from(&secret);
    KeyPair {
        private_key: encode_wg_key(&secret.to_bytes()),
        public_key: encode_wg_key(&public.to_bytes()),
    }
}

pub fn b64_key_to_hex(b64: &str) -> Result<String, String> {
    Ok(hex::encode(decode_wg_key(b64)?))
}

/// Derive the WireGuard public key from a private key. Both are standard
/// base64 of 32 raw bytes, the same encoding `generate_keypair` writes and
/// that wg(8) expects. `to_bytes()` returns the unclamped private key.
pub fn public_from_private_b64(private_b64: &str) -> Result<String, String> {
    let secret = StaticSecret::from(decode_wg_key(private_b64)?);
    Ok(encode_wg_key(&PublicKey::from(&secret).to_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    // RFC 7748 §6.1 Alice / Bob X25519 keys. WireGuard uses this curve and
    // standard base64 of the 32 raw bytes (unclamped private key).
    const ALICE_PRIVATE: [u8; 32] = [
        0x77, 0x07, 0x6d, 0x0a, 0x73, 0x18, 0xa5, 0x7d, 0x3c, 0x16, 0xc1, 0x72, 0x51, 0xb2, 0x66,
        0x45, 0xdf, 0x4c, 0x2f, 0x87, 0xeb, 0xc0, 0x99, 0x2a, 0xb1, 0x77, 0xfb, 0xa5, 0x1d, 0xb9,
        0x2c, 0x2a,
    ];
    const ALICE_PUBLIC: [u8; 32] = [
        0x85, 0x20, 0xf0, 0x09, 0x89, 0x30, 0xa7, 0x54, 0x74, 0x8b, 0x7d, 0xdc, 0xb4, 0x3e, 0xf7,
        0x5a, 0x0d, 0xbf, 0x3a, 0x0d, 0x26, 0x38, 0x1a, 0xf4, 0xeb, 0xa4, 0xa9, 0x8e, 0xaa, 0x9b,
        0x4e, 0x6a,
    ];
    const BOB_PRIVATE: [u8; 32] = [
        0x5d, 0xab, 0x08, 0x7e, 0x62, 0x4a, 0x8a, 0x4b, 0x79, 0xe1, 0x7f, 0x8b, 0x83, 0x80, 0x0e,
        0xe6, 0x6f, 0x3b, 0xb1, 0x29, 0x26, 0x18, 0xb6, 0xfd, 0x1c, 0x2f, 0x8b, 0x27, 0xff, 0x88,
        0xe0, 0xeb,
    ];
    const BOB_PUBLIC: [u8; 32] = [
        0xde, 0x9e, 0xdb, 0x7d, 0x7b, 0x7d, 0xc1, 0xb4, 0xd3, 0x5b, 0x61, 0xc2, 0xec, 0xe4, 0x35,
        0x37, 0x3f, 0x83, 0x43, 0xc8, 0x5b, 0x78, 0x67, 0x4d, 0xad, 0xfc, 0x7e, 0x14, 0x6f, 0x88,
        0x2b, 0x4f,
    ];
    const ALICE_PRIVATE_B64: &str = "dwdtCnMYpX08FsFyUbJmRd9ML4frwJkqsXf7pR25LCo=";
    const ALICE_PUBLIC_B64: &str = "hSDwCYkwp1R0i33ctD73Wg2/Og0mOBr066SpjqqbTmo=";
    const BOB_PRIVATE_B64: &str = "XasIfmJKikt54X+Lg4AO5m87sSkmGLb9HC+LJ/+I4Os=";
    const BOB_PUBLIC_B64: &str = "3p7bfXt9wbTTW2HC7OQ1Nz+DQ8hbeGdNrfx+FG+IK08=";

    #[test]
    fn generated_keys_are_32_byte_standard_base64() {
        let pair = generate_keypair();
        assert!(b64_key_to_hex(&pair.private_key).is_ok());
        assert!(b64_key_to_hex(&pair.public_key).is_ok());
        assert_ne!(pair.private_key, pair.public_key);
        assert_eq!(
            public_from_private_b64(&pair.private_key).unwrap(),
            pair.public_key
        );
    }

    #[test]
    fn rejects_a_short_key() {
        let err = b64_key_to_hex(&STANDARD.encode([1u8; 16])).unwrap_err();
        assert!(err.contains("32 bytes"));
    }

    #[test]
    fn rfc7748_alice_bob_pubkey_derivation_and_base64_round_trip() {
        assert_eq!(encode_wg_key(&ALICE_PRIVATE), ALICE_PRIVATE_B64);
        assert_eq!(encode_wg_key(&ALICE_PUBLIC), ALICE_PUBLIC_B64);
        assert_eq!(encode_wg_key(&BOB_PRIVATE), BOB_PRIVATE_B64);
        assert_eq!(encode_wg_key(&BOB_PUBLIC), BOB_PUBLIC_B64);

        assert_eq!(decode_wg_key(ALICE_PRIVATE_B64).unwrap(), ALICE_PRIVATE);
        assert_eq!(decode_wg_key(ALICE_PUBLIC_B64).unwrap(), ALICE_PUBLIC);
        assert_eq!(decode_wg_key(BOB_PRIVATE_B64).unwrap(), BOB_PRIVATE);
        assert_eq!(decode_wg_key(BOB_PUBLIC_B64).unwrap(), BOB_PUBLIC);

        // Private-key bytes must come back unclamped, matching wg(8) encoding.
        assert_eq!(StaticSecret::from(ALICE_PRIVATE).to_bytes(), ALICE_PRIVATE);
        assert_eq!(StaticSecret::from(BOB_PRIVATE).to_bytes(), BOB_PRIVATE);

        assert_eq!(
            public_from_private_b64(ALICE_PRIVATE_B64).unwrap(),
            ALICE_PUBLIC_B64
        );
        assert_eq!(
            public_from_private_b64(BOB_PRIVATE_B64).unwrap(),
            BOB_PUBLIC_B64
        );

        assert_eq!(
            b64_key_to_hex(ALICE_PRIVATE_B64).unwrap(),
            hex::encode(ALICE_PRIVATE)
        );
        assert_eq!(
            b64_key_to_hex(ALICE_PUBLIC_B64).unwrap(),
            hex::encode(ALICE_PUBLIC)
        );
    }
}
