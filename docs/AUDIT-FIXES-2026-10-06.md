# Audit remediation — 6 October 2026

All 12 reproduced correctness defects in the original audit are fixed. The regressions now run
with `npm test`; the original audit remains a historical record of revision `942f05d`.

| Phase | Commit | Outcome |
|---|---|---|
| Audit baseline | `fc60f2b` | Preserve findings and reproductions. |
| Credentials | `555ed3f` | Match auth by exact origin; remove URL credentials; keep ephemeral auth out of SQLite; suppress form values in interaction attribution. |
| Request/response fidelity | `fa5c781` | Preserve duplicate headers, raw CRLF bodies and complete available request bodies; mark legacy truncation; bound asynchronous decoding; use complete hashes or inconclusive comparisons. |
| Interception | `f1aadad` | Apply current rules when forwarding; retain failed edits and failed continuations; preserve failed bulk forwards. |
| Project state/cancellation | `69c5a6a` | Bind runs to their original project, abort active sequence requests, cancel replay on switch and clear renderer state with generation guards. |
| Capture | `0f6b015` | Associate redirect ExtraInfo with its hop, suppress cleared requests, cap body caches, clean child targets, expose capture failures and instrument workers before resuming them. |
| Evidence | `a811b6a` | Freeze available source evidence, retain full replay responses separately from previews, preserve evidence across source deletion and project export/import. |
| Integration validation | See repository history | Add native Electron checks, include audit regressions in the default suite, align documentation and share the bounded cache implementation. |

## Validation

- `npm run typecheck`: main, renderer, tests and native integration harness.
- `npm test`: 33 files, 169 passing tests, including all 12 audit regressions.
- `npm run test:integration`: production build plus actual Electron, Chromium, CDP and SQLite,
  using a temporary profile and loopback HTTP server. Covers isolated Alice/Bob cookies, Replay As,
  credential removal, password interaction privacy, native interception with failed edit recovery
  and live rules, first worker capture, redirect hops, sequence cancellation, project switching,
  immutable findings after traffic clear, export/import and database reopening.

The integration runner deletes its temporary profile and database. It does not contact a third-party
target. No packaging, OAuth flows, sustained load, service-worker lifecycle or comprehensive iframe
matrix has been validated. Passing checks cover these scenarios, not every possible application.

## Remaining replacement work

> **Update (subsequent releases):** This section records what remained as of the 6 October 2026 remediation snapshot. Many of the items noted below — including HTTP/2, Raw-wire HTTP/1.1, mTLS client certificates, the optional Local HTTP/HTTPS/WebSocket MITM Proxy with local CA, response interception, standalone WebSocket client/replay, BYO + native Interactsh v2 OAST, and SQLite disk-backed body caching — have since been implemented. See [IMPLEMENTED.md](IMPLEMENTED.md) for current capabilities.

These fixes make the existing workflow more trustworthy; they do not establish full Burp parity.
Capture remains browser/CDP based, replay remains HTTP/1.1, and there is no general interception
proxy/custom CA, raw HTTP/2 testing, scanner/crawler, OAST service, extension compatibility or
WebSocket replay. Those require separate product implementation and validation. Browser response
bodies can still be evicted before saving evidence; saved snapshots explicitly describe unavailable
data. Body limits deliberately produce truncated or inconclusive results instead of false equality.
