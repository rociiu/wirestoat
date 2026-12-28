# Security Policy

## Supported Versions

Security fixes are applied to the latest release on the `main` branch.

| Version | Supported |
| --- | --- |
| `0.1.x` (`main`) | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

Instead, report vulnerabilities privately via [GitHub Security Advisories](https://github.com/rociiu/wirestoat/security/advisories/new).

Please include:

* A clear description of the vulnerability and its impact
* Minimal steps to reproduce (or a proof-of-concept payload / `.wirestoat.json` / HAR file)
* The affected Wirestoat version, OS, and Node/Electron version
* Any suggested mitigation or patch, if known

We aim to acknowledge reports within **5 business days** and coordinate disclosure once a fix is verified.

## Security Model & Scope

Wirestoat treats **all inspected web pages, captured HTTP/WebSocket traffic, and imported files** (`.wirestoat.json`, HAR 1.2, OpenAPI specs) as **hostile input**.

Issues in scope include:

* **Electron sandbox / IPC boundary bypasses**: inspected pages or popup windows reaching `window.wirestoat`, Node APIs, or privileged IPC handlers
* **UI XSS / CSP bypasses**: captured headers, bodies, URLs, favicons, HTML response previews, or exported HTML engagement reports executing scripts or making unintended network requests
* **Untrusted import abuse**: `.wirestoat.json`, HAR, or OpenAPI imports silently modifying proxy/TLS/mTLS/OAST settings, reading local files, or causing unbounded resource exhaustion
* **Credential / secret leakage**: unintended cross-origin credential reuse, ephemeral session credentials persisting to disk, or local CA key exposure
* **Transport / proxy bugs**: header injection, certificate handling bypasses, or unexpected exposure of the optional local developer proxy

Out of scope:

* Intentional security-testing capabilities invoked explicitly by the analyst on authorized targets (e.g., disabling TLS verification for a staging target, sending raw HTTP/1.1 frames, or binding the local proxy to a LAN interface)
* Vulnerabilities in upstream Chromium/Electron versions not yet patched upstream (though dependency-bump notices are appreciated)

## Authorized Use

Wirestoat is intended strictly for authorized web and API security testing, debugging, and research. Users are responsible for complying with applicable laws and obtaining explicit authorization before testing any target system.
