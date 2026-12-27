# Tracebit desktop QA

The macOS run used the local Electron build, an isolated temporary profile and offline pages. The desktop checks drive renderer controls and native windows programmatically. They do not verify every control visually or exercise a packaged installer.

| Area | Verified | Coverage limits |
| --- | --- | --- |
| Browser | Blank tab, address entry, back, forward, reload, 20 tabs at 960 × 600, keyboard selection and closing | External sites, downloads, certificate UI and stop during a slow load untested |
| Windows | Top, left and right docking, hide and show, detach, interface reload, re-dock with live page state, closing while detached | Multiple displays and OS scaling untested |
| Preferences | Command palette search, light theme and comfortable density after reload | Other preferences untested |
| Projects | Creation, rename, switching, last-project protection, export and import, SQLite integrity | File pickers stubbed with temporary paths |
| Notes | Search, creation, editing, ordering, cancel and confirm deletion, immediate switch and quit | Save failure and retry covered by unit tests |
| Recovery | Workspace exception, interface exception and renderer crash | Simulated recovery action, no recovery guarantee for unsaved edits |
| Text utilities | Base64 round trip in the UI, formatting and comparison logic in unit tests | Other pipelines and full comparison UI untested |
| Reports | Local bundle collision and failed write cleanup in unit tests | Full editor and export UI untested |
| Other features | No end-to-end sign-off | Traffic, inspector, site and page tools, proxy, interception, identity workflows, replay, testing, automation, callbacks and security-specific utilities |

## Regression checks

Run `npm run test:daily` for ordinary quit. Run `TRACEBIT_SOAK_SECONDS=16 npm run test:daily` on macOS for repeated edits and tab changes followed by closing the main window with a live detached page. Both runs check the final edit independently in SQLite after Electron exits. The short run cannot establish long-term stability.

The expanded checks reproduced three defects before the fixes. A focused address field retained the old tab's draft, interface reload lost the detached state, and closing the main window could attempt to reattach a page to a destroyed window. The harness now treats uncaught main-process exceptions as failures even when the final database contents are correct.

## Packaged macOS verification

Tested on Apple Silicon with macOS 27.2.1 and Electron 44.4.5. The original build skipped macOS signing and failed strict resource verification. The local build now uses an ad hoc signature. The rebuilt app passed `codesign --verify --deep --strict dist/mac-arm64/Tracebit.app`. Developer ID distribution, notarization, and opening a quarantined download remain untested.

Run `npm run package`, then `npm run test:packaged:mac`. The second command uses the existing architecture-specific bundle and exits if its signature fails verification. It launches the packaged executable from a temporary directory, checks that the renderer loaded from the bundle's app.asar, and drives the interface over a private pipe. It uses a disposable profile and offline text pages. Set `TRACEBIT_SOAK_SECONDS` to override the five-minute default.

The separate desktop harness ran for five minutes with 100 editing cycles, 40 project switches and 80 tab closures. All 40 tabs closed during navigation were destroyed before their initial load finished. The process count stayed at four and the native view count at two across samples. The longest measured work cycle was 437 ms. Project export, import, shutdown and the independent SQLite check passed.

A separate 30-second packaged run tested closing the main window with a detached page. The final pending edit survived shutdown, SQLite integrity verification and a cold relaunch. The packaged harness now includes this shutdown case.

The [macOS helper warning](audit/macos-metal.md) also appeared during packaged startup. No associated functional failure was observed. Memory samples sum resident sizes across the app process tree, which may count shared pages more than once. Short runs do not rule out slow leaks.

The five-minute packaged run completed 201 editing cycles, 80 project switches and 161 tab closures. Each cycle checked the note in the editor and via the database-backed notes API. The longest cycle took 443 ms. Four processes were present at each sample. Summed resident memory measured 445, 472, 475, 479, 481 and 482 MiB. The ordinary close, SQLite verification and cold relaunch all passed.

[Packaged and desktop test output](audit/mac-packaged-stability.txt)
