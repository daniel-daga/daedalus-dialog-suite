# Worker Reliability Architecture

This document captures the durable decisions for the two worker pools in the
editor's main process: the long-lived `ParserService` pool and the per-build
`MetadataWorkerPool`. Both run tree-sitter + the semantic visitor passes in
**forked child processes** (`ForkedWorker`), one OS process per worker — see
"Process isolation" below for why that is not `worker_threads`.

## Pool lifecycle

- **`ParserService`** — a keep-alive pool of native parser workers used by all
  hot-path parsing (file open, save re-parse/validation, navigation, background
  ingestion). It has restart-with-replacement semantics so a dead worker leaves
  rotation and is respawned rather than being routed to forever. It is **lazy**:
  `serviceRegistry` only constructs it, and `startPool` runs on the first parse
  request, so a dialog-only session (or a test that imports only `main.ts`) holds
  no child processes.
- **`MetadataWorkerPool`** — spawned **once per project open** by
  `ProjectService.buildProjectIndex` and torn down in that method's `finally`.
  Unlike the parser pool it is **eager**, spawning in its constructor: affordable
  because it is only constructed when a build is already under way. This is the
  deliberate design (see "Per-build spawn" below), not an oversight.

## Per-build spawn (PF4 decision)

The metadata pool is intentionally recreated per index build rather than kept
alive for the session:

- `buildProjectIndex` runs only from `projectStore.openProject` — a rare,
  user-initiated, spinner-covered operation. File-watcher changes go through
  `parseDialogFile` (the `ParserService` pool), not index rebuilds.
- A keep-alive metadata pool would hold up to 8 native parser instances (tens of
  MB each) resident for the whole session to accelerate an operation that
  happens roughly once per session, and would need extra lifecycle machinery
  (idle state across builds, restart-cap resets, quit teardown).
- The real cost concerns are fixed directly instead: the worker count is capped
  (below) and the settlement guarantees ensure `terminate()` in the `finally` is
  always reached, so pools can no longer leak across builds.

### What the spawn costs (#438, measured 2026-11-05)

Measured before changing anything, on 24 cores (so 8 workers), plain Node, with
the compiled `dist/main` and `scripts/generate-perf-fixture.js` projects. Three
points over the same script:

| fixture | `buildProjectIndex` | fork + boot + addon load |
|---------|--------------------|--------------------------|
| 57 files (1.7 MB)  | 1.2–1.5 s | 0.32–0.50 s |
| 157 files (5 MB)   | 2.5–2.8 s | 0.32 s |
| 507 files (17 MB)  | 9.7–10.2 s | 0.32–0.35 s |

How: `new MetadataWorkerPool()` + `terminate()` alone is ~80 ms — that is the
fork syscalls. Sending one file to each of the 8 children (forcing every child
to boot and load tree-sitter, subtracting a warm single-file parse of ~48 ms)
is ~320 ms; the children boot concurrently, so that is a fixed per-build cost,
not one that scales with worker count or file count. The same delta shows in a
warm comparison — all files through one pool is ~350 ms slower on its first
pass than its second (57-file fixture), and indistinguishable on the 157- and
507-file ones where the parse dominates.

So the spawn is ~300 ms, ~3 % of a 500-file build and ~25 % of a 57-file one.
That is not worth 8 more resident native parser instances: a keep-alive metadata
pool leased from the registry would sit beside `ParserService`'s 8 and put up to
16 native parser processes in the main process at once, double what the cap
below exists to bound, for a saving on an operation that happens once per
project open. The cheaper alternative — a smaller pool for the index pass — buys
almost nothing of it: 80 ms of the 300 ms is fork, the rest is per-child boot
and is already concurrent, while each dropped worker lengthens the parse of the
file set (507 files take ~9.6 s at 8, so halving the pool would add seconds).
**Decision: unchanged, per-build spawn.** The one unmeasured wrinkle is that
under Electron the child is the app binary with `ELECTRON_RUN_AS_NODE=1`, whose
startup is slower than plain Node's; the Electron binary was not installed in
the checkout that measured this, so the shipped-app figure is unknown but is
the same fixed ~300 ms class, and would have to be several times larger to
change the conclusion above.

## Worker count caps

Both pools cap at `Math.max(1, Math.min(os.cpus().length - 1, 8))` — one core is
left for the main thread/event loop, and the cap bounds native parser instances
(each loads the parser and uses tens of MB, and since the isolation change each
is a process rather than a thread) on high-core machines. The rule is
one function, `workerPoolSize` in `src/main/services/workerPoolSize.ts`, and
both pools call it (`ParserService` only when no `workerCount` is passed).

## Timeout

Per-request timeout is **30 000 ms** (`DEFAULT_PARSE_TIMEOUT_MS` /
`DEFAULT_TASK_TIMEOUT_MS`, constructor-overridable for tests). Rationale: real
Gothic 2 / MDK `.d` files top out around 1–2 MB and parse in well under 2 s on
modest hardware; 30 s is >10× the worst plausible legitimate parse, so false
timeouts are effectively impossible, while a genuine native hang still surfaces
inside a window where the save-status UI is meaningful. Shorter values risk
killing legitimate parses of large-but-valid mod files during ingestion bursts.

## Failure classification contract

Rejections that cross IPC carry a stable prefix in the `Error.message` so the
renderer can classify them without new IPC channels. `WorkerRequestError`
(`src/main/services/WorkerRequestError.ts`) has `kind` and embeds:

| kind             | message prefix     | meaning                                   |
|------------------|--------------------|-------------------------------------------|
| `timeout`        | `PARSE_TIMEOUT:`   | request exceeded the timeout              |
| `worker-crashed` | `PARSER_CRASHED:`  | worker `error`/`exit`, or crash-loop cap  |
| `pool-terminated`| `POOL_TERMINATED:` | request outstanding when the pool tore down |

The renderer classifies save rejections via these substrings
(`src/renderer/utils/saveError.ts`) into `FileState.saveError` and never clears
`isDirty` on a failed save. Per-file metadata failures instead **resolve** as
`MetadataFailure` and are surfaced through `ProjectIndex.metadataFailures`
(the project still opens, degraded visibly rather than silently).

## Restart guards

Replacement spawns are capped per pool:

- `ParserService` — a sliding-window cap; past it, `parseSource` rejects
  immediately with a "crash-looping — restart the app" error instead of
  respawning forever.
- `MetadataWorkerPool` — a per-lifetime cap (`workerCount * 3`); past it, all
  remaining pending + queued tasks reject so `buildProjectIndex`'s `Promise.all`
  rejects, its `finally` terminates the pool, and `openProject` sets `loadError`.

Interrupted metadata files are retried **once** on the replacement worker; a
second death records the file as a failure (poison-file guard).

## Encoding in metadata extraction

Encoding detection/decoding lives in the pure helper
`src/main/utils/encodingUtils.ts` (`detectEncoding`, `decodeBuffer`: the
parser's `daedalus-parser/source-encoding` + iconv). `FileService.readFile`
delegates to it, and `metadata.worker.ts` / the inline metadata path decode
through it as well — workers must not import `FileService` (it pulls in
Electron's `dialog`, unavailable in a worker). The metadata path
deliberately does **not** populate FileService's encoding cache:
write-encoding decisions stay owned by FileService's read-before-write flow.

## Native module ABI: `npmRebuild: false` invariant

The `build` block in `daedalus-dialog-editor/package.json` sets
`"npmRebuild": false`, so electron-builder ships the native modules exactly as
installed without rebuilding them against Electron's headers. This is safe only
because **both** native deps are Node-API (ABI-stable across Node/Electron
majors):

- `tree-sitter@0.21.x` — `node-addon-api` + `node-gyp-build` (loads a prebuilt
  NAPI binary).
- `daedalus-parser`'s own binding — `bindings/node/binding.cc` includes
  `napi.h`, built with `prebuildify --napi`.

Because Node-API guarantees ABI stability, the prebuilt binaries load unchanged
under any Electron/Node major, which is why the Electron 29 → 43 upgrade
(bundled Node 20 → 24) needed no rebuild and no `@electron/rebuild`.

**Invariant (foot-gun if broken):** `npmRebuild: false` is valid *only* while
every native dependency is NAPI. If a non-NAPI native module (raw V8/NAN, or a
non-prebuildify addon) is ever added, it will be shipped unrebuilt and crash at
load in the packaged app. Adding such a dep requires flipping `npmRebuild` back
on (or adding `@electron/rebuild`) — do not add native deps without checking
this. The `editor-e2e-electron` CI job (real Electron, `playwright.electron.config.ts`)
is the safety net that exercises a real parse through the worker under the
shipped runtime and would catch an ABI break.

## Process isolation (#268, 2026-09-14)

Both pools used to run `worker_threads`, which are threads in the **same**
process. A hard native crash (SIGSEGV/abort) inside tree-sitter therefore killed
the entire Electron main process: no `error` and no `exit` event fired, so none
of the restart machinery above could see it, and a malformed file took the whole
app down. That was the one failure mode the defenses here did not cover.

A worker is now a forked child process. `src/main/services/ForkedWorker.ts` is
the whole boundary — it wraps `child_process.fork` in the `Worker`-shaped
surface (`postMessage` / `on` / `terminate`) the pools already held, so the
timeouts, the restart caps, the idle dispatch and the failure classification are
unchanged. A native crash now arrives as the `exit` event the pools already know
how to recover from, and the death names its signal: `Parser worker crashed
(killed by SIGSEGV)`.

What the boundary costs and what it required:

- **One OS process per worker**, up to the cap above, instead of one thread.
  Spawn is slower and the resident cost higher; both pools are lazy or
  per-build, which is what makes that affordable.
- **`serialization: 'advanced'`** — the V8 structured-clone serializer, so a
  semantic model crosses the boundary with the fidelity `postMessage` gave it.
  The default JSON serializer would flatten cycles, Maps and Sets.
- **A reply can fail two ways**, and a worker must survive both. Structured
  clone throws synchronously inside `process.send` for a value it cannot
  serialise (#571); a send on a channel that has closed does not throw, but
  without a callback emits `'error'` on `process` — an uncaught exception that
  ends the child (#576). All three workers answer through
  `src/main/workers/ipcReply.ts` (#583): it sends with a callback, answers a
  clone failure with an `{ id, error }` reply in the same turn — so it still
  leaves before the next request's answer — and logs a reply no channel will
  take. `parserWorkerSend.fork.test.ts` and `workerReplies.fork.test.ts` drive
  both failures through a real fork (`tsx`-loaded; the zenkit harness stands
  in for the addon, so no native build is needed).
- **`--max-old-space-size=512`** replaces `resourceLimits`. Runaway memory now
  aborts the child rather than raising a catchable `ERR_WORKER_OUT_OF_MEMORY`;
  an abort is a death like any other.
- **`stdio: ['ignore', 'inherit', 'inherit', 'ipc']`** — nothing reads a
  child's pipes, and an unread pipe fills up and blocks the writer mid-parse.
- **`ELECTRON_RUN_AS_NODE=1`** in the child's env: under Electron
  `process.execPath` is the app binary, and only this makes the fork a plain
  Node process. The **`RunAsNode` fuse must stay enabled** in
  `build.electronFuses` for this. The **`npmRebuild: false` invariant above
  still applies** — it is the same NAPI addon, loaded in a different process.

**The zenkit worker followed in #543.** `WorldService` forks
`zenkit.worker` through the same `ForkedWorker`, with `maxOldSpaceMb: null` —
it ran uncapped as a thread and a retail world's resident size is unmeasured.
Its policy is not the pools': it is one stateful worker and is never restarted
behind the caller's back (`WorldService`'s header says why). What the fork cost
it is the transfer list: the mesh is now copied, ~80 ms for a synthetic 31 MB
against ~30 ms transferred, once per open. What it bought besides isolation:
a timeout's `terminate()` is a SIGKILL that ends a wedged native call, where a
thread's only interrupted JavaScript.

The same SIGKILL is why `WorldService.close()` does not terminate under a save
(#566): a thread's `terminate()` let the synchronous native write finish, a
process's does not. Close rejects every other request, keeps the save pending
on the worker it has otherwise let go — whether the worker is already inside it
or still running a read posted before it (#575) — and kills the worker when the
save answers, or when a timeout runs out.

The world worker's timeout runs from when the worker **reaches** a request,
not from when it was posted (#575). The worker is synchronous and FIFO, so only
the oldest pending request has a running clock; the rest start theirs as it
answers. Timed from the post, a save queued behind a slow read spent its budget
waiting and was SIGKILLed a moment into the write. A wedged request is still
caught — it is the head, and its own clock runs out. The parser pools keep
per-post timers: their workers take one request at a time, so post and start
coincide.

A world save names the open it was asked for (`openWorldId()`), because main
reads the open path, awaits a path check and may queue behind another save
before the write is posted. A world opened in between is refused, not written
over the previous world's file (#575).

The world-close process tests gate the stub worker on `<world>/<op>.hold`
files and wait for its phase message, instead of sleeping into a fixed-length
save — a sleep that a slow CI machine can outrun.

`utilityProcess` was the other option and was not taken: it exists only inside a
ready Electron app, so every one of the pool-lifecycle tests would have had to
mock it. `fork` runs identically under Jest, plain Node and Electron, which is
what keeps that suite the safety net.

Crash *visibility* is unchanged and still worth having — a local crash log via
`LogService` plus `render-process-gone` / `child-process-gone` handlers, see
[`../plans/code-review-remediation.md`](../plans/code-review-remediation.md).

**What still has no witness:** a fork out of a *packaged* app, where the worker
script lives inside `app.asar`. The gate for it exists — `build-windows.yml`'s
packaged parse smoke (`DDE_SMOKE_PARSE`) drives `ParserService.parseSource` in
the packaged app — but that workflow is `workflow_dispatch` only. Dispatch it
before trusting a release. The unpackaged path is covered on every push by
`editor-e2e-electron`, which parses real files through the forked worker under
real Electron.
