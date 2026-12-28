# Contributing to Wirestoat

Thank you for your interest in contributing to Wirestoat!

## Code of Conduct

This project follows the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to uphold a welcoming, respectful environment.

## Prerequisites

* **Node.js 22.13 or newer** (uses the built-in `node:sqlite` module) and npm
* **macOS, Linux, or Windows**
* Optional: **OpenSSL on `PATH`** if you are working on Local Proxy HTTPS MITM

## Local Setup

```bash
git clone https://github.com/rociiu/wirestoat.git
cd wirestoat
npm install
```

Run the local practice target and desktop app side by side:

```bash
npm run demo-target   # terminal 1: local app on http://localhost:4173
npm run dev           # terminal 2: Electron app with hot reload
```

## Architecture & Conventions

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design. Keep these core boundaries in mind:

* **`src/shared/`** — pure TypeScript domain logic (zero Electron or DOM dependencies). Prefer putting parsers, filters, formatters, diffing, scope rules, and sanitization here so they stay fast and easy to unit-test.
* **`src/main/`** — Electron main process: `TabManager`, CDP capture (`TabCapture`, `NetworkRecorder`), `LocalProxyServer`, HTTP/WebSocket replay clients, SQLite repository (`WirestoatDb`), and `Controller`.
* **`src/preload/`** — thin `contextBridge` generated from allow-lists in `src/shared/ipc.ts`. Never expose arbitrary `ipcRenderer` access.
* **`src/renderer/`** — React + Zustand UI. Treat all captured traffic and page content as untrusted data.

### Security Invariants Every PR Must Preserve

1. **Zero preload / Node access in inspected pages** — every tab `WebContentsView` and popup `BrowserWindow` must keep `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, and no preload.
2. **Allow-listed IPC** — all new UI → main methods must be added to `INVOKE_METHODS` or `SEND_METHODS` in `src/shared/ipc.ts` and validate arguments in `src/main/ipc.ts` / `Controller.extraHandlers()`.
3. **Strict escaping & CSP** — never pass untrusted captured text into `dangerouslySetInnerHTML` without escaping, and preserve the production CSP (`connect-src 'none'`) and offline `<iframe sandbox="">` preview isolation.
4. **Sanitize untrusted imports** — any new project export/import fields must sanitize active network, TLS, local file path, and polling settings in `src/shared/transfer.ts`.

## Verification Before Opening a Pull Request

Run all checks locally:

```bash
npm run typecheck
npm test
npm run build
```

For changes affecting Electron windows, CDP capture, or SQLite lifecycle, also run:

```bash
npm run test:integration
npm run test:daily
```

## Pull Request Guidelines

* Keep PRs focused on one clear change or fix.
* Add unit tests under `tests/` for new logic or bug fixes.
* Update relevant docs (`README.md`, `docs/IMPLEMENTED.md`, `docs/ARCHITECTURE.md`) when changing user-facing behavior or architecture.
* For security vulnerabilities, do **not** open a public PR or issue — see [SECURITY.md](SECURITY.md).
