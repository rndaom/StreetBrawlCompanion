# Security Policy

## Supported Versions

Only the latest release on the `0.9.x` line (currently `v0.9.1`) is supported. The retired standalone desktop application (`v0.8.0` and earlier) is unmaintained.

## Reporting a Vulnerability

Please report security issues privately using [GitHub Security Advisories](https://github.com/rndaom/deadlock-street-brawl-companion/security/advisories/new) instead of opening a public issue.

Include:
- A clear description of the issue and affected files or script (`scripts/sbc-launch.sh`, `scripts/sbc-launch.ps1`, `docs/store.html`, or mod VPK scripts)
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation if known

## Security Model

- **In-game mod (`mod/src/`):** Runs inside Deadlock's Panorama UI with read-only panel inspection and local-only rendering. No match data is sent externally.
- **Settings & update bridge (`docs/store.html`):** Reads and writes mod preferences only to local browser storage (`localStorage`) inside Deadlock's embedded Chromium and performs read-only same-origin fetches of `docs/version.json`.
- **Steam launch auto-updaters (`scripts/sbc-launch.sh`, `scripts/sbc-launch.ps1`):** Restrict downloads to `https://github.com/rndaom/deadlock-street-brawl-companion/`, enforce timeouts, verify VPK v2 header magic and the `street-brawl-companion-mod` marker, require a valid 64-hex SHA-256 checksum (fail-closed if missing, invalid, or mismatched), and swap the VPK atomically.
