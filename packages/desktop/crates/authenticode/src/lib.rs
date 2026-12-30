//! Windows Authenticode verification (`WinVerifyTrust` + fast startup `CryptQueryObject`)
//! delegating to `rune_update::authenticode`, plus the build's optional publisher allowlist.
#![cfg(windows)]
#![forbid(unsafe_code)]

use std::path::Path;

pub use rune_update::authenticode::{policy_matches, verify_embedded_signer, verify_file};

/// Publisher CNs accepted for signed release binaries, supplied at build time via
/// `CHEAPCODE_RUNE_WINDOWS_PUBLISHER`. Empty unless the build pins a publisher.
const BUILD_PUBLISHER: &str = match option_env!("CHEAPCODE_RUNE_WINDOWS_PUBLISHER") {
    Some(p) => p,
    None => "",
};
pub const ACCEPTED_PUBLISHERS: &[&str] = if BUILD_PUBLISHER.is_empty() {
    &[]
} else {
    &[BUILD_PUBLISHER]
};

/// A publisher satisfies a trust rule only when both are non-empty and match exactly.
pub fn publisher_matches(actual: &str, expected: &str) -> bool {
    !expected.is_empty() && actual == expected
}

/// Returns the trusted signer CN of `path` via `WinVerifyTrust`, or why Windows rejected it.
pub fn signer(path: &Path) -> Result<String, String> {
    rune_update::authenticode::signer(path).map_err(|e| e.to_string())
}

/// Returns the subject CN of the embedded PKCS#7 signature in `path` when its certificate chains
/// to a root Windows trusts, without hashing the full file.
pub fn embedded_signer(path: &Path) -> Option<String> {
    rune_update::authenticode::embedded_signer(path)
}
