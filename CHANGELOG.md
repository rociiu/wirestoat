# Changelog

All notable changes to Wirestoat will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

* Initial open-source release preparation under the **Wirestoat** name.
* Native Electron desktop lifecycle: single-instance lock per default profile, display-clamped persisted window bounds (`window-state.json`), flash-free `ready-to-show` startup, OS-synced Dark/Light/System theme (`nativeTheme.themeSource`), Windows `AppUserModelId`, macOS About panel, Help/About menus, and `CmdOrCtrl+,` Settings shortcut.
* Dedicated `electron-builder.yml` configuration for macOS (`.dmg` + `.zip`, arm64/x64), Windows (NSIS Setup `.exe` + portable `.exe`), and Linux (`.AppImage` + `.deb`), plus automated GitHub Release installer workflow (`.github/workflows/release.yml`) and CI packaging verification.
* Cross-platform window chrome and application menus for macOS, Windows, and Linux.
* Open-source community and governance documentation (`LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`), GitHub issue/PR templates, and cross-platform CI workflow.

### Security

* Sanitized portable `.wirestoat.json` project exports and imports to clear local mTLS paths/passphrases, upstream proxy settings, TLS error bypasses, active OAST polling, and unvalidated screenshot data URLs, with a 100 MiB import file size guard.
* Restricted local MITM CA directory (`0700`) and private key (`0600`) file permissions on POSIX systems, bounded the in-memory host-certificate cache, and added a UI warning when binding the unauthenticated local proxy to non-loopback interfaces.
* Hardened `sandboxHtmlPreview()` by prepending the offline CSP `<meta>` ahead of all untrusted bytes so HTML comments cannot suppress it.
* Applied recursive popup window sandboxing and `will-navigate` scheme restrictions to nested OAuth/SSO popups, and added payload caps and IPC throttling to the opt-in DOM monitor.

## [0.1.0] - 2026-12-28

### Added

* Workbench-first desktop security testing suite with on-demand dockable/detachable Chromium browser and isolated identity partitions.
* Unified CDP capture and optional local HTTP/HTTPS/WebSocket MITM proxy with Intercept (request/response/both + granular breakpoint filters) and Live Match & Replace rules.
* Repeater (HTTP/1.1, HTTP/2, Raw wire HTTP/1.1, decoupled `Host`/target, Multipart Builder, upstream HTTP/HTTPS/SOCKS5 proxies, mTLS client certificates, pre-request & On-401 macros, parallel bursts), Intruder (concurrent & burst modes, wordlists, generators, transforms, grep match/extract, body-hash anomalies), Auto-Authz, Replay As, and Automate request sequences.
* Traffic analysis views (Requests, Actions, Endpoints, GraphQL introspection & editor, WebSockets + standalone RFC 6455 client, JS Recon, Page Overview/Observations/Storage/opt-in DOM Monitor), Comparer, Decoder + multi-algorithm JWT workbench, native Interactsh v2 + BYO webhook OAST, and structured Findings/Notes with redacted Markdown & standalone HTML engagement reports.
* Local SQLite storage (`node:sqlite`) with configurable disk response body caching, HAR 1.2 import/export, OpenAPI 3.x / Swagger 2.0 import, and portable `.wirestoat.json` project export/import.
