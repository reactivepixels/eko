//! Server passwords: the macOS Keychain, with a file fallback.
//!
//! Passwords live in the login Keychain under the service [`KEYCHAIN_SERVICE`]. The
//! signed and notarized app keeps the same code identity across updates, so an item it
//! writes stays readable by every later version without a prompt.
//!
//! A `secrets.json` file under the app data dir (0600, lightly obfuscated, NOT
//! encrypted) is kept only as a fallback, for when the Keychain cannot be used:
//! - the app runs translocated (an unsigned or quarantined copy started from a random
//!   read-only path), where Keychain items do not survive a relaunch;
//! - a Keychain write fails, or does not read back.
//!
//! Releases up to 0.5.3 built `keyring` without a platform backend, so it fell back to
//! an in-memory mock and every password went to the file only. On first read, a
//! password found only in the file is moved into the Keychain and dropped from the
//! file, so an existing login keeps working after the update.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Keychain service for the desktop app. `eko-cli` uses its own service on purpose.
pub const KEYCHAIN_SERVICE: &str = "com.reactivepixels.eko";

const SECRET_PAD: &[u8] = b"eko-secret-pad-v1-not-for-real-security";

/// A place a password can be kept. Two real ones (Keychain, file) and in-memory ones in
/// the tests.
trait Vault {
    fn get(&self, key: &str) -> Option<String>;
    /// `true` only when the value is stored.
    fn set(&self, key: &str, value: &str) -> bool;
    fn delete(&self, key: &str);
}

/// Store `value`. It goes to the Keychain when one is usable and reads back; the file
/// gets it only when that fails. Either way the other store is cleared of stale copies.
fn store(keychain: Option<&dyn Vault>, file: &dyn Vault, key: &str, value: &str) {
    if let Some(kc) = keychain {
        if kc.set(key, value) && kc.get(key).as_deref() == Some(value) {
            file.delete(key);
            return;
        }
    }
    file.set(key, value);
}

/// Read a password: Keychain first, then the file. A value found only in the file is
/// moved into the Keychain when possible.
fn load(keychain: Option<&dyn Vault>, file: &dyn Vault, key: &str) -> Option<String> {
    if let Some(v) = keychain.and_then(|kc| kc.get(key)) {
        return Some(v);
    }
    let v = file.get(key)?;
    if keychain.is_some() {
        store(keychain, file, key, &v);
    }
    Some(v)
}

fn remove(keychain: Option<&dyn Vault>, file: &dyn Vault, key: &str) {
    if let Some(kc) = keychain {
        kc.delete(key);
    }
    file.delete(key);
}

// ── Keychain ────────────────────────────────────────────────────────────────

struct Keychain;

impl Vault for Keychain {
    fn get(&self, key: &str) -> Option<String> {
        keyring::Entry::new(KEYCHAIN_SERVICE, key)
            .ok()?
            .get_password()
            .ok()
    }
    fn set(&self, key: &str, value: &str) -> bool {
        keyring::Entry::new(KEYCHAIN_SERVICE, key)
            .and_then(|e| e.set_password(value))
            .is_ok()
    }
    fn delete(&self, key: &str) {
        if let Ok(e) = keyring::Entry::new(KEYCHAIN_SERVICE, key) {
            let _ = e.delete_credential(); // a missing item is fine
        }
    }
}

/// A translocated bundle runs from `…/AppTranslocation/…`. Its code identity is not
/// stable, so Keychain items written there are not readable on the next launch and can
/// raise prompts. Use the file only in that case.
fn keychain() -> Option<&'static dyn Vault> {
    let translocated = std::env::current_exe()
        .map(|p| p.to_string_lossy().contains("/AppTranslocation/"))
        .unwrap_or(false);
    if translocated {
        None
    } else {
        Some(&Keychain)
    }
}

// ── File fallback ───────────────────────────────────────────────────────────

struct SecretsFile(Option<PathBuf>);

impl SecretsFile {
    fn for_app(app: &tauri::AppHandle) -> Self {
        Self(
            app.path()
                .app_data_dir()
                .ok()
                .map(|d| d.join("secrets.json")),
        )
    }
    fn read(&self) -> HashMap<String, String> {
        self.0
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }
    fn write(&self, map: &HashMap<String, String>) -> bool {
        let Some(path) = &self.0 else {
            return false;
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        serde_json::to_string(map)
            .ok()
            .is_some_and(|raw| write_private_file(path, raw.as_bytes()).is_ok())
    }
}

impl Vault for SecretsFile {
    fn get(&self, key: &str) -> Option<String> {
        self.read().get(key).and_then(|v| deobfuscate(v))
    }
    fn set(&self, key: &str, value: &str) -> bool {
        let mut map = self.read();
        map.insert(key.to_owned(), obfuscate(value));
        self.write(&map)
    }
    fn delete(&self, key: &str) {
        let mut map = self.read();
        if map.remove(key).is_some() {
            self.write(&map);
        }
    }
}

fn obfuscate(value: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = value
        .as_bytes()
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn deobfuscate(encoded: &str) -> Option<String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let plain: Vec<u8> = bytes
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SECRET_PAD[i % SECRET_PAD.len()])
        .collect();
    String::from_utf8(plain).ok()
}

/// Write `bytes` to `path`, creating it readable by the owner only from the first byte
/// (no window where a fresh file has the default umask). A file that already exists keeps
/// its content replaced and is tightened to 0600 as well.
fn write_private_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let existed = path.exists();
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    // `mode` only applies when the file is created. One that was already there keeps its old
    // permissions, so tighten those.
    #[cfg(unix)]
    if existed {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = existed;
    file.write_all(bytes)
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn secret_set(app: tauri::AppHandle, key: String, value: String) -> Result<(), String> {
    store(keychain(), &SecretsFile::for_app(&app), &key, &value);
    Ok(())
}

#[tauri::command]
pub fn secret_get(app: tauri::AppHandle, key: String) -> Result<Option<String>, String> {
    Ok(load(keychain(), &SecretsFile::for_app(&app), &key))
}

/// Delete a secret from both stores; idempotent.
#[tauri::command]
pub fn secret_delete(app: tauri::AppHandle, key: String) -> Result<(), String> {
    remove(keychain(), &SecretsFile::for_app(&app), &key);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// In-memory vault. `broken` refuses every write, like a locked Keychain.
    #[derive(Default)]
    struct Mem {
        map: RefCell<HashMap<String, String>>,
        broken: bool,
    }
    impl Vault for Mem {
        fn get(&self, key: &str) -> Option<String> {
            self.map.borrow().get(key).cloned()
        }
        fn set(&self, key: &str, value: &str) -> bool {
            if self.broken {
                return false;
            }
            self.map.borrow_mut().insert(key.into(), value.into());
            true
        }
        fn delete(&self, key: &str) {
            self.map.borrow_mut().remove(key);
        }
    }

    #[test]
    fn a_new_password_goes_to_the_keychain_only() {
        let (kc, file) = (Mem::default(), Mem::default());
        store(Some(&kc), &file, "navidrome-1", "pw");
        assert_eq!(kc.get("navidrome-1").as_deref(), Some("pw"));
        assert_eq!(file.get("navidrome-1"), None);
    }

    #[test]
    fn a_file_only_password_moves_into_the_keychain_on_first_read() {
        let (kc, file) = (Mem::default(), Mem::default());
        file.set("navidrome-1", "pw");
        assert_eq!(load(Some(&kc), &file, "navidrome-1").as_deref(), Some("pw"));
        assert_eq!(kc.get("navidrome-1").as_deref(), Some("pw"));
        assert_eq!(file.get("navidrome-1"), None);
    }

    #[test]
    fn a_broken_keychain_keeps_the_file_copy() {
        let kc = Mem {
            broken: true,
            ..Mem::default()
        };
        let file = Mem::default();
        file.set("navidrome-1", "pw");
        assert_eq!(load(Some(&kc), &file, "navidrome-1").as_deref(), Some("pw"));
        assert_eq!(file.get("navidrome-1").as_deref(), Some("pw"));

        store(Some(&kc), &file, "navidrome-2", "pw2");
        assert_eq!(file.get("navidrome-2").as_deref(), Some("pw2"));
    }

    #[test]
    fn without_a_keychain_the_file_is_used() {
        let file = Mem::default();
        store(None, &file, "navidrome-1", "pw");
        assert_eq!(load(None, &file, "navidrome-1").as_deref(), Some("pw"));
    }

    #[test]
    fn the_keychain_wins_over_a_stale_file_copy() {
        let (kc, file) = (Mem::default(), Mem::default());
        kc.set("navidrome-1", "new");
        file.set("navidrome-1", "old");
        assert_eq!(
            load(Some(&kc), &file, "navidrome-1").as_deref(),
            Some("new")
        );
    }

    #[test]
    fn delete_clears_both_stores() {
        let (kc, file) = (Mem::default(), Mem::default());
        kc.set("navidrome-1", "a");
        file.set("navidrome-1", "b");
        remove(Some(&kc), &file, "navidrome-1");
        assert_eq!(kc.get("navidrome-1"), None);
        assert_eq!(file.get("navidrome-1"), None);
    }

    #[test]
    fn obfuscation_round_trips() {
        assert_eq!(
            deobfuscate(&obfuscate("pässword")).as_deref(),
            Some("pässword")
        );
    }

    #[cfg(unix)]
    mod file {
        use super::super::write_private_file;
        use std::os::unix::fs::PermissionsExt;

        #[test]
        fn a_new_secrets_file_is_owner_only() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("secrets.json");
            // The mode must come from the create call itself: nothing chmods a new file
            // later, and the usual umask (022) would otherwise leave it 0644.
            write_private_file(&path, b"{}").unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            assert_eq!(std::fs::read(&path).unwrap(), b"{}");
        }

        #[test]
        fn an_existing_loose_file_is_tightened_and_replaced() {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("secrets.json");
            std::fs::write(&path, b"old old old").unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
            write_private_file(&path, b"{}").unwrap();
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
            assert_eq!(std::fs::read(&path).unwrap(), b"{}");
        }
    }
}
