# macOS Metal diagnostic

On macOS 27.2.1 (26B131), Apple M1 Max, the GPU helper logged `sandbox_extension_issue_file failed` for `Electron Helper.app/Contents/Resources` during first-time shader compilation. The macOS unified log for the same process shows “Metal Compiling Shader” at the same timestamp. This also occurs with a minimal Electron window outside Tracebit.

## Reproduce offline

Run `node scripts/repro-macos-metal.cjs` from the project root. It creates an isolated profile for each launch, draws a one-pixel WebGL image using a new shader, then repeats with the same shader in another fresh profile. The script checks the actual RGBA pixel on both launches and preserves native stderr. A zero exit code means the pixels matched. Check stderr separately for the sandbox warning.

| Electron | New shader warnings | Repeat warnings | Correct pixels |
| --- | ---: | ---: | ---: |
| 44.4.5 | 3/3 | 0/3 | 6/6 |
| 44.13.3 | 3/3 | 0/3 | 6/6 |
| 45.8.2 | 3/3 | 0/3 | 6/6 |

A separate controlled test used eight copies of the same Electron runtime with canonical paths. The warning appeared on all four copies with the helper Resources directory and all four without it. Creating the directory does not correct the permission failure. The application dependency remains unchanged.

[Chromium's GPU sandbox policy](https://chromium.googlesource.com/chromium/src/+/main/sandbox/policy/mac/gpu.sb) describes the Metal compiler's use of sandbox extensions. No tested release eliminated this diagnostic. The desktop workload can complete without triggering it. The standalone reproduction remains a way to check future runtime updates without disabling sandboxing, changing GPU acceleration, or filtering stderr.

## Separate path warning

Launching a disposable Electron bundle via a /var alias triggered `sandbox_extension_issue_file_to_process` naming the application bundle on 8/8 launches. The corresponding canonical /private/var path triggered it on 0/8 launches. The desktop test runner now canonicalizes the binary, script and profile root before spawning. That change addresses the launch-path warning only.
