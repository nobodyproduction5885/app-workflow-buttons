use base64::{engine::general_purpose, Engine as _};
use thiserror::Error;

#[cfg(windows)]
use std::ffi::c_void;

#[cfg(windows)]
use windows::Win32::Security::Cryptography::{
    CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB,
};

#[cfg(windows)]
extern "system" {
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}

#[derive(Debug, Error)]
pub enum SecureStorageError {
    #[cfg(not(windows))]
    #[error("Secure storage is unsupported on this platform")]
    Unsupported,
    #[error("The operating-system secure storage operation failed")]
    Platform,
    #[error("The encrypted payload is not valid base64")]
    InvalidBase64,
    #[error("The decrypted payload is not valid UTF-8")]
    InvalidUtf8,
}

type Result<T> = std::result::Result<T, SecureStorageError>;

#[cfg(windows)]
fn encrypt_bytes(plaintext: &[u8]) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: plaintext.len() as u32,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(&input, None, None, None, None, 0, &mut output)
            .map_err(|_| SecureStorageError::Platform)?;
    }
    let encrypted =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        let _ = LocalFree(output.pbData as *mut c_void);
    }
    Ok(encrypted)
}

#[cfg(not(windows))]
fn encrypt_bytes(_plaintext: &[u8]) -> Result<Vec<u8>> {
    Err(SecureStorageError::Unsupported)
}

#[cfg(windows)]
fn decrypt_bytes(ciphertext: &[u8]) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: ciphertext.len() as u32,
        pbData: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(&input, None, None, None, None, 0, &mut output)
            .map_err(|_| SecureStorageError::Platform)?;
    }
    let decrypted =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        let _ = LocalFree(output.pbData as *mut c_void);
    }
    Ok(decrypted)
}

#[cfg(not(windows))]
fn decrypt_bytes(_ciphertext: &[u8]) -> Result<Vec<u8>> {
    Err(SecureStorageError::Unsupported)
}

pub fn encrypt_to_base64(plaintext: &str) -> Result<String> {
    Ok(general_purpose::STANDARD.encode(encrypt_bytes(plaintext.as_bytes())?))
}

pub fn decrypt_from_base64(ciphertext: &str) -> Result<String> {
    let decoded = general_purpose::STANDARD
        .decode(ciphertext)
        .map_err(|_| SecureStorageError::InvalidBase64)?;
    String::from_utf8(decrypt_bytes(&decoded)?).map_err(|_| SecureStorageError::InvalidUtf8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn dpapi_round_trip_remains_compatible_with_existing_ciphertext_format() {
        let original = "workflow-buttons secure value";
        let encrypted = encrypt_to_base64(original).expect("encrypt");
        assert_ne!(encrypted, original);
        assert_eq!(decrypt_from_base64(&encrypted).expect("decrypt"), original);
    }

    #[test]
    fn invalid_base64_is_rejected_without_reflecting_input() {
        assert!(matches!(
            decrypt_from_base64("not-base64"),
            Err(SecureStorageError::InvalidBase64)
        ));
    }
}
