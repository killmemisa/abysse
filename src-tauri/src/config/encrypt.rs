use crate::utils::dirs::{encryption_key_path, get_encryption_key};
use aes_gcm::{
    Aes256Gcm,
    aead::{Aead as _, KeyInit as _},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::DeserializeOwned};
use std::cell::Cell;
use std::future::Future;
use std::path::Path;

const NONCE_LENGTH: usize = 12;

// Use task-local context so the flag follows the async task across threads
tokio::task_local! {
    static ENCRYPTION_ACTIVE: Cell<bool>;
}

pub fn encrypt_data(data: &str) -> Result<String, Box<dyn std::error::Error>> {
    encrypt_with_key(data, &get_encryption_key()?)
}

pub(crate) fn encrypt_with_key(data: &str, key: &[u8]) -> Result<String, Box<dyn std::error::Error>> {
    let cipher = Aes256Gcm::new_from_slice(key)?;

    let mut nonce = [0u8; NONCE_LENGTH];
    getrandom::fill(&mut nonce)?;

    let ciphertext = cipher
        .encrypt((&nonce).into(), data.as_bytes())
        .map_err(|e| format!("Encryption failed: {e}"))?;

    let mut combined = nonce.to_vec();
    combined.extend(ciphertext);
    Ok(STANDARD.encode(combined))
}

pub fn decrypt_data(encrypted: &str) -> Result<String, Box<dyn std::error::Error>> {
    decrypt_data_at(encrypted, &encryption_key_path()?)
}

fn decrypt_data_at(encrypted: &str, key_path: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let encryption_key = std::fs::read(key_path)?;
    let cipher = Aes256Gcm::new_from_slice(&encryption_key)?;
    let data = STANDARD.decode(encrypted)?;
    if data.len() < NONCE_LENGTH {
        return Err("Invalid encrypted data".into());
    }

    let (nonce, ciphertext) = data.split_at(NONCE_LENGTH);
    let nonce: &[u8; NONCE_LENGTH] = nonce.try_into()?;

    let plaintext = cipher
        .decrypt(nonce.into(), ciphertext)
        .map_err(|e| format!("Decryption failed: {e}"))?;

    String::from_utf8(plaintext).map_err(|e| e.into())
}

/// Whether the key at `key_path` opens `encrypted`. A missing key opens nothing; a key that exists
/// but cannot be read is an error rather than a reason to give the value up.
pub(crate) fn opens_with(encrypted: &str, key_path: &Path) -> std::io::Result<bool> {
    match decrypt_data_at(encrypted, key_path) {
        Ok(_) => Ok(true),
        Err(error) => match error.downcast::<std::io::Error>() {
            Ok(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Ok(error) => Err(*error),
            Err(_) => Ok(false),
        },
    }
}

pub fn serialize_encrypted<T, S>(value: &T, serializer: S) -> Result<S::Ok, S::Error>
where
    T: Serialize,
    S: Serializer,
{
    if is_encryption_active() {
        let json = serde_json::to_string(value).map_err(serde::ser::Error::custom)?;
        let encrypted = encrypt_data(&json).map_err(serde::ser::Error::custom)?;
        serializer.serialize_str(&encrypted)
    } else {
        value.serialize(serializer)
    }
}

pub fn deserialize_encrypted<'a, D, T>(deserializer: D) -> Result<T, D::Error>
where
    T: for<'de> Deserialize<'de> + Default,
    D: Deserializer<'a>,
{
    if is_encryption_active() {
        let encrypted_opt: Option<String> = Option::deserialize(deserializer)?;

        match encrypted_opt {
            Some(encrypted) if !encrypted.is_empty() => {
                let decrypted_string = decrypt_data(&encrypted).map_err(serde::de::Error::custom)?;
                serde_json::from_str(&decrypted_string).map_err(serde::de::Error::custom)
            }
            _ => Ok(T::default()),
        }
    } else {
        T::deserialize(deserializer)
    }
}

pub(crate) fn parse_encrypted_yaml<T: DeserializeOwned>(yaml: &str) -> serde_yaml_ng::Result<T> {
    ENCRYPTION_ACTIVE.sync_scope(Cell::new(true), || serde_yaml_ng::from_str(yaml))
}

pub async fn with_encryption<F, Fut, R>(f: F) -> R
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = R>,
{
    ENCRYPTION_ACTIVE.scope(Cell::new(true), f()).await
}

fn is_encryption_active() -> bool {
    ENCRYPTION_ACTIVE.try_with(|c| c.get()).unwrap_or(false)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use crate::utils::dirs::get_or_create_encryption_key_at;
    use std::fs;

    const MESSAGE: &str = "synthetic settings";

    fn legacy_ciphertext(key: &[u8; 32]) -> String {
        let nonce = [0; NONCE_LENGTH];
        let cipher = Aes256Gcm::new_from_slice(key).unwrap();
        let mut bytes = nonce.to_vec();
        bytes.extend(cipher.encrypt((&nonce).into(), MESSAGE.as_bytes()).unwrap());
        STANDARD.encode(bytes)
    }

    #[test]
    fn decryption_does_not_create_missing_key_or_parent() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let key = temp.path().join(".encryption_key");
        let missing = temp.path().join("missing");
        let neighbor = temp.path().join("neighbor");
        fs::write(&neighbor, b"unchanged")?;
        let encrypted = legacy_ciphertext(&[1; 32]);

        assert!(decrypt_data_at(&encrypted, &key).is_err());
        assert!(decrypt_data_at(&encrypted, &missing.join(".encryption_key")).is_err());
        assert!(fs::read(neighbor)? == b"unchanged");
        assert_eq!((key.try_exists()?, missing.try_exists()?), (false, false));
        Ok(())
    }

    #[test]
    fn decryption_uses_existing_key_without_replacing_it() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join(".encryption_key");
        let key = [1; 32];
        let encrypted = legacy_ciphertext(&key);
        fs::write(&path, key)?;
        assert!(decrypt_data_at(&encrypted, &path).is_ok_and(|data| data == MESSAGE));
        assert!(fs::read(&path)? == key);

        for invalid in [&[2; 32][..], &[3; 31][..]] {
            fs::write(&path, invalid)?;
            assert!(decrypt_data_at(&encrypted, &path).is_err());
            assert!(fs::read(&path)? == invalid);
        }
        Ok(())
    }

    #[test]
    fn decryption_propagates_key_read_errors() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join(".encryption_key");
        fs::create_dir(&path)?;
        let encrypted = legacy_ciphertext(&[1; 32]);

        let result = decrypt_data_at(&encrypted, &path);
        assert!(result.is_err_and(|error| error.is::<std::io::Error>()));
        assert!(path.is_dir());
        Ok(())
    }

    #[test]
    fn only_the_key_that_encrypted_a_value_opens_it() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join(".encryption_key");
        let encrypted = legacy_ciphertext(&[1; 32]);
        assert!(!opens_with(&encrypted, &path)?, "a missing key opens nothing");
        fs::write(&path, [2; 32])?;
        assert!(!opens_with(&encrypted, &path)?);
        fs::write(&path, [1; 32])?;
        assert!(opens_with(&encrypted, &path)?);
        fs::remove_file(&path)?;
        fs::create_dir(&path)?;
        assert!(
            opens_with(&encrypted, &path).is_err(),
            "an unreadable key is not another key"
        );
        Ok(())
    }

    #[test]
    fn first_encryption_creates_a_reusable_key() -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("new").join(".encryption_key");
        let key = get_or_create_encryption_key_at(&path)?;
        let encrypted = encrypt_with_key(MESSAGE, &key).expect("synthetic encryption failed");
        assert_eq!(key.len(), 32);
        assert!(decrypt_data_at(&encrypted, &path).is_ok_and(|data| data == MESSAGE));
        assert!(get_or_create_encryption_key_at(&path)? == key);
        assert!(fs::read(&path)? == key);
        Ok(())
    }
}
