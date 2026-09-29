# Tracebit — Feature Roadmap

> **A security-first browser that understands how web applications work.**

Tracebit combines browser context, application state, JavaScript execution, network traffic, identities, storage, and security testing into one workspace.

The goal is **not** to recreate Burp Suite feature-for-feature.

Tracebit should take advantage of owning the browser to provide workflows that are difficult or awkward when the browser and security proxy are separate applications.

---

# Product Principles

Tracebit should optimize for:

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

Tracebit should avoid becoming a collection of unrelated security tools.

Whenever adding a feature, ask:

> Can this feature become better because Tracebit owns the browser?

---

# 1. Browser

## Core Browser

- [ ] Chromium-based browsing
- [ ] Address bar
- [ ] Back / Forward
- [ ] Reload / Stop
- [ ] HTTPS/security indicator
- [ ] Page title
- [ ] Favicons
- [ ] Multiple tabs
- [ ] Tab history
- [ ] Downloads
- [ ] Keyboard shortcuts
- [ ] Dark / Light appearance
- [ ] Developer Tools access

## Security-Aware Browser

- [ ] Active testing scope indicator
- [ ] Active identity indicator
- [ ] Traffic capture status
- [ ] Quick security workspace toggle
- [ ] Open current page in isolated session
- [ ] Duplicate tab under another identity
- [ ] Page → network correlation
- [ ] Page → JavaScript correlation
- [ ] Page → storage correlation

---

# 2. Network

## HTTP History

- [ ] Capture browser HTTP/HTTPS traffic
- [ ] Method
- [ ] URL
- [ ] Host
- [ ] Path
- [ ] Query parameters
- [ ] HTTP status
- [ ] MIME type
- [ ] Resource type
- [ ] Response size
- [ ] Duration
- [ ] Timestamp
- [ ] Protocol
- [ ] Request ID
- [ ] Browser tab
- [ ] Browser identity
- [ ] Request initiator

## Network Filters

- [ ] Text search
- [ ] Fetch/XHR
- [ ] Document
- [ ] JavaScript
- [ ] CSS
- [ ] Images
- [ ] Fonts
- [ ] WebSocket
- [ ] Method filtering
- [ ] Status filtering
- [ ] Host filtering
- [ ] MIME filtering
- [ ] In-scope only
- [ ] Identity filtering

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
- [ ] Request headers
- [ ] Response headers
- [ ] Query parameters
- [ ] Request body
- [ ] Response body
- [ ] Cookies
- [ ] Timing
- [ ] Initiator
- [ ] Security observations
- [ ] Replay history
- [ ] Related browser action

Content viewers:

- [ ] Raw
- [ ] Pretty
- [ ] JSON
- [ ] XML
- [ ] HTML
- [ ] JavaScript
- [ ] GraphQL
- [ ] Form data
- [ ] Multipart
- [ ] Images

Convenience:

- [ ] Copy request
- [ ] Copy response
- [ ] Copy URL
- [ ] Copy as cURL
- [ ] Send to Replay
- [ ] Send value to Decoder
- [ ] Add to Finding

---

# 4. Replay

Tracebit's equivalent of a traditional HTTP repeater.

## Request Editing

- [ ] HTTP method
- [ ] URL
- [ ] Query parameters
- [ ] Headers
- [ ] Cookies
- [ ] Body
- [ ] Content type

## Response

Display:

- [ ] Status
- [ ] Headers
- [ ] Body
- [ ] Size
- [ ] Duration
- [ ] Protocol

## Replay History

Store every attempt:

```text
#5    200    342 B    82 ms
#4    403    118 B    61 ms
#3    200    356 B    79 ms
#2    500    891 B    103 ms
#1    200    342 B    84 ms
```

- [ ] Restore previous attempt
- [ ] Duplicate attempt
- [ ] Rename attempt
- [ ] Add notes
- [ ] Compare attempts
- [ ] Pin important attempts

---

# 5. Compare

## HTTP Comparison

Compare:

- [ ] Requests
- [ ] Responses
- [ ] Headers
- [ ] Cookies
- [ ] Bodies
- [ ] Status codes
- [ ] Response sizes
- [ ] Response timing

## Structured Comparison

Support semantic diff for:

- [ ] JSON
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

- [ ] Exact domain
- [ ] Wildcard subdomain
- [ ] URL prefix
- [ ] Port
- [ ] Protocol
- [ ] Exclusion rules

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

- [ ] Show only in-scope traffic
- [ ] Highlight out-of-scope traffic
- [ ] Prevent active tools from operating outside scope
- [ ] Project-specific scope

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

- [ ] Cookies
- [ ] Local Storage
- [ ] Session Storage
- [ ] IndexedDB
- [ ] Cache
- [ ] Authentication state

## Identity Actions

- [ ] Create identity
- [ ] Rename identity
- [ ] Duplicate identity
- [ ] Clear identity
- [ ] Open tab as identity
- [ ] Duplicate current tab as another identity

---

# 8. Replay As

One of Tracebit's core differentiating features.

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

Tracebit automatically uses the selected browser identity's relevant authentication state.

Possible comparison:

```text
Alice        200
Bob          403
Admin        200
Anonymous    401
```

Features:

- [ ] Replay using another identity
- [ ] Compare identity responses
- [ ] Side-by-side identity results
- [ ] Cookie/auth differences
- [ ] Response structure differences
- [ ] Save identity comparison to Finding

---

# 9. Storage Inspector

Inspect:

## Cookies

- [ ] Name
- [ ] Value
- [ ] Domain
- [ ] Path
- [ ] Secure
- [ ] HttpOnly
- [ ] SameSite
- [ ] Expiration

Actions:

- [ ] Copy
- [ ] Edit
- [ ] Delete
- [ ] Send value to Decoder

## Local Storage

- [ ] Browse
- [ ] Search
- [ ] Edit
- [ ] Delete
- [ ] Decode value

## Session Storage

- [ ] Browse
- [ ] Search
- [ ] Edit
- [ ] Delete
- [ ] Decode value

## Future

- [ ] IndexedDB
- [ ] Cache Storage
- [ ] Service Worker storage

---

# 10. Decoder / Transform

Automatically detect common formats.

## Decode

- [ ] JWT
- [ ] Base64
- [ ] Base64URL
- [ ] URL encoding
- [ ] HTML entities
- [ ] Hex
- [ ] Unicode escapes
- [ ] JSON strings

## Encode

- [ ] Base64
- [ ] Base64URL
- [ ] URL
- [ ] HTML
- [ ] Hex

## Formatting

- [ ] Pretty JSON
- [ ] Pretty XML
- [ ] Pretty HTML

## Hashing

- [ ] MD5
- [ ] SHA-1
- [ ] SHA-256
- [ ] SHA-512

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

- [ ] Decode header
- [ ] Decode payload
- [ ] Display signature
- [ ] Human-readable timestamps
- [ ] Expiration indicator
- [ ] Copy claims
- [ ] Search claims
- [ ] Optional signature verification when a verification key is explicitly provided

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

- [ ] Domain hierarchy
- [ ] Path hierarchy
- [ ] HTTP methods
- [ ] Status history
- [ ] Content types
- [ ] First seen
- [ ] Last seen
- [ ] Identity access
- [ ] Related browser pages
- [ ] Related browser actions
- [ ] Send endpoint to Replay

---

# 13. Browser Actions

A Tracebit-specific capability.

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

- [ ] Click
- [ ] Form submission
- [ ] Navigation
- [ ] Page load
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

- [ ] Initiator type
- [ ] Script URL
- [ ] Source line
- [ ] Stack trace

Advanced:

- [ ] DOM element
- [ ] Event
- [ ] JavaScript function
- [ ] Request
- [ ] Response
- [ ] resulting DOM change

---

# 15. WebSocket Inspector

Capture:

- [ ] Connections
- [ ] Sent messages
- [ ] Received messages
- [ ] Timestamp
- [ ] Message size
- [ ] Text/binary type

Display:

```text
wss://example.com/events

← {"type":"connected"}

→ {"type":"subscribe","channel":"orders"}

← {"type":"order.updated","id":123}
```

Actions:

- [ ] Pretty print
- [ ] Search
- [ ] Filter
- [ ] Copy
- [ ] Modify and replay
- [ ] Send value to Decoder

---

# 16. Passive Security Analysis

Analyze traffic without generating additional attack requests.

Possible observations:

## Cookies

- [ ] Missing Secure
- [ ] Missing HttpOnly
- [ ] SameSite observations
- [ ] Broad cookie domain

## Headers

- [ ] CSP observations
- [ ] HSTS observations
- [ ] X-Content-Type-Options
- [ ] Referrer-Policy
- [ ] Permissions-Policy

## CORS

- [ ] Broad origins
- [ ] Credentials configuration
- [ ] Interesting preflight behavior

## Information Disclosure

- [ ] Server headers
- [ ] Framework headers
- [ ] Debug information
- [ ] Stack traces
- [ ] Source maps
- [ ] API documentation exposure

## Authentication

- [ ] JWT detected
- [ ] Session cookie detected
- [ ] OAuth/OIDC flows detected
- [ ] Token expiration information

## APIs

- [ ] GraphQL detected
- [ ] REST endpoints
- [ ] WebSocket endpoints
- [ ] OpenAPI documents
- [ ] Swagger UI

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

- [ ] Title
- [ ] Status
- [ ] Notes
- [ ] Endpoint
- [ ] Related requests
- [ ] Related responses
- [ ] Replay attempts
- [ ] Identity comparisons
- [ ] Screenshots
- [ ] Tags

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

- [ ] Requests
- [ ] Responses
- [ ] Endpoints
- [ ] Replay attempts
- [ ] WebSocket messages
- [ ] DOM observations

Support:

- [ ] Notes
- [ ] Tags
- [ ] Search
- [ ] Favorites
- [ ] Link to Finding

---

# 19. Global Search

Search across:

- [ ] URLs
- [ ] Requests
- [ ] Responses
- [ ] Headers
- [ ] Cookies
- [ ] API endpoints
- [ ] WebSocket messages
- [ ] Replay attempts
- [ ] Findings
- [ ] Notes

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

Longer-term Tracebit differentiator.

Track browser-side data sources such as:

- [ ] location
- [ ] location.search
- [ ] location.hash
- [ ] document.referrer
- [ ] postMessage
- [ ] localStorage
- [ ] sessionStorage

Track interesting sinks such as:

- [ ] innerHTML
- [ ] outerHTML
- [ ] document.write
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

- [ ] Source detection
- [ ] Sink detection
- [ ] JavaScript stack
- [ ] Source location
- [ ] DOM element correlation
- [ ] Network correlation

---

# 21. postMessage Inspector

Capture browser messaging.

Display:

- [ ] Sender
- [ ] Receiver
- [ ] Origin
- [ ] Data
- [ ] Timestamp
- [ ] Stack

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

Combine information Tracebit knows about the current page:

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

- [ ] REST patterns
- [ ] Path parameters
- [ ] Query parameters
- [ ] Common request schemas
- [ ] Common response schemas
- [ ] Authentication requirements
- [ ] GraphQL
- [ ] WebSockets

---

# 24. GraphQL Inspector

When GraphQL is detected:

- [ ] Identify endpoint
- [ ] Parse operations
- [ ] Operation names
- [ ] Variables
- [ ] Pretty print queries
- [ ] Search operations
- [ ] Send operation to Replay
- [ ] Compare GraphQL responses
- [ ] Group requests by operation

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

- [ ] Headers
- [ ] Query parameters
- [ ] Cookies
- [ ] Request bodies
- [ ] Response headers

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

- [ ] Request interception
- [ ] Editing
- [ ] Forward
- [ ] Drop
- [ ] Send to Replay
- [ ] Interception filters

Do not make interception the default workflow.

Tracebit should normally allow browsing without interruption.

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

# 29. Controlled Request Automation

Long-term feature.

Extend Replay with:

```text
Replay
    ↓
Automate
```

Allow explicitly selected request positions to receive user-provided test values.

Features:

- [ ] Parameter selection
- [ ] User-provided value list
- [ ] Sequential requests
- [ ] Rate limit
- [ ] Delay
- [ ] Response comparison
- [ ] Status comparison
- [ ] Length comparison

Automation must respect project scope.

Keep conservative defaults.

---

# 30. OAST / External Interaction Detection

Long-term optional infrastructure.

Example:

```text
Generate Interaction Address

abc123.tracebit.dev
```

Monitor authorized testing interactions such as:

```text
DNS
HTTP
```

Display:

```text
abc123.tracebit.dev

DNS     20:42:31
HTTP    20:42:32
```

Requires external Tracebit infrastructure and therefore should not be part of the early product.

---

# 31. Project System

Projects store:

- [ ] Scope
- [ ] Identities
- [ ] Network history
- [ ] Replay history
- [ ] API map
- [ ] Findings
- [ ] Notes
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

- [ ] HAR import
- [ ] HAR export
- [ ] cURL import
- [ ] cURL export
- [ ] Raw HTTP
- [ ] Findings export
- [ ] Project export
- [ ] Project import

Potential later interoperability:

- [ ] OpenAPI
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
Tracebit Proxy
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

# 35. Active Scanner

Very low priority.

A full vulnerability scanner is effectively another major product.

Tracebit should first become excellent at:

```text
Browser
    ↓
Understand
    ↓
Inspect
    ↓
Replay
    ↓
Compare
    ↓
Investigate
```

Only consider active scanning once the manual workflow is mature.

---

# Release Roadmap

## V0.1 — Validate Tracebit

Goal:

> Determine whether browser + security workflow is better than switching between Chrome and a separate proxy.

Build:

- [ ] Chromium browser
- [ ] Network capture
- [ ] Network filtering
- [ ] Request inspector
- [ ] Response inspector
- [ ] Replay
- [ ] Replay history
- [ ] Compare
- [ ] Scope
- [ ] Cookies
- [ ] Local Storage
- [ ] Session Storage
- [ ] Decoder
- [ ] JWT inspector
- [ ] Project persistence

Do NOT build a custom proxy yet.

---

# V0.2 — Make Tracebit Different

Goal:

> Take advantage of owning the browser.

Build:

- [ ] Multiple identities
- [ ] Replay As
- [ ] Identity comparison
- [ ] Browser Actions
- [ ] Request initiator
- [ ] API Map
- [ ] WebSocket inspector
- [ ] Findings
- [ ] Notes
- [ ] Global search
- [ ] GraphQL inspector

These features should establish Tracebit's identity.

---

# V0.3 — Security-Native Browser

Goal:

> Understand application behavior, not just HTTP traffic.

Build:

- [ ] Passive security analysis
- [ ] DOM security inspector
- [ ] Source/sink tracing
- [ ] postMessage inspector
- [ ] DOM → JavaScript correlation
- [ ] JavaScript → network correlation
- [ ] Network → DOM correlation
- [ ] Security Context view
- [ ] Enhanced browser action tracing

---

# V0.4 — Advanced Traffic Control

Build:

- [ ] Request rules
- [ ] Response rules
- [ ] Request interception
- [ ] Response interception
- [ ] Advanced WebSocket replay
- [ ] Token analysis
- [ ] HAR import/export
- [ ] cURL import/export

Evaluate whether a dedicated local proxy engine is now necessary.

---

# V0.5+ — Extensibility

Potential features:

- [ ] Local proxy engine
- [ ] Plugin API
- [ ] Custom passive checks
- [ ] Custom decoders
- [ ] Controlled request automation
- [ ] OAST
- [ ] Optional scanner components

These should only be built when real users demonstrate a need.

---

# Tracebit's Core Differentiators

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

The ideal Tracebit workflow should eventually be:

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

A security researcher should be able to perform this workflow without leaving Tracebit.

---

# What Tracebit Should NOT Become

Avoid turning Tracebit into:

- A generic Chromium fork
- A generic developer browser
- A collection of unrelated hacking tools
- A terminal wrapped in Chromium
- A direct Burp Suite clone
- A vulnerability scanner with a browser attached
- A cloud platform requiring accounts

The browser itself is the product.

The security capabilities exist because Tracebit understands the relationship between:

**browser state + identity + DOM + JavaScript + storage + network traffic.**

That relationship should remain the foundation of every major Tracebit feature.