# Tracebit daily-use review

Original review at `c3d3f01` · Desktop usability, local editing, recovery and export integrity

**Recommendation at the time of review** — Resolve the two high-priority issues before relying on Tracebit as the only copy of a day's work. Until then, allow autosave time before switching projects, verify critical edits after reopening, and export each report into a new empty folder.

## 1. High — Recent edits can disappear

[Notes](../src/renderer/src/notesStore.ts#L24) and [Notebook](../src/renderer/src/notebookStore.ts#L29) wait 400 ms after the last edit. Both clear pending changes on initialization. [Project switching](../src/renderer/src/lib/snapshot.ts#L64) can apply the next snapshot before that write starts. Both stores also discard pending patches before the write succeeds and provide no retry on rejection.

Temporary Vitest checks used fake timers and a mock persistence API. Counts are calls to the write API, not confirmed disk writes.

| Time from last edit to store initialization | Notes writes | Notebook writes |
| --- | ---: | ---: |
| 100 ms | 0 | 0 |
| 500 ms | 1 | 1 |

A fifth check returned an older record from a simulated link addition while a title edit was pending. The editor reverted to the previous title. This establishes a display inconsistency, even if the delayed write later succeeds.

Quitting while a timer is pending also risks losing the edit. Immediate [project exports](../src/main/controller.ts#L690) and [report exports](../src/main/controller.ts#L1318) read stored data before opening the destination picker. Time spent choosing a folder cannot update that snapshot.

**Fix and verify** — Track pending and in-flight edits by project and record. Preserve newer fields when older responses arrive. Await acknowledged saves before switching, importing, exporting or quitting. Keep failed edits visible with Retry. Test immediate transitions, slow writes, rejected writes, and closing during continuous typing. Reopen the original project and compare the last typed text with the saved and exported copies.

## 2. High — Reusing an export folder can mix reports

[Bundle export](../src/main/controller.ts#L1330) derives a directory from the title, accepts an existing directory and writes fixed filenames. Two titles such as “Review A” and “Review-A” resolve to the same folder. A later export with fewer images overwrites the report and leaves unrelated screenshots in the folder. Sharing that folder could include material from another project. This finding follows from the file operations and was not tested with real reports.

**Fix and verify** — Create a fresh, uniquely named directory for each export. Write into a temporary directory and publish only after all files succeed. Export two colliding titles with different image counts into one parent. Verify the first bundle stays unchanged and the second contains only its own files. Simulate a failed write and check that no partial bundle appears complete.

## 3. Medium — Tabs can become unreachable by mouse

[Tab styles](../src/renderer/src/styles/app.css#L26) clip overflow and impose a 60 px minimum width per tab. [TabStrip](../src/renderer/src/components/TabStrip.tsx#L12) has no active-tab scrolling and uses a mouse-only activation container. Its close button can receive keyboard focus independently.

**Fix and verify** — Allow horizontal scrolling, reveal the selected tab on activation and resize, and provide keyboard selection with visible focus. At 960 × 600 with a side dock, open 20 blank tabs, reach both ends by mouse and keyboard, and close the active tab without losing sight of its successor.

## 4. Medium — Recovery stops at startup and page failures

[Startup](../src/renderer/src/App.tsx#L101) offers retry and [individual page crashes](../src/main/browser/tabManager.ts#L489) get an error message. The [React root](../src/renderer/src/main.tsx#L13) lacks an error boundary and the [main window](../src/main/index.ts#L16) has no shell renderer crash recovery. A view exception can take the surrounding navigation down with it.

**Fix and verify** — Isolate workspace render errors and offer a view reset. Provide a separate main-window recovery action for a lost renderer. Exercise both failures with disposable local data and check that saved work reopens without a restart loop.

## Verification limits

TypeScript checks and all three existing startup tests passed. Five temporary store probes confirmed the behaviors described above and were removed. The remaining findings are source observations. No packaged desktop session, long-duration workload, full integration suite, external systems or offensive capabilities were tested.

## Follow-up implementation

The changes following this review add acknowledged draft saves with retry, unique report directories published by rename, scrollable keyboard-accessible tabs, and recovery for view, shell and renderer failures. A sudden process crash can still lose edits that have not reached storage.

Run `npm test -- tests/dailyUse.test.ts tests/startup.test.ts` for the focused unit checks and `npm run test:daily` for the desktop checks. The desktop test builds the app, uses a disposable profile, intentionally triggers render errors and a renderer crash, and reads the final note from SQLite after quitting. It requires a graphical desktop.

## Desktop stability follow-up

Run `npm run test:stability` for the 30-minute workload. Set `TRACEBIT_SOAK_SECONDS` to override the duration. The test uses blank tabs, disposable projects and local notes. It checks the saved body and editor contents every cycle. It samples resource use at rest about once per minute.

| macOS Electron run | Result |
| --- | --- |
| Elapsed workload | 1,801 seconds |
| Verified note edits | 600 |
| Blank tabs opened and closed during cycles | 480 |
| Project switches during cycles | 240 |
| Interface reloads during cycles | 20 |
| Longest cycle before pacing delay | 443 ms including autosave |
| Sampled Electron working sets, summed | 525–576 MiB, ending at 542 MiB |
| Sampled renderer JS heap, rounded | 10 MiB |
| Sampled processes and web contents | 5 processes and 2 web contents |
| Unexpected crashes or saved-text mismatches | 0 |

The first attempt queried the previous project before switching finished. The harness now waits for the project and editor before checking storage. The restarted run completed and the final edit was present in SQLite on quit.

The deliberate startup crash also exposed a queued UI message sent to a disposed frame. The 30-minute run had already started when the additional frame guard was added. Five consecutive desktop passes on the revised build completed without that error. A separate 120-second run on the revised build verified 40 cycles, Settings export and import, the original and imported notes after process exit, and SQLite integrity. TypeScript, the production build and 31 selected unit tests passed.

Electron emitted graphics and sandbox diagnostics around recovery and target-closed warnings during rapid teardown. The checks passed despite these warnings. The combined integration script includes offensive workflows and was not run. This exercise does not establish performance with external sites, heavy workloads, other operating systems or multi-day use.

## Updated build rerun on macOS, 2026-12-27

The app now handles the recovery dialog asynchronously and checks that the window remains open before reloading. The desktop test awaits native tab initialization and a painted frame before selected teardown steps. It still forces a renderer crash, simulates a 250 ms response to the recovery dialog and quits immediately after the final edit. On macOS the test uses the system SQLite CLI after Electron exits.

Five short desktop runs and the final `npm run test:stability` completed with no warnings or errors in their output. The [full build and desktop log](audit/desktop-stability-2026-12-27.txt) covers 1,801 seconds, 600 verified edits, 480 blank-tab open/close cycles, 240 project switches and 20 UI reloads. Export, import, immediate quit and SQLite integrity checks passed. All 31 samples showed five processes and two web contents at rest. Combined working sets ranged from 512 to 598 MiB and ended at 540 MiB. The longest cycle was 1,746 ms. The main bundle SHA-256 was `46a85a97cc04a7a310c853db6a0f99b570d648cc7bc38295faa1792d299c192c`.

These results cover the revised timing. Closing tabs during initialization or crashing during a GPU frame may still produce diagnostics. The intermittent macOS sandbox warning did not recur on the final build and its cause remains unconfirmed. No sandbox, GPU or logging settings were disabled. Separate unit tests using Node's SQLite module still emit its experimental API notice.

## Immediate-close rerun on macOS, 2026-12-27

This run supersedes the readiness-gated desktop test above. The ten baseline desktop runs produced 18 target-closed or no-target warnings after removing the waits. Blank tabs now defer page startup until navigation. Pending navigation checks that its original view is still current. Ten subsequent short desktop runs passed without those warnings. The test-only readiness barrier has been removed.

The [unfiltered build and run log](audit/desktop-no-wait-2026-12-27.txt) records a 1,801-second run of `npm run test:stability` on Electron 44.4.5. The runner requests closure immediately upon receiving the tab ID. It counts native destruction events separately. It closed 240 blank tabs and 240 tabs navigating to offline documents. All 240 navigating tabs were destroyed before the destination finished loading. The run also verified first navigation, 600 saved edits, 240 project switches, 20 shell reloads, recovery, export, import and post-exit SQLite integrity. It exited successfully with no logged warnings or errors.

The 31 samples showed four processes and two web contents at rest, 383–481 MiB in summed working sets and a 10 MiB rounded renderer heap. The longest measured cycle was 532 ms. The main bundle SHA-256 was `ff95538fb41e7f5051982a17697d97a5d84806f3f3da3c911486ed82dd7824ce`.

The separate [macOS GPU helper diagnostic](audit/macos-metal.md) reproduces the remaining sandbox warning on new Metal shader compilation. This general desktop run did not trigger that condition. It does not establish that every timing of a close on a live website is warning-free.
