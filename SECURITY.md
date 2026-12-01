# Security Policy

EKO is a local macOS application with no accounts and no telemetry. Your library and
listening stay on your machine. EKO only talks to the servers you configure (Navidrome,
scrobbling) and to GitHub for update checks.

## Reporting a vulnerability
Please **do not open a public issue** for security problems. Use GitHub's
[**private vulnerability reporting**](https://github.com/reactivepixels/eko/security/advisories/new)
(the repo's Security tab → "Report a vulnerability") and include:
- a description of the issue and its impact,
- steps to reproduce (or a proof of concept),
- the EKO version and your macOS version.

You'll get an acknowledgement within a few days. I'll work with you on a fix and credit you
in the release notes unless you'd prefer to stay anonymous.

## Scope (where to look)
The most relevant surfaces are:
- **Local file handling**: metadata/cover parsing of untrusted audio files.
- **Subsonic/Navidrome credentials**: stored locally; how they're persisted and used.
- **The `stream://` proxy** and any network requests to a user-configured server.
- **Offline cache**: plain audio files under the app cache directory (`offline/`), not encrypted.
- **The updater**: update packages are verified against a minisign public key embedded in the app.
- **Tauri capabilities** (`src-tauri/crates/eko-tauri/capabilities/`): the allowlist of what the webview can do.

## Supported versions
Until v1.0, only the latest release is supported. After v1.0 I'll support the current minor
release line.
