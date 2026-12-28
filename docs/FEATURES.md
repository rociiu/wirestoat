# Wirestoat — Feature Roadmap

> **This file is the long-range roadmap and rationale, not the current state.**
> For what the app actually does today (checkable by hand), see **[IMPLEMENTED.md](IMPLEMENTED.md)**;
> for the internals and security model see **[ARCHITECTURE.md](ARCHITECTURE.md)**.

> **A security-first browser that understands how web applications work.**

Wirestoat combines browser context, application state, JavaScript execution, network traffic, identities, storage, and security testing into one workspace.

The goal is **not** to recreate Burp Suite feature-for-feature.

Wirestoat should take advantage of owning the browser to provide workflows that are difficult or awkward when the browser and security proxy are separate applications.

---

# Product Principles

Wirestoat should optimize for:

- Browse → Inspect → Replay → Compare
- Browser context + network context
- Manual security testing first
- Excellent API testing
- Fast investigation
- Minimal context switching
- Local-first projects
- Explicit target scope
- Isolated testing identities
- Passive analysis before active scanning
- Powerful features without overwhelming UI

Wirestoat should avoid becoming a collection of unrelated security tools.

Whenever adding a feature, ask:

> Can this feature become better because Wirestoat owns the browser?

Where each feature lives in the UI is described in [UI-PLAN.md](UI-PLAN.md).

## Review notes

Checked items (`[x]`) exist today. The list was reviewed for overlap; merged areas share one UI:

| Merged | Becomes |
|---|---|
| 12 Target / API Map + 23 Automatic API Understanding + 24 GraphQL | **Traffic → Endpoints** (GraphQL groups by operation name) |
| 10 Decoder + 11 JWT Inspector + 28 Token analysis | **Decoder** — JWT and token checks are detectors inside it |
| 17 Findings + 18 Notes / Organizer | **Notebook** — a bookmark is a finding without a title |
| 22 Security Context View | **Page → Overview** |
| 25 Rules + 26 Request interception + 27 Response interception | **Traffic control**, one opt-in area in Settings |
| 7 Sessions / Identities | "Identity" is the only user-facing word (storage still calls it a session) |

Technical notes:

* **Replay As (8)** cannot rely on the cookie jar alone: tokens in `localStorage` or `Authorization`
  headers are not cookies. Each identity needs a "last seen auth headers" record captured from its own
  traffic, combined with its cookie jar.
* **DOM Security Inspector (20)** and **postMessage (21)** need hooks in the page's main world, where
  the page can see and tamper with them (the click tracker deliberately runs in an isolated world).
  They ship as an explicit opt-in "deep instrumentation" mode per tab.
* **Global Search (19)** searches request bodies, headers, in-memory response cache, AND the
  SQLite disk-backed `response_bodies` cache (default 50 MB per project, configurable in Settings → Network).

29 Controlled Request Automation (Intruder), 30 BYO / native Interactsh v2 OAST (local-first, no
Wirestoat cloud account), and 34 Local HTTP/HTTPS/WebSocket Proxy are now built — see
[IMPLEMENTED.md](IMPLEMENTED.md). Removed from the roadmap (see [Not planned](#not-planned)):
35 Active Scanner and hosted Wirestoat cloud OAST. 33 Plugins remains an architectural note for future
evaluation.

---

# 1. Browser

## Core Browser

- [x] Chromium-based browsing
- [x] Address bar
- [x] Back / Forward
- [x] Reload / Stop
- [x] HTTPS/security indicator
- [x] Page title
- [x] Favicons
- [x] Multiple tabs
- [ ] Tab history
- [x] Downloads
- [x] Keyboard shortcuts
- [x] Dark / Light appearance
- [x] Developer Tools access

## Security-Aware Browser

- [x] Active testing scope indicator
- [x] Active identity indicator
- [x] Traffic capture status
- [x] Quick security workspace toggle
- [x] Open current page in isolated session
- [x] Duplicate tab under another identity
- [x] Page → network correlation
- [ ] Page → JavaScript correlation
- [x] Page → storage correlation

---

# 2. Network

## HTTP History

- [x] Capture browser HTTP/HTTPS traffic
- [x] Method
- [x] URL
- [x] Host
- [x] Path
- [x] Query parameters
- [x] HTTP status
- [x] MIME type
- [x] Resource type
- [x] Response size
- [x] Duration
- [x] Timestamp
- [x] Protocol
- [x] Request ID
- [x] Browser tab
- [x] Browser identity
- [x] Request initiator

## Network Filters

- [x] Text search
- [x] Fetch/XHR
- [x] Document
- [x] JavaScript
- [x] CSS
- [x] Images
- [x] Fonts
- [x] WebSocket
- [x] Method filtering
- [x] Status filtering
- [x] Host filtering
- [x] MIME filtering
- [x] In-scope only
- [x] Identity filtering

Advanced query syntax:

```text
method:POST
status:403
host:api.example.com
type:xhr
scope:true
identity:alice
```

Support combining filters:

```text
method:POST status:200 host:api.example.com
```

---

# 3. Request Inspector

Each captured request should expose:

- [ ] Overview
- [x] Request headers
- [x] Response headers
- [x] Query parameters
- [x] Request body
- [x] Response body
- [x] Cookies
- [x] Timing
- [x] Initiator
- [ ] Security observations
- [ ] Replay history
- [ ] Related browser action

Content viewers:

- [x] Raw
- [x] Pretty
- [x] JSON
- [x] XML
- [x] HTML
- [x] JavaScript
- [x] GraphQL
- [x] Form data
- [x] Multipart
- [x] Images

Convenience:

- [x] Copy request
- [x] Copy response
- [x] Copy URL
- [x] Copy as cURL
- [x] Send to Replay
- [x] Send value to Decoder
- [x] Add to Finding

---

# 4. Replay

Wirestoat's equivalent of a traditional HTTP repeater.

## Request Editing

- [x] HTTP method
- [x] URL
- [x] Query parameters
- [x] Headers
- [x] Cookies
- [x] Body
- [x] Content type

## Response

Display:

- [x] Status
- [x] Headers
- [x] Body
- [x] Size
- [x] Duration
- [x] Protocol

## Replay History

Store every attempt:

```text
#5    200    342 B    82 ms
#4    403    118 B    61 ms
#3    200    356 B    79 ms
#2    500    891 B    103 ms
#1    200    342 B    84 ms
```

- [x] Restore previous attempt
- [ ] Duplicate attempt
- [ ] Rename attempt
- [ ] Add notes
- [x] Compare attempts
- [ ] Pin important attempts

---

# 5. Compare

## HTTP Comparison

Compare:

- [x] Requests
- [x] Responses
- [x] Headers
- [ ] Cookies
- [x] Bodies
- [x] Status codes
- [x] Response sizes
- [x] Response timing

## Structured Comparison

Support semantic diff for:

- [x] JSON
- [ ] XML
- [ ] HTML

Highlight:

- Added
- Removed
- Changed

Example:

```text
               Request A        Request B

status             403              200
role              user            admin
accountId          123              123
size              118 B            392 B
```

---

# 6. Scope

Projects should explicitly define authorized testing targets.

## Scope Rules

- [x] Exact domain
- [x] Wildcard subdomain
- [x] URL prefix
- [x] Port
- [x] Protocol
- [x] Exclusion rules

Example:

```text
*.example.com
api.example.com
https://example.com/api/*
```

Browser should clearly display:

```text
IN SCOPE
```

or:

```text
OUT OF SCOPE
```

Features:

- [x] Show only in-scope traffic
- [x] Highlight out-of-scope traffic
- [x] Prevent active tools from operating outside scope
- [x] Project-specific scope

---

# 7. Sessions / Identities

Create isolated browser identities.

Example:

```text
🔵 Alice
🟠 Bob
🟣 Admin
⚪ Anonymous
```

Each identity should isolate:

- [x] Cookies
- [x] Local Storage
- [x] Session Storage
- [x] IndexedDB
- [x] Cache
- [x] Authentication state

## Identity Actions

- [x] Create identity
- [x] Rename identity
- [ ] Duplicate identity
- [x] Clear identity
- [x] Open tab as identity
- [x] Duplicate current tab as another identity

---

# 8. Replay As

One of Wirestoat's core differentiating features.

Take:

```text
GET /api/accounts/123
```

and choose:

```text
Replay As

✓ Alice
  Bob
  Admin
  Anonymous
```

Wirestoat automatically uses the selected browser identity's relevant authentication state.

Possible comparison:

```text
Alice        200
Bob          403
Admin        200
Anonymous    401
```

Features:

- [x] Replay using another identity
- [x] Compare identity responses
- [x] Side-by-side identity results
- [x] Cookie/auth differences
- [x] Response structure differences
- [x] Save identity comparison to Finding

---

# 9. Storage Inspector

Inspect:

## Cookies

- [x] Name
- [x] Value
- [x] Domain
- [x] Path
- [x] Secure
- [x] HttpOnly
- [x] SameSite
- [x] Expiration

Actions:

- [x] Copy
- [x] Edit
- [x] Delete
- [x] Send value to Decoder

## Local Storage

- [x] Browse
- [x] Search
- [x] Edit
- [x] Delete
- [x] Decode value

## Session Storage

- [x] Browse
- [x] Search
- [x] Edit
- [x] Delete
- [x] Decode value

## Extended Storage

- [x] IndexedDB
- [x] Cache Storage
- [x] Service Worker storage

---

# 10. Decoder / Transform

Automatically detect common formats.

## Decode

- [x] JWT
- [x] Base64
- [x] Base64URL
- [x] URL encoding
- [x] HTML entities
- [x] Hex
- [x] Unicode escapes
- [x] JSON strings

## Encode

- [x] Base64
- [x] Base64URL
- [x] URL
- [x] HTML
- [x] Hex

## Formatting

- [ ] Pretty JSON
- [ ] Pretty XML
- [ ] Pretty HTML

## Hashing

- [x] MD5
- [x] SHA-1
- [x] SHA-256
- [x] SHA-512

---

# 11. JWT Inspector

Automatically recognize JWT-like values.

Display:

```text
HEADER

{
  "alg": "RS256",
  "typ": "JWT"
}

PAYLOAD

{
  "sub": "123",
  "role": "user",
  "iat": 1790000000,
  "exp": 1790003600
}

SIGNATURE

...
```

Features:

- [x] Decode header
- [x] Decode payload
- [x] Display signature
- [x] Human-readable timestamps
- [x] Expiration indicator
- [x] Copy claims
- [ ] Search claims
- [x] Optional signature verification when a verification key is explicitly provided

Always distinguish decoding from cryptographic verification.

---

# 12. Target / API Map

Automatically build an application map from observed traffic.

Example:

```text
example.com

├── /
├── login
├── account
│
├── api
│   ├── auth
│   │   ├── POST /login
│   │   └── POST /logout
│   │
│   ├── users
│   │   ├── GET /users
│   │   └── GET /users/:id
│   │
│   └── orders
│       ├── GET /orders
│       ├── GET /orders/:id
│       └── POST /orders
│
├── graphql
│   └── POST /graphql
│
└── websocket
    └── /events
```

Features:

- [x] Domain hierarchy
- [x] Path hierarchy
- [x] HTTP methods
- [x] Status history
- [x] Content types
- [x] First seen
- [x] Last seen
- [x] Identity access
- [ ] Related browser pages
- [ ] Related browser actions
- [x] Send endpoint to Replay

---

# 13. Browser Actions

A Wirestoat-specific capability.

Group network traffic by user interaction.

Example:

```text
ACTION

Clicked "Update Profile"

        │
        ├── PATCH /api/profile
        ├── GET /api/profile
        └── POST /analytics
```

Actions might include:

- [x] Click
- [x] Form submission
- [x] Navigation
- [x] Page load
- [ ] Search
- [ ] File upload
- [ ] SPA route change

Actions view:

```text
Login
Open Dashboard
Open Profile
Update Profile
Upload Avatar
Open Billing
Logout
```

Selecting an action filters network traffic to requests associated with it.

---

# 14. Request Initiator

Trace how a request originated.

Example:

```text
<button id="save">

        ↓

click

        ↓

profile.ts:183

        ↓

saveProfile()

        ↓

fetch("/api/profile")

        ↓

PATCH /api/profile
```

Initial implementation:

- [x] Initiator type
- [x] Script URL
- [x] Source line
- [x] Stack trace

Advanced:

- [x] DOM element
- [x] Event
- [ ] JavaScript function
- [ ] Request
- [ ] Response
- [ ] resulting DOM change

---

# 15. WebSocket Inspector

Capture:

- [x] Connections
- [x] Sent messages
- [x] Received messages
- [x] Timestamp
- [x] Message size
- [x] Text/binary type

Display:

```text
wss://example.com/events

← {"type":"connected"}

→ {"type":"subscribe","channel":"orders"}

← {"type":"order.updated","id":123}
```

Actions:

- [x] Pretty print
- [x] Search
- [x] Filter
- [x] Copy
- [x] Modify and replay
- [x] Send value to Decoder

---

# 16. Passive Security Analysis

Analyze traffic without generating additional attack requests.

Possible observations:

## Cookies

- [x] Missing Secure
- [x] Missing HttpOnly
- [x] SameSite observations
- [x] Broad cookie domain

## Headers

- [x] CSP observations
- [x] HSTS observations
- [x] X-Content-Type-Options
- [x] Referrer-Policy
- [ ] Permissions-Policy

## CORS

- [x] Broad origins
- [x] Credentials configuration
- [ ] Interesting preflight behavior

## Information Disclosure

- [x] Server headers
- [x] Framework headers
- [x] Debug information
- [x] Stack traces
- [x] Source maps
- [x] API documentation exposure

## Authentication

- [x] JWT detected
- [x] Session cookie detected
- [x] OAuth/OIDC flows detected
- [x] Token expiration information

## APIs

- [x] GraphQL detected
- [ ] REST endpoints
- [x] WebSocket endpoints
- [x] OpenAPI documents
- [x] Swagger UI

Present these as **observations**, not automatically as confirmed vulnerabilities.

---

# 17. Findings

Allow interesting evidence to become structured findings.

Example:

```text
Possible authorization issue

Status
Investigating

Endpoint
GET /api/accounts/382

Identities

Alice → 200
Bob   → 200

Evidence

Request #1832
Request #1841
Replay #12

Notes

...
```

Features:

- [x] Title
- [x] Status
- [x] Notes
- [x] Endpoint
- [x] Related requests
- [x] Related responses
- [x] Replay attempts
- [x] Identity comparisons
- [x] Screenshots
- [x] Tags

Statuses:

```text
Investigating
Confirmed
False Positive
Informational
Resolved
```

---

# 18. Notes / Organizer

Quickly save interesting objects.

Allow bookmarking:

- [x] Requests
- [x] Responses
- [x] Endpoints
- [x] Replay attempts
- [x] WebSocket messages
- [x] DOM observations

Support:

- [x] Notes
- [x] Tags
- [x] Search
- [ ] Favorites
- [x] Link to Finding

---

# 19. Global Search

Search across:

- [x] URLs
- [x] Requests
- [x] Responses
- [x] Headers
- [ ] Cookies
- [x] API endpoints
- [ ] WebSocket messages
- [x] Replay attempts
- [x] Findings
- [x] Notes

Example:

```text
"admin"
```

could return:

```text
12 requests
3 responses
2 JWT claims
4 API endpoints
1 WebSocket message
2 findings
```

---

# 20. DOM Security Inspector

Longer-term Wirestoat differentiator.

Track browser-side data sources such as:

- [ ] location
- [x] location.search
- [x] location.hash
- [x] document.referrer
- [x] postMessage
- [ ] localStorage
- [ ] sessionStorage

Track interesting sinks such as:

- [x] innerHTML
- [x] outerHTML
- [x] document.write
- [ ] eval
- [ ] Function
- [ ] script creation
- [ ] navigation-related sinks

Visualize data flow:

```text
location.search

      ↓

search.js:42

      ↓

renderResults()

      ↓

innerHTML
```

Features:

- [x] Source detection
- [x] Sink detection
- [x] JavaScript stack
- [ ] Source location
- [ ] DOM element correlation
- [ ] Network correlation

---

# 21. postMessage Inspector

Capture browser messaging.

Display:

- [ ] Sender
- [ ] Receiver
- [x] Origin
- [x] Data
- [x] Timestamp
- [x] Stack

Example:

```text
iframe → parent

Origin
https://payments.example.com

Data

{
  "type": "paymentComplete",
  "id": 38291
}
```

Actions:

- [ ] Replay
- [ ] Modify
- [ ] Pretty print
- [ ] Search
- [ ] Send value to Decoder

---

# 22. Security Context View

Combine information Wirestoat knows about the current page:

```text
CURRENT PAGE

https://example.com/account

Identity
Alice

Authentication
JWT + session cookie

API Calls
18

GraphQL
Yes

WebSockets
1

Storage
12 entries

Scripts
43

Security Observations
4

Related Actions
7
```

This should become a quick application-understanding dashboard.

---

# 23. Automatic API Understanding

Infer API structure from observed browser traffic.

Group endpoints by resource:

```text
Authentication

POST /api/login
POST /api/logout
POST /api/token/refresh


Users

GET   /api/users/:id
PATCH /api/users/:id


Orders

GET  /api/orders
GET  /api/orders/:id
POST /api/orders
```

Detect:

- [x] REST patterns
- [x] Path parameters
- [x] Query parameters
- [ ] Common request schemas
- [ ] Common response schemas
- [ ] Authentication requirements
- [x] GraphQL
- [x] WebSockets

---

# 24. GraphQL Inspector

When GraphQL is detected:

- [x] Identify endpoint
- [x] Parse operations
- [x] Operation names
- [x] Variables
- [x] Pretty print queries
- [ ] Search operations
- [x] Send operation to Replay
- [ ] Compare GraphQL responses
- [x] Group requests by operation

Example:

```text
GraphQL

GetCurrentUser
GetOrders
UpdateProfile
SearchProducts
```

---

# 25. Request / Response Rules

Later introduce controlled traffic modification.

Rules might modify:

- [x] Headers
- [x] Query parameters
- [ ] Cookies
- [x] Request bodies
- [x] Response headers

Example:

```text
Rule

Host:
api.example.com

Remove request header:
X-Client-Version

Add request header:
X-Debug: true
```

Rules should always clearly indicate when they are active.

---

# 26. Request Interception

Optional advanced mode.

Allow requests to pause before being sent.

```text
INTERCEPTED

POST /api/profile

[ Forward ]
[ Modify ]
[ Drop ]
[ Replay ]
```

Support:

- [x] Request interception
- [x] Editing
- [x] Forward
- [x] Drop
- [x] Send to Replay
- [x] Interception filters

Do not make interception the default workflow.

Wirestoat should normally allow browsing without interruption.

---

# 27. Response Interception

Later support:

```text
GET /api/config

Server response

{
  "featureEnabled": false
}
```

Modify locally:

```text
{
  "featureEnabled": true
}
```

then allow the modified response to continue to the browser.

Useful for understanding client behavior.

---

# 28. Sequencer / Token Analysis

Analyze collected values for randomness and structure.

Possible targets:

- [ ] Session IDs
- [ ] CSRF tokens
- [ ] Random identifiers
- [ ] Application-generated tokens

Features:

- [ ] Sample collection
- [ ] Character distribution
- [ ] Entropy estimates
- [ ] Pattern detection
- [ ] Duplicate detection

Low priority.

---

# 31. Project System

Projects store:

- [x] Scope
- [x] Identities
- [x] Network history
- [x] Replay history
- [ ] API map
- [x] Findings
- [x] Notes
- [ ] Security observations
- [ ] Browser actions

Example:

```text
Projects

HackerOne — Example
Bugcrowd — Example
Local Lab
API Research
```

All data should remain local by default.

---

# 32. Import / Export

Eventually support:

- [x] HAR import
- [x] HAR export
- [x] cURL import
- [x] cURL export
- [x] Raw HTTP
- [x] Findings export
- [x] Project export
- [x] Project import

Potential later interoperability:

- [x] OpenAPI
- [ ] Postman collections

---

# 33. Plugin System

Do not implement early.

Eventually expose APIs for:

```text
network.onRequest
network.onResponse

browser.currentPage

storage.cookies
storage.localStorage

replay.send()

findings.create()

decoder.register()

passive.registerCheck()
```

Plugins should run with explicitly defined permissions.

Example future extensions:

```text
GraphQL Inspector
OAuth Inspector
API Schema Detector
Custom Passive Checks
Custom Decoder
```

---

# 34. Local Proxy Engine

Do not require this for the initial product.

Eventually introduce a dedicated networking engine when browser APIs/CDP become insufficient.

Potential architecture:

```text
Chromium
    │
    ▼
Wirestoat Proxy
    │
    ├── HTTP/1.1
    ├── HTTP/2
    ├── WebSocket
    ├── TLS
    ├── Interception
    ├── Modification
    └── Logging
    │
    ▼
Internet
```

A Go implementation is a possible future direction.

This should be driven by actual limitations discovered in the browser-native implementation.

---


# Release Roadmap

## V0.1 — Validate Wirestoat

Goal:

> Determine whether browser + security workflow is better than switching between Chrome and a separate proxy.

Build:

- [x] Chromium browser
- [x] Network capture
- [x] Network filtering
- [x] Request inspector
- [x] Response inspector
- [x] Replay
- [x] Replay history
- [x] Compare
- [x] Scope
- [x] Cookies
- [x] Local Storage
- [x] Session Storage
- [x] Decoder
- [x] JWT inspector
- [x] Project persistence

Do NOT build a custom proxy yet.

---

# V0.2 — Make Wirestoat Different

Goal:

> Take advantage of owning the browser.

Build:

- [x] Multiple identities
- [x] Replay As
- [x] Identity comparison
- [x] Browser Actions
- [x] Request initiator
- [x] API Map
- [x] WebSocket inspector
- [x] Findings
- [x] Notes
- [x] Global search
- [x] GraphQL inspector

These features should establish Wirestoat's identity.

---

# V0.3 — Security-Native Browser

Goal:

> Understand application behavior, not just HTTP traffic.

Build:

- [x] Passive security analysis
- [x] DOM security inspector
- [x] Source/sink tracing
- [x] postMessage inspector
- [ ] DOM → JavaScript correlation
- [ ] JavaScript → network correlation
- [ ] Network → DOM correlation
- [x] Security Context view
- [ ] Enhanced browser action tracing

---

# V0.4 — Advanced Traffic Control

Build:

- [x] Request rules
- [x] Response rules
- [x] Request interception
- [x] Response interception
- [x] Advanced WebSocket replay
- [ ] Token analysis
- [x] HAR import/export
- [x] cURL import/export

Evaluate whether a dedicated local proxy engine is now necessary.

---

# V0.5+ — Extensibility

Potential features:

- [x] Local proxy engine
- [ ] Plugin API
- [ ] Custom passive checks
- [ ] Custom decoders

These should only be built when real users demonstrate a need.

---

# Wirestoat's Core Differentiators

These should receive higher priority than cloning more Burp features.

## 1. Browser Actions

Understand:

```text
User action
    ↓
DOM event
    ↓
JavaScript
    ↓
HTTP requests
    ↓
Responses
    ↓
UI changes
```

---

## 2. Multiple Identities

Run multiple isolated authenticated sessions simultaneously.

```text
Alice
Bob
Admin
Anonymous
```

---

## 3. Replay As

Replay captured traffic using another browser identity:

```text
GET /api/account/123

Alice       → 200
Bob         → 403
Anonymous   → 401
```

---

## 4. Application Map

Understand the application as:

```text
Pages
   ↓
Actions
   ↓
JavaScript
   ↓
API endpoints
   ↓
Authentication
   ↓
Responses
```

rather than merely as a list of HTTP requests.

---

## 5. DOM + Network Correlation

Connect:

```text
<button>

    ↓

click handler

    ↓

JavaScript

    ↓

fetch()

    ↓

POST /api/action

    ↓

response

    ↓

DOM update
```

---

# North-Star Workflow

The ideal Wirestoat workflow should eventually be:

```text
BROWSE
   ↓
UNDERSTAND
   ↓
INSPECT
   ↓
REPLAY
   ↓
COMPARE
   ↓
INVESTIGATE
   ↓
SAVE FINDING
```

A security researcher should be able to perform this workflow without leaving Wirestoat.

---

# What Wirestoat Should NOT Become

Avoid turning Wirestoat into:

- A generic Chromium fork
- A generic developer browser
- A collection of unrelated hacking tools
- A terminal wrapped in Chromium
- A direct Burp Suite clone
- A vulnerability scanner with a browser attached
- A cloud platform requiring accounts

The browser itself is the product.

The security capabilities exist because Wirestoat understands the relationship between:

**browser state + identity + DOM + JavaScript + storage + network traffic.**

That relationship should remain the foundation of every major Wirestoat feature.
---

# Not planned

Excluded because they conflict with Wirestoat's local-first, manual-testing boundaries:

* **Hosted Wirestoat Cloud OAST** — requires cloud accounts and Wirestoat-operated infrastructure,
  which breaks "local-first, no accounts". (User-controlled **BYO / native Interactsh v2 OAST** IS
  implemented locally with zero Wirestoat cloud dependency.)
* **Active Scanner** (was 35) — effectively a separate product. Passive Observations and JS Recon are
  the ceiling.

Revisit only if real users demonstrate a need.
