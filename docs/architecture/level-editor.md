# Architecture: the ZenGin level editor

Project asset sources are defined by the v1 `*.gothicproject.json` file in
section 9 below. The ordered `assetSources` list is shared by world loading
and the asset browser; relative paths are project-file-relative, absolute paths
are preserved, and later sources override earlier ones.

The settled design of the level editor — the decisions that answer the design
brief, and the process and data-flow architecture the ops are built on. Extracted
from `docs/plans/level-editor.md` when they stopped being proposals; the plan
keeps what is still moving (the phasing, the parity backlog and the open
findings) and points here for the rest.

**The section numbers are the plan's own, kept deliberately.** A pointer written
`§7` predates the split and still resolves, because the two files hold disjoint
numbers: §3–§10 and §13 are here, §1, §2, §11, §12 and §14–§16 are in the plan.
`npm run docs:check` fails if that ever stops being true. Do not renumber.

---

## 3. UI base decision — brief §6, open question 1

### Why not Godot (brief Option A)

The brief recommends Option A *conditionally* — "sofern das
Metadaten-Durchreichen sauber lösbar ist" — and names round-trip fidelity
through the Godot scene model as the central architectural question. Three
observations tip the decision against it:

1. **The central risk is structural, not incidental.** Importing a ZEN into
   Godot scenes means every ZEN structure without a Godot counterpart (BSP
   tree, portals-as-material-metadata, VOB flags, waynet) must ride along as
   node metadata and survive every editor operation (duplicate, reparent,
   undo). The editing model and the file model are different models, forever.
   Option C dissolves this: the ZenKit object model *is* the editing model;
   Three.js is a render projection, never the source of truth.
2. **The differentiator doesn't fit.** `daedalus-parser` is a Node library.
   In a GDExtension (C++/Rust) editor it is reachable only via an LSP-style
   sidecar — exactly the integration tax the brief's §5 features (time
   slider, occupancy conflicts, go-to-definition across ZEN↔script) can't
   afford, since they need both models in one memory space, queried at
   interaction rates.
3. **Team/stack fit.** Everything in this repo is TypeScript; the Godot free
   features (gizmos, docking, undo stack) largely duplicate things the repo
   already has or that Three.js provides (below).

### What we give up, and its replacement

| Godot would provide | Option C replacement |
|---|---|
| Translation/rotation/scale gizmos | Three.js `TransformControls` (stock, proven) |
| Undo stack | existing `historyStore` command pattern |
| Scene tree with drag-&-drop | React tree (virtualized — `react-window` already in deps), same interaction stack as the dialog tree UI |
| Asset browser with thumbnails | MUI grid + offscreen Three.js thumbnail renders, cached on disk |
| Docking/panels | existing app layout; no docking framework needed for phase 1 |
| Viewport camera/navigation | Three.js controls (orbit/fly), small custom code |

What has no free replacement and must be honestly budgeted: viewport
performance engineering on full outdoor worlds (§7), and picking/selection in
the 3D view. Both are bounded, well-trodden Three.js territory — an *editor*
visualization, not an OpenGothic-quality renderer (vertex lighting can be
displayed from the baked mesh data; no dynamic lighting pipeline).

### Renderer feasibility — and its own gate

Gothic worlds are early-2000s scale: the full G2 outdoor world mesh is on the
order of a few hundred thousand to ~1M triangles plus O(10^4) VOBs whose
visuals repeat heavily (the same barrel, tree, and torch hundreds of times).
Textures are 256–512px era, so VRAM is a non-issue. The bar is an *editor
viewport*, not engine parity: baked vertex lighting arrives free as vertex
colors, and there are no dynamic shadows or runtime animation to drive.

**The bottleneck is never triangles — it is draw calls and CPU-side scene-graph
overhead.** Two rules follow, and both are day-one decisions rather than
retrofits:

1. **Never one `Mesh` per VOB.** 10–15k individual `Object3D`s with material
   switches means 10k+ draw calls and heavy per-frame CPU work — the one
   reliable way to make this slow. Instead: `InstancedMesh` per unique visual
   (thousands of VOBs collapse into a few hundred draw calls), world mesh
   pre-chunked by material inside `zenkit-node`, `matrixAutoUpdate` off for
   everything static, frustum culling on chunks. Target: ~500–1500 draw calls
   for a full scene.
2. **Picking needs a BVH.** Stock Three.js raycasting is linear over triangles
   and will stutter against a 500k-triangle world mesh. Use `three-mesh-bvh`
   for the world mesh; GPU ID-picking for instanced VOBs.

**Prior art is indirect but real.** [Gothic-UnZENity](https://github.com/GothicKit)
renders ZenKit-loaded Gothic worlds in Unity at VR framerates — a far stricter
budget than an editor viewport — and [ZenRen](https://github.com/Katharsas/ZenRen)
does it in DirectX 11. Both prove the *data* poses no exotic problem. What does
not exist publicly is a Three.js/WebGL ZEN viewer, so "this works in Three.js
specifically" currently rests on workload arithmetic, not on a demo.

**Therefore: Phase 1a opens with a throwaway viewport spike, decided by
measurement like Gate 1.** As soon as the Phase 0 binding can emit mesh
payloads, load the full G2 NewWorld with all VOB visuals and measure against a
written budget:

| Metric | Budget |
|---|---|
| Orbit/fly framerate, mid-range GPU | 60fps sustained (frame < 16ms) |
| Draw calls, full scene | < 1500 |
| Pick latency (click → selection) | < 1 frame |
| Reload after an edit | < 2s |

If the budget fails on real data, the fallback is the same architecture with a
different projection layer (WebGPU renderer; native viewport in the worst
case). The "renderer is a projection, never the model" rule (§5, §7) exists
precisely so that swap touches neither the domain nor the data layer.

#### Correction — "chunk by material" does not fit the budget; chunk by texture (measured 2026-08-26)

Rule 1 above says "world mesh pre-chunked by material". Measured against the
retail G2 worlds through `extractWorldMesh`, that is **on its own over the
draw-call budget before a single VOB is drawn**:

| | NewWorld | OldWorld | AddonWorld |
|---|---|---|---|
| Materials (all referenced by ≥1 polygon) | **1400** | 543 | 898 |
| **Unique textures** | **330** | 288 | 240 |
| Triangles (after fan-triangulation) | 476,445 | 88,551 | 334,272 |
| Render vertices (deduped) | 713,719 | 142,456 | 463,172 |
| Payload | 31.8 MB | 6.2 MB | 21.0 MB |
| `extractWorldMesh` wall clock | 256 ms | 42 ms | 149 ms |

One draw call per material is 1400 for NewWorld's world mesh alone, against a
**< 1500 full-scene** budget. One per *texture* is 330, which leaves the budget
its intended headroom for instanced VOBs. The tail is why: 1060 of the 1400
materials carry fewer than 100 triangles each, and 334 chunks already cover 95%
of all triangles.

So the merge is a **projection-layer** step, and the binding stays as §4
describes — it emits one chunk per material, each carrying its texture name,
and the renderer merges chunks sharing a texture. The merge key must include
whatever render state actually differs between two materials that share a
texture; that is for the spike to establish, not to assume.

Two budget rows are already met and need no spike: extraction of the largest
world is **256 ms**, comfortably inside "reload after an edit < 2s"; and 476k
triangles is the scale §3 predicted. What remains genuinely open is framerate
and pick latency, which only a real Three.js scene can answer.

#### The spike ran — Gate: **passed** on measured data (2026-08-26)

`zenkit-node/spike/viewport/` is that scene: retail NewWorld, the complete world
mesh merged by the key below, **11,548 VOBs as 313 instanced visuals**, 454
decoded textures, `three-mesh-bvh` for picking, Three.js r180. It is throwaway —
the durable artefacts are the numbers here and the two binding changes it forced.

| Metric | Budget | Measured | |
|---|---|---|---|
| Frame time, full scene | < 16 ms | **4.9 ms p50, 6.5 p95, 16.2 max** — 0 of 840 frames over 16.7 ms | ✅ |
| Draw calls, full scene | < 1500 | **1076 total, 961 p50 per frame** | ✅ |
| Pick latency — world mesh | < 1 frame | **0.2 ms p50, 0.9 p95, 5.0 max** | ✅ |
| Pick latency — whole scene | < 1 frame | **14.2 ms p50, 21.3 p95, 22.2 max** | ❌ |
| Reload after an edit | < 2 s | **266 ms** — a full world-mesh re-extract; a VOB edit needs none | ✅ |
| Cold open (no budget row) | — | **1.8 s**, from 4.3 s (see below) | |

Final scene: 476,445 world-mesh triangles in 352 draw groups, plus **12,463
VOBs collapsed into 379 instanced visuals** and 490 decoded textures —
2.74M triangles a frame.

On an **integrated** GPU (Radeon 890M through ANGLE/D3D11) at 1463×780 — the low
end of "mid-range", so the headroom is real: 2.59M triangles a frame at 936 draw
calls costs a quarter of the budget.

Three results change what Phase 1a builds:

1. **GPU ID-picking for instanced VOBs is now required, not optional.** §3 offered
   it as an alternative to a BVH; measured, a CPU raycast across 584
   `InstancedMesh`es costs **12.4 ms median** and blows the one-frame budget on
   its own, while the same raycast against the 476k-triangle world mesh through
   its BVH costs **0.3 ms**. The BVH answers the world mesh; it does not answer
   the props.
2. **The merge key is texture + render state + material colour** — measured, not
   assumed. On NewWorld it yields **352 groups** against 330 for texture alone;
   the 22 it refuses to merge are real differences in blend mode (`alphaFunc`),
   scroll speed, env-map strength and vertex colour, and 266 of the 1400
   materials carry *no* texture at all and are separated only by their colour.
   22 extra draw calls is what correctness costs here. `zenkit-node` now emits
   the whole key on every chunk (world mesh and VOB visual alike).
3. **The reload row and the number that missed it were measuring different
   things** — see the next section, which took the cold open from 4.3 s to
   1.9–2.1 s and cost the binding one new call.

Two instrument bugs were caught before their numbers were believed, both by
distrusting a suspiciously constant result rather than by luck:

- The first run reported a **flat 505 draw calls and an identical triangle count
  in all 840 frames**. The camera had never moved: the flythrough framed the
  world from `extractWorldMesh`'s `bbox`, and every retail zCMesh stores that
  box as **all zeros**. The fixture had hidden it by declaring a real one. The
  binding now computes the box from the vertices it emits, as the proto-mesh
  path always did.
- `requestAnimationFrame` is suspended in a tab that is not the foreground tab,
  which reports any renderer as a 1 fps one. The framerate above therefore comes
  from a synchronous sweep timed with `gl.finish()`, which is immune to that and
  includes GPU time; it excludes vsync, so it answers "can the frame be drawn
  inside the budget", not "was it presented at 60 Hz". The rAF sweep still runs
  as corroboration and reports itself void when it stalls.

#### The rAF corroboration, obtained — and the run that invalidates half the CPU numbers above (2026-08-26)

A foreground run finally produced `presented.valid: true` — 840 frames, **0
stalls**, `hiddenAtSomePoint: false`. It corroborates the frame-time verdict:

| | synchronous (`gl.finish()`) | **presented (rAF)** |
|---|---|---|
| p50 | 4.9 ms | 6.2 ms |
| p95 | 6.2 ms | 7.9 ms |
| max | 8.9 ms | **15.5 ms** |
| frames over 16.7 ms | 0 of 840 | **0 of 840** |

**The gate holds on real presented frames, not just on work submitted.** The
worst frame in 840 was 15.5 ms — 64.5 fps instantaneous — and not one crossed
16.7 ms. Note that `presented` p50 is *floor-limited by the panel*: mean 168.6
presented fps means this display refreshes every ~5.9 ms, so 6.2 ms p50 is the
refresh interval, not the renderer. What the rAF sweep actually proves is that
nothing stalls; the renderer's own cost is still the 4.9 ms number.

**Then the same run contradicted three numbers this document states as
measured.** Comparing it against the run those came from:

| | recorded above | foreground run | |
|---|---|---|---|
| `gl.finish()` frame p50 | 4.9 ms | 4.9 ms | unchanged |
| `loadWorld` / `extractWorldMesh` (node) | 218 / 267 ms | 218 / 271 ms | unchanged |
| scene build (browser) | 159 ms | **48 ms** | 3.3× |
| BVH build, 352 trees (browser) | 452–591 ms | **145 ms** | 3.1–4.1× |
| Pick — whole scene (browser) | 14.2 ms p50 | **5.6 ms p50** | 2.5× |

The pattern is not noise and it is not the machine: **everything measured in the
node process is unchanged, the GPU-bound number is identical to the decimal, and
every CPU-bound measurement taken inside the browser is ~3× faster.** That is
one cause, and it is the same one the second instrument bug was about — the
earlier run was in a background tab. Chrome does not only suspend `rAF` there;
it deprioritises the whole renderer process. `gl.finish()` was immune because it
is GPU-bound, which is exactly why it was chosen and exactly why it hid this.

**So decision 1 below rests on a throttled measurement.** "A CPU raycast across
the instanced VOBs costs 14.2 ms and blows the one-frame budget by itself" is
what a *backgrounded* tab measures. In the foreground it is 5.6 ms p50 / 6.3
p95, which is inside a 60 Hz frame — the budget it was said to fail.

That does not reverse the decision, and GPU ID-picking stays:

- it is O(1) in prop count, where a CPU raycast is linear in `InstancedMesh`es
  and gets worse as a world grows or as parts are loaded (§7 Phase 3);
- 5.6 ms of a 16.7 ms frame for one click is still a third of the budget spent
  on selection alone, and on *this* panel's ~5.9 ms refresh it is a whole frame;
- the throttled figure is not a fictional state. A laptop editor spends real
  time deprioritised, and a budget that is only met in the good state is not met.

But the *justification* is now "the better mechanism, and the only one that
holds in the degraded state", not "the alternative fails outright". Anyone
re-deriving this should re-measure foreground and background deliberately rather
than trusting either number alone — and should treat every browser-side CPU
figure recorded above (scene build, BVH build, both pick rows) as pessimistic by
about 3×.

#### The load path, phase by phase — 4.3 s to 1.9 s (2026-08-26)

The spike's first report put "reload" at 2.7 s and blamed the BVH. Both halves
of that were wrong, and finding out why took nothing but timing each phase
separately instead of one stopwatch around a block:

| Phase | Before | After | |
|---|---|---|---|
| `loadWorld` | 218 ms | 216 ms | |
| `extractWorldMesh` | 271 ms | 267 ms | |
| VOB enumeration | **933 ms** | **11 ms** | `vobIndex` instead of `normalizeWorld` |
| `openVfs` | **2102 ms** | **12 ms** | four VDFs instead of two loose trees |
| `extractVisual` ×444 | 26 ms | 72 ms | |
| `decodeTexture` ×454 | 723 ms | 692 ms | 96 MB of RGBA |
| merge to draw groups | — | 57 ms | |
| scene build (browser) | 179 ms | 153 ms | |
| BVH build | 545 ms (936 trees) | 452–591 ms (352) | |
| **total, no transfer** | **~4.3 s + browser** | **1.9–2.1 s** | |

**The reload row is met, and always was.** "Reload after an edit" is not a cold
open: the world is already in memory, the VFS is already mounted and the
textures are already decoded. The worst case is re-extracting the whole world
mesh — **267 ms** — and an edit that only moves a VOB does not even need that.
What the 2.7 s measured was the cold open, which has no budget row of its own;
it now has a number instead.

Two costs were worth removing, and both were the same mistake — using a
general-purpose call on a hot path:

1. **`normalizeWorld` is a diagnostic instrument, not the render path's VOB
   source.** It builds a JS object per VOB with every per-class property, plus
   the container section's SHA-256s over the archive bytes: 877–933 ms for
   NewWorld's 23,288 VOBs. `vobIndex` is the same enumeration in the same order,
   reduced to identity, placement, visual and the flags that decide whether a
   VOB is drawn, emitted columnar with the repeated strings interned (23,288
   VOBs name 445 visuals and 37 classes). **9.2 ms, 1.69 MB of transferables**,
   verified against the dump on retail data: same count, same order, same
   reconstructed paths, same visual names. This is §7's `VobIndex` becoming a
   real thing rather than a diagram box.
2. **Mount archives, not loose trees, when both exist.** `Vfs::mount_host`
   memory-maps every file under the directory eagerly — 4,153 of them for
   `Meshes/_compiled` + `Textures/_compiled` — and on this machine *any* file
   open costs ~500 µs (measured: walking and stat-ing all 4,153 takes 41 ms,
   opening and closing them takes 2,156 ms, and a control directory outside
   Program Files costs the same per file, so it is the platform, not ZenKit and
   not the install layout). Mounting the four VDFs instead reads four archive
   indexes: **15 ms against 2,170 ms**, and measured across the whole world the
   two mounts resolve all 329 texture names and all 444 visual names to the
   same files and decode byte-identical pixels. A mod directory still has to be
   mounted as a directory — it is just usually small.

What is left is honest: **692 ms decoding 454 textures** and **452–591 ms
building 352 bounds trees**, on the main thread, in a spike that does both
eagerly. Phase 1a should decode textures on demand and build the BVH off the
main thread; note that neither is invalidated by an edit, so both belong to the
cold open and neither is in the reload path.

One more thing the phase split exposed: the *first* traversal of a freshly
loaded page shows two frames over 16.7 ms (max 20.1 ms) where the second
traversal shows none (max 8.2 ms). That is first-use texture upload, not
rendering cost — worth knowing before someone reads it as a framerate problem.

#### The unresolved visuals — none of them were a name-mapping problem (2026-08-26)

Phase 0 left two open questions: 53 of 63 MODEL visuals unresolved, and 16 MESH
visuals unresolved. Neither turned out to be about `.ASC`/`.MDS`/`.3DS` mapping,
and the answers are different in kind:

| Visual type | Before | Now | Why |
|---|---|---|---|
| MULTI_RESOLUTION_MESH | 313/313 | 313/313 | |
| MODEL | 10/63 | **63/63** | `Anims.vdf` + model attachments |
| MORPH_MESH | 0/3 | **3/3** | `Anims.vdf` |
| MESH | 0/16 | **n/a** | level compos — must not resolve |
| DECAL | 0/23 | 0/23 | not a mesh; a textured quad |
| PARTICLE_EFFECT | 1/26 | 1/26 | script-defined, not a VFS asset |

1. **The compiled models are in `Anims.vdf`.** `.MDL`, `.MDM`, `.MDH` and `.MMB`
   live there, not in `Meshes` — and an extracted MDK install leaves
   `Anims/_compiled` empty, so nothing mounting only `Meshes` and `Textures` can
   see a single model. The documented mapping was right all along; the archive
   holding the files was never mounted. With it, name resolution is 63/63 and
   3/3.
2. **A model's geometry is in two places, and a static prop's is entirely in the
   second.** `ModelMesh::meshes` holds soft-skin bodies; `ModelMesh::attachments`
   holds rigid sub-meshes hung on hierarchy nodes. `extractVisual` read only the
   first and returned null for the rest, which is why chests, stoves and
   bookshelves came back as nothing. Attachments are now emitted in
   hierarchy-node order — the map they live in is unordered — each carrying its
   node name and the transform accumulated down the node chain. Retail models
   carry up to four (a locked chest is base + lid + lock + zone mesh).
3. **The 16 MESH visuals must never resolve.** They are all on `zCVobLevelCompo`
   VOBs, and they name the source mesh a *slice of the compiled world* came
   from. Measured: 100% of `NewWorld_Part_Xardas_01`'s 19,430 distinct vertex
   positions, 100% of `..._Ship_01`'s and `..._TrollArea_01`'s, and 99.2% of
   `..._Farm_01`'s already appear in `NewWorld.zen`'s own world mesh. Drawing
   them would draw the world twice — the four TrollArea compos alone are 111k
   triangles. They are part *references*, which is the §7 Phase 3 multi-ZEN
   model showing up in the data; the part `.zen`s beside the world are their
   editable sources. (The 0.8% of Farm that does *not* match is a part edited
   after the last full compile — a live example of the drift §5 warns about at
   save time.)
4. **An attachment's node transform has to be *applied*, and for six weeks it
   was not (found 2026-08-26).** The binding emits each attachment's accumulated
   hierarchy matrix rather than baking it — deliberately, since baking is a
   coordinate decision the binding does not make — and nothing above it ever
   read the field. Measured on retail NewWorld: **57 of 153 attachment chunks
   are displaced by more than 1 cm**, up to **1.25 m** (`TOUCHPLATE_STONE.MDS`'s
   plate, `RMAKER_1.MDS`'s three circles, `BARBQ_SCAV.MDS`'s chicken), so every
   one of those parts was drawn stacked at its model's origin. It is applied in
   `mergeChunks` and not as a per-draw-call matrix, because two attachments of
   one model can share a texture and then they are one buffer with two
   transforms; positions take the whole affine matrix and **normals only the
   rotation**, since a normal is a direction. It was found by writing the bbox
   measurement below — which places a visual by a VOB's transform and reproduced
   20,472 of the engine's own stored boxes, so the placement it applies is the
   one ZenGin agrees with.
5. **DECAL and PARTICLE_EFFECT are not mesh assets.** A decal's name resolves to
   a texture (23/23 do) and the renderer builds the quad; a `.pfx` is a Daedalus
   instance, not a file in the VFS. Both are correctly "unresolved" by
   `extractVisual` and neither is a defect.

Result: **379 of 428 visuals**, up from 313, and **12,463 VOBs placed** instead
of 11,548 — 1076 draw calls where the budget is 1500, with the framerate above
measured on that fuller scene.

#### The real viewport landed — and reproduces the spike's numbers exactly (2026-08-26)

The spike's pipeline is now the app's: `zen-world` (`coords`, `render`, `scene`,
`assets`), `zenkit.worker` + `WorldService` in the main process, and a lazily
loaded **World** surface in the editor. Driving the *compiled worker* through
the *real* `WorldService` against retail NewWorld — no spike code in the path —
returns the same scene the spike measured, field for field:

| | spike | real pipeline |
|---|---|---|
| Materials → world draw groups | 1400 → 352 | **1400 → 352** |
| World-mesh triangles | 476,445 | **476,445** |
| VOBs enumerated / placed | 23,288 / 12,463 | **23,288 / 12,463** |
| Visuals seen / resolved | 428 / 379 | **428 / 379** |
| Level compos skipped | 16 | **16** |
| Instanced draw groups | 724 | **724** |
| **Total draw calls** | 1076 | **1076** (budget 1500) |
| Unique textures | 490 | **490** |

Cold open is **637 ms** against the spike's 1.8 s, and the difference is exactly
the two costs §3 said belonged elsewhere: textures are no longer decoded eagerly
(549 ms — now one call per texture, on demand, at 1 ms each) and the BVH is no
longer built on the main thread. Phase by phase: `loadWorld` 217, `vobIndex` 8,
`openVfs` 33, `extractWorldMesh` 333, `visuals` 61.

That run is now a script rather than a one-off:
`daedalus-dialog-editor/scripts/verify-world-pipeline.js` prints the table
above, and is the only instrument that drives binding → worker → IPC → payload
end to end against real data. It is developer-local for the same reason
`zen-roundtrip` is. The detached-index check below is an explicit assertion in
it, so that bug cannot return quietly.

Two things the run found that no test had:

1. **`open` must not transfer the VOB index.** Transferring its columns to the
   renderer detaches them in the worker, and `visuals` reads exactly those
   columns to decide what to place — "Construct on a detached ArrayBuffer", on
   the first real world, after every unit test was green. The index is copied
   (1.69 MB); transfer is for the 31 MB of geometry, which the worker really
   does hand over.
2. **`unresolvedByType` counts VOBs, not visual names** — 1,405 decal VOBs, not
   23 decal visuals. The per-name figure is `visualsSeen - visualsResolved`,
   which is 49, which is the 23 + 26 in the table above.

What was **not** measured on the real thing at the time of writing: framerate,
draw calls per frame and pick latency in the app's own viewport. Those rested on
the spike's numbers, which is why `zenkit-node/spike/viewport/` was kept — it was
the reference the app's viewport had to be measured against. **That measurement
has since been taken and the spike is deleted; see the next section.** (The rAF
corroboration it was also being kept for has since been obtained: see above. It
came with the finding that every browser-side CPU number in §3 was measured in a
background tab and is ~3× pessimistic, including the pick row that made GPU
ID-picking mandatory.)

#### The app's own viewport, measured on screen — the spike is retired (2026-08-26)

Every budget row above was the spike's. They are now the app's: `WorldViewport`
exposes the live renderer, camera, picker and BVH to `viewportBenchmark.ts`,
which runs the spike's sweep — the same 900-frame three-leg camera path, the
same `gl.finish()` primary instrument, the same rAF corroboration, the same
deterministic rays — against the scene `WorldScene` actually builds.
`daedalus-dialog-editor/scripts/measure-viewport.js` drives it through the real
Electron app on retail NewWorld, on the Radeon 890M.

**The same build, same world and same sweep was measured in two different
machine states**, hours apart, and the difference is large enough that a single
absolute number would have been a fiction. The second state is a **GPU shared
with another workload** — confirmed, not inferred — and the report tells the two
apart by itself: the panel was presenting at 168 Hz in the first and 53 Hz in the
second, and the renderer's own cost roughly doubled with it.

That makes the pair more useful than either half. The 168 Hz rows are what this
scene costs on an uncontended integrated GPU; the 53 Hz rows are what it costs
when something else is using it, which is an ordinary condition for a laptop
editor and exactly the state a budget has to survive.

| Metric | Budget | 168 Hz state (2 runs) | 53 Hz state (3 runs) | spike | |
|---|---|---|---|---|---|
| Frame time, `gl.finish()` | < 16 ms | **4.6 / 4.4 p50** | **8.1 / 7.9 / 7.9 p50** | 4.9 p50 | ✅ |
| Worst frame in 840 | < 16.7 ms | 8.0 ms | **13.5 ms** | 8.9 ms | ✅ |
| Frames over 16.7 ms | 0 | **0 of 840** | **0 of 840** | 0 of 840 | ✅ |
| Draw calls per frame | < 1500 | 974 p50, **1076 max** | 945 p50, **1076 max** | 1076 | ✅ |
| Triangles per frame | — | **2,740,125** | **2,740,125** | 2.74 M | |
| Pick — world mesh, BVH | < 1 frame | 0.1 p50 | 0.2 p50 | 0.2 p50 | ✅ |
| Pick — whole scene, CPU raycast | < 1 frame | 2.7 p50 | **3.8 p50** | 5.6 p50 | ✅ |
| Pick — VOBs, GPU ID | < 1 frame | 2.1 p50 | **7.2 p50, 12.1 p95** | never measured | ✅ |
| Presented (rAF) | — | 5.8 p50, **0 of 840** over 16.7 ms | 18.7 p50, **791 of 840** over | 6.2 p50 | — |

**The gate passes in both states on the instrument that answers it.** The worst
frame in 840 was 13.5 ms even in the degraded state, and not one crossed 16.7 ms
in any run. Draw calls and triangles per frame are identical to the unit across
every run, which is what says the sweep really did render the same scene each
time. So `zenkit-node/spike/viewport/` has nothing left to say and is **deleted**.

Four things the app's own measurement says that the spike's could not:

1. **`framesOver16ms` on the presented series is a fact about the display, not
   a verdict on the renderer.** In the 53 Hz state 791 of 840 presented frames
   crossed 16.7 ms while the renderer never took more than 13.5 ms to draw one:
   the panel was simply not showing frames any faster. §3 already noted that
   presented p50 is floor-limited by the panel; at 168 Hz that caveat was
   harmless and at 53 Hz it inverts the reading of the row entirely. The report
   now computes it — `presented.displayBound` is true when the renderer's p95
   finishes inside the presented interval — so nobody has to notice it by eye.
   **Only the synchronous sweep is a verdict on the renderer.**
2. **GPU ID-picking is not the fast option. It is the scale-free one, and on a
   contended GPU it is the slower one.** Measured: 2.1 ms against the CPU
   raycast's 2.7 ms at 168 Hz — and **7.2 ms against 3.8 ms** with the GPU shared, where
   it loses by nearly 2×. `readRenderTargetPixels` is a *synchronous* readback that
   stalls the pipeline, so its cost tracks GPU state rather than prop count,
   which is exactly what makes it both scale-free and fragile. §3 decision 1
   claimed 40× (14.2 ms against 0.3), the foreground re-measurement claimed 19×,
   and the app's own viewport says the two mechanisms are within 2× of each other
   in either direction. The decision stands on one leg only — O(1) in prop count
   against a raycast that is linear in `InstancedMesh`es and degrades as parts
   load (§7 Phase 3) — and **the readback should be made asynchronous**
   (`readRenderTargetPixelsAsync` / a PBO) before anything else in the pick path
   is optimised.
3. **The first GPU pick of a session costs 53 ms — and once, 276 ms.** That is
   the pick shader compiling on first use, the same class of first-use cost §3
   already records for texture upload. It is not a per-click cost and does not
   touch the budget, but a Phase 2 that wants the first click to feel like the
   rest should warm the pick pass when the world opens.
4. **A pick sweep needs a hit count or it is not a latency.** The first run of
   this benchmark reported a whole-scene raycast at **0.1 ms p50** — faster than
   the same ray through a BVH, and 56× faster than the spike. Every ray had
   missed: the sweep left the camera wherever its last frame put it, and a ray
   that hits nothing is rejected by a bounding sphere and costs almost nothing.
   The instrument now aims from a fixed viewpoint inside the world and reports
   `hits` alongside every percentile (118 of 200 rays hit terrain, 25 of 200 hit
   a prop). A miss rate is not a detail of the report; without it a broken
   measurement reads as an excellent result.

One confound was found and removed between the two states, and it is worth
recording because it invalidated nothing and could have invalidated everything.
The driver stubs the app's file dialogs, and the first version told them apart by
testing the title for `"Gothic"` — but the *project* picker is titled "Select
Gothic Mod Project Folder", so it was answered with the **installation
directory**. Every early run therefore opened the whole Gothic install as the
editor's project and left it being indexed in the background underneath the
measurement. The dialogs are now matched on their exact titles, and an
unrecognised one throws rather than being answered by whichever branch happens to
match first. (The indexed-install runs were the *faster* ones, so the confound
was not what produced the difference between the two states — but that is luck,
not a defence.)

#### The foreground/background A/B — controlled, and the guard that came out of it

§3 above inferred from a disagreement between two runs that a background tab
throttles every CPU-bound browser measurement. Run deliberately, same build,
same world, same sweep, window minimised instead of focused:

Both sides of this A/B were taken in the 168 Hz machine state, back to back:

| | foreground (2 runs) | minimised (2 runs) | |
|---|---|---|---|
| Frame time, `gl.finish()` p50 | 4.6 / 4.4 ms | **7.5 / 8.0 ms** | 1.7× |
| Pick — world mesh, BVH p50 | 0.1 / 0.1 ms | **0.3 / 0.3 ms** | 3× |
| Pick — whole scene p50 | 2.7 / 2.7 ms | **6.6 / 5.3 ms** | 2.0–2.4× |
| Pick — VOBs, GPU ID p50 | 2.1 / 2.2 ms | **5.0 / 4.1 ms** | 1.9–2.3× |
| Presented (rAF) | valid, 0 stalls | **not one callback in 30 s** | — |
| Draw calls, triangles | 974 / 2,740,125 | 974 / 2,740,125 | identical |

**The inference is confirmed: every CPU-bound number degrades ~2–3× outside the
foreground, and the scene itself is provably unchanged** — draw calls and
triangles per frame are identical to the unit, so the sweep really did render
the same thing both times.

One correction to §3 falls out of it. §3 says `gl.finish()` "was immune because
it is GPU-bound". That holds for a *background tab* — the spike measured 4.9 ms
both ways — but **not for a minimised window**, where it degrades 1.7×. A
minimised window is the stronger condition: it is not composited at all. So the
rule is not "GPU-bound numbers are safe"; it is that the degraded state has
degrees, and the only safe measurement is one that proves it was in the good
one.

**Which is the finding worth more than the measurement.** The guard this
benchmark started with was `document.hasFocus()` and `document.visibilityState`,
checked throughout the run. Both are **wrong in Electron**: a minimised window
reports `hasFocus() === true` and `visibilityState === 'visible'` while
Chromium throttles it anyway. The A/B's first background run therefore came
back `valid: true` — 2.4× slower on every CPU number, rAF suspended outright,
and both signals the guard trusted saying it was in the foreground.

So `viewportBenchmark` makes the rAF sweep **the guard, not the
corroboration**: a report is `valid` only if frames were actually presented at a
sane rate, because presented frames are the only evidence Chromium was not
deprioritising the renderer. Every browser-side number this project records from
here needs that guard, not a focus check — and `--background` exists on the
driver precisely so the degraded state can be measured on purpose rather than by
accident.

Carried over into the real viewport, all of it measured rather than assumed:
GPU ID-picking for instanced VOBs (`VobPicker`, ids shifted by one so a cleared
black buffer is "nothing" rather than VOB 0), a BVH for the world mesh only and
built off the main thread (`BvhBuilder` — deliberately *not*
`GenerateMeshBVHWorker`, which transfers the live geometry's buffers away and
would leave the viewport drawing a detached mesh), **built once per `mesh`
payload** rather than once per edit — every structural op used to rebuild the
scene, so the geometry was new, but the world mesh is untouched by moving, adding or
deleting a VOB, and rebuilding its trees costs the cold open's 145-590 ms
again, during which every pivot press and terrain click falls back to a linear
sweep of 476k triangles; the builder therefore outlives the scene effect,
keeps the serialized trees against the payload they came from, and a rebuild
`settle()`s the builds it abandoned instead of disposing the worker — textures
decoded on demand,
level compos skipped, and one mirrored root node as the entire coordinate and
winding decision.

One build consequence worth recording: three.js is **517 kB** minified and
irreducible — `WebGLRenderer` pulls in the whole shader library — so the CI
chunk-size guard's 500 kB limit was raised to 550 kB in `vite.config.ts`. The
main chunk outgrew that too (552 kB, #356), and since a local Electron app loads
its chunks from disk the limit is now 1000 kB — a guard against a runaway chunk,
not a size budget. The World
surface, three and three-mesh-bvh are separate chunks fetched only when the
World view is opened.

#### The pick readback is asynchronous — and the pick has two costs now (2026-08-26)

The section above ends by saying the readback "should be made asynchronous
before anything else in the pick path is optimised", because the GPU pick's
cost was never prop count: `readRenderTargetPixels` stalls the pipeline until
the GPU has drained, which is why it cost 2.1 ms idle and **7.2 ms with the GPU
shared**, losing to the 3.8 ms CPU raycast it was chosen over. `VobPicker` now
reads through a fence (`readRenderTargetPixelsAsync`).

**Measured as a controlled A/B**: the same world, the same sweep and the same
window, the synchronous build and the asynchronous one built and run back to
back — `render.frameMs.p50` 4.3 against 4.6, draw calls identical at 945 p50 /
1076 max, the same 25 of 200 rays hitting a prop, so the two runs really are
measuring the same scene in the same machine state.

| Prop pick, 200 rays | synchronous | asynchronous | |
|---|---|---|---|
| **Main thread blocked, p50** | **2.4 ms** | **0.9 ms** | 2.7× |
| blocked, p95 | 4.6 ms | 1.8 ms | 2.6× |
| blocked, max | **48.9 ms** | 4.9–13.5 ms | |
| Click → answer, p50 | 2.4 ms | 6.9–9.1 ms | |
| Click → answer, max | 48.9 ms | 15.7 ms | |

**So the pick has two costs and they answer different questions**, and the
report states both: `pickVobs` is click-to-answer, which is the budget row, and
`pickVobsBlocking` is what the main thread spent, which is the part that
competes with the frame. Reading only the first would call this a regression.

- **What got better is the number that mattered.** 0.9 ms p50 of main thread
  against 2.4, and the worst single pick fell from **48.9 ms — three frames,
  synchronously, in a run whose median was 2.4** — to under 5. That tail is the
  characteristic shape of a synchronous readback: its cost is whatever the GPU
  happens to owe, not what the pick asks for.
- **What got worse is latency, and it stays inside the budget.** 6.9–9.1 ms p50,
  15.7 ms worst of 200. Most of it is not the GPU: three's `probeAsync` polls
  the fence on a **4 ms timer**, so ~4 ms is a floor no pick can beat. The row
  is "< 1 frame" and it passes, but with far less headroom than the blocking
  number suggests — a pick that answers one frame later is a correct trade for
  a frame that is never stalled, and it is a trade, not a free win.
- The comparison is at **880×746**, not the 1463×780 of the runs recorded above,
  which is why draw calls read 945 rather than 974: a different aspect culls
  differently. The pick itself draws 1×1 either way.

**And the first pick of a session no longer costs 53 ms** (once, 276 ms)
compiling the pick shader: `VobPicker.warm` draws the pick pass once when the
world opens, which is where §3 said that first-use cost belonged.

##### The measurement disagreed before it agreed, and the defect was in the instrument

Two minimised runs of the asynchronous build answered **32 and 28** prop hits
where every foreground run answered exactly **25** — and a hit count is not a
number that may wobble; the rays are fixed and so is the camera. The
synchronous build re-measured in the same minimised state answered 25 twice,
which is what said the discrepancy was new rather than a property of the
degraded state.

The cause was in `viewportBenchmark`, not in the picker. **A rAF sweep that
ends on its 30 s timeout leaves a callback outstanding**, and Chromium delivers
it whenever it next composites the window. `step` then moved the camera and
rendered — under the pick rays. A *synchronous* pick loop never gave it the
chance to run; a loop that awaits a fence between rays does. So making the
readback asynchronous did not introduce the defect, it made a latent one
reachable, and every pick after the stray frame had been aimed from wherever
that frame left the camera. `step` now returns immediately once the sweep has
finished, and both minimised runs answer 25.

Worth keeping in mind beyond this instrument: **anything that was only correct
because it ran without yielding stops being correct the moment it awaits.**

---

## 4. Data layer — ZenKit binding (open question 3)

Facts verified against upstream (2026-08):

- **ZenKit** ([GothicKit/ZenKit](https://github.com/GothicKit/ZenKit)) is MIT
  (logo CC BY-NC), **C++20** (the brief says C++17 — that is outdated;
  CMakeLists requires C++20, so MSVC 2019+/GCC 10+/Clang 10+),
  actively maintained, v1.3 line.
- **Saving is supported.** v1.3.0 implemented `save` for `World`, `Mesh`,
  `VirtualObject` and descendants, `MultiResolutionMesh`, `ModelMesh`,
  `Model`, `Texture`, `Font` and `Vfs`, and added the `WriteArchive` API for
  creating ZenGin archives; XZEN-encoded worlds are supported. The header
  confirms the shape the architecture needs — one `World` object carrying all
  four structures we care about, and an explicit game version on both ends:

  ```cpp
  struct World {
    std::vector<std::shared_ptr<VirtualObject>> world_vobs;
    Mesh world_mesh;
    BspTree world_bsp_tree;
    std::shared_ptr<WayNet> way_net;
    // ...
    ZKAPI void load(Read* r, GameVersion version);
    ZKAPI void save(WriteArchive& w, GameVersion version) const override;
  };
  ```

  Note `save` *requires* a `GameVersion` — the per-project explicit target
  version (§9) is not a nicety, it is a mandatory parameter of the data layer.

  **What this does not prove** is round-trip *fidelity*: that loading and
  re-saving an original G1/G2 world reproduces the BSP tree, mesh, materials
  and waynet semantically unchanged. No documentation can establish that;
  only the Phase 0 corpus harness (§5) can, which is why it gates everything.
- **No Node binding exists** (official bindings: C#, Java, Python; plus
  [ZenKitCAPI](https://github.com/GothicKit/ZenKitCAPI), the official
  C wrapper). We build our own.

### `zenkit-node`: N-API addon, C++ API directly

New workspace `zenkit-node/`, vendoring ZenKit as a git submodule, built with
CMake driven from the addon build. Bind ZenKit's C++ API directly with
`node-addon-api` (the C API exists as a fallback but adds a layer without
solving anything we need). N-API keeps the addon ABI-stable across
Node/Electron versions; `prebuildify` ships prebuilds exactly as
`daedalus-parser` does.

**Alternative considered — WASM (Emscripten):** portable, no native build for
consumers, but costs mmap/threads, complicates >2GB worlds and transferable
zero-copy handoff, and this app is Electron-only anyway. Decision: N-API
first; keep the JS-facing API free of leaked native handles in its *data*
types (plain objects + `ArrayBuffer`s) so a WASM backend could substitute
later without API change.

### Binding API shape — coarse-grained and editor-shaped

Not a 1:1 mirror of ZenKit's class graph. The binding exposes exactly what the
editor needs, keeping bulk data in native memory:

```ts
loadWorld(path, gameVersion): WorldHandle          // native-side world
worldIndex(h): VobIndex                            // lightweight tree: ids, names, classes, parents, AABBs
getVobProperties(h, vobId): VobProps               // full typed properties on demand
applyOps(h, ops: WorldOp[]): void                  // transform/reparent/add/delete/set-prop
saveWorld(h, path): void
extractWorldMesh(h): MeshPayload                   // chunked by material, transferable ArrayBuffers
extractVisual(name): MeshPayload                   // MRM/MDL/MDM via Vfs
decodeTexture(name): TexturePayload                // ZTEX → GPU-ready
getWaynet(h): WaynetGraph
normalizeWorld(pathOrHandle): NormalizedDump       // for the semantic diff harness
openVfs(paths): VfsHandle                          // VDF/mod archives for the asset browser
```

Names above are the design-time sketch, not the shipped surface — several
differ (`worldIndex` shipped as `vobIndex`). `getVobProperties` shipped as
**`getVobProps(h, indexPath)`** in 2026-08-28's class-property slice (§7), and
addressed by native index path rather than by a VOB id, because a VOB has two
addresses and every op already resolves the path.

The addon runs inside a **forked child process** (`ForkedWorker`, the same
boundary the parser pools crossed in #268; the worker followed in #543): long
loads never block the UI or IPC, and a native crash ends only the child —
`WorldService` reports it as `world-crashed` with the phase it died in, and the
user reopens the world. The cost is the geometry hand-off: a fork has no
transfer list, so the mesh is copied (~80 ms for 31 MB, once per open).

Strings cross the boundary as windows-1252 bytes decoded/encoded at the
binding edge with the repo's existing `iconv-lite` conventions — never
"probably UTF-8".

**Both directions, on every surface** (2026-09-12). Two facts were settled by
fixing them, and they are what a new string path has to keep:

- **The five undefined bytes round-trip.** windows-1252 leaves 0x81, 0x8D,
  0x8F, 0x90 and 0x9D undefined; the decoder passes each through as its own
  Latin-1 code point, because that is what the engine's fonts show. The encoder
  had no matching branch, so a name carrying one decoded out of a world and was
  then *refused* on the way back in — a name the editor displays that no op will
  accept, and a world that cannot be re-saved with the name it was loaded with.
  The inverse is the identity for exactly the slots the table leaves empty, and
  the 27 defined slots cannot collide with it: every one of them decodes above
  U+0151.
- **A VFS name is a windows-1252 name too.** `assets.cc` was the one surface
  that treated its names as UTF-8 in both directions: entries were emitted with
  `Napi::String::New(std::string)` rather than `Str`, so an accented archive
  name reached the asset browser as replacement characters, and arguments were
  read with `Utf8Value()`, so a name the addon had just *listed* addressed
  nothing when handed back. An unencodable *lookup* argument answers "not
  found" rather than throwing (`TryUtf16ToWindows1252`) — it names nothing in
  the namespace, which is what an absent name already answers. A value being
  *stored* still throws, and the refusal now spells the code point in hex,
  since "U+" promises hex: U+0416 used to be reported as U+1046.

---

## 5. Round-trip strategy — open question 2, Gate 1

Adopt the parser's governing principle unchanged:

> **Fidelity by construction** — the authoritative in-memory model is the
> full ZenKit world object model; the editor edits that model; nothing is
> regenerated from a lossy projection.

Phase 1 never touches mesh, BSP, or lighting data — those objects pass
through the load→save cycle untouched inside ZenKit's model.

**Phase 0 deliverable: `zen-roundtrip` corpus harness** (mirroring
`scripts/roundtrip-corpus.js`):

1. Load every original world of G1 and G2/NotR **including all parts**,
   save without modification, and compare — byte-diff statistics plus a
   **semantic diff** over `normalizeWorld` dumps (VOB tree, materials, BSP
   data, waynet), since byte identity may be unreachable for format reasons
   (ordering, padding) per brief §9.
2. Runs in two modes: **full** against a developer-local Gothic install
   (path from local config, never committed), and **CI** against small
   synthetic fixture ZENs authored in-repo (no game assets, brief §7).
3. Output is a report artifact like the parser corpus job.

The harness is one of **two** instruments. It answers *what changed*; the
in-engine acceptance pass (Phase 0 task T10, `level-editor-phase-0.md` §5)
answers *whether it matters*. Neither alone is sufficient — a conservative
diff flags benign noise as drift, and a clean diff can still hide a broken
world, because ZenGin uses the BSP tree for **collision**, not just rendering.
Together they turn the passthrough call into a lookup (matrix in
`level-editor-phase-0.md` §5), including the case that matters most: a clean
diff with a broken world means the *measuring instrument* is wrong and must be
fixed before deciding anything.

The two candidate strategies:

- **Plan A (default): whole-world re-serialization through ZenKit.** If the
  corpus is clean (semantically identical, byte diffs explainable), untouched
  structures are already preserved by construction and no extra machinery is
  needed.
- **Plan B (fallback, only if the harness finds lossy chunks): chunk-level
  splice.** The ZEN archive is object-structured; for top-level objects the
  editor never modifies (BSP/mesh), retain the original byte ranges from the
  source file and splice them into the output, re-serializing only the VOB
  tree and waynet. Confined to `zenkit-node`; invisible above the binding.
- Fidelity gaps found in ZenKit itself are also **upstreamable** — it is an
  active MIT project and the backend of OpenGothic; fixes benefit both sides.

No editing feature merges before its formats pass the harness. Gate 2
(playability) is **split**: its original-engine half moves into Phase 0 as the
in-engine pass, because that half is what can invalidate the project and it
costs days rather than months to run there. What remains in Phase 1b is the
cross-platform half — the same worlds under OpenGothic — plus re-running the
checklist against worlds edited through the real UI.

### Verdict — Plan A (decided 2026-08-25, Phase 0 task T6.5)

**Plan A holds: whole-world re-serialization through ZenKit produces
engine-loadable worlds.** Decision-matrix cell: **clean diff / engine OK**.
Full record and evidence: `zenkit-node/docs/engine-acceptance-2026-08-25.md`.

The gate did its job — it failed three times first, and the reason was real.
Nineteen ZenKit writer defects had to be fixed to get here (`zenkit-node/patches/`,
all upstreamable); two of them were independently fatal to the original engine.

**What settled it.** The plan's "clean diff / broken engine" cell came up, so the
instrument was widened (`lib/container.js`: a `container` section computed from
the archive *bytes* — hash-table physical order, per-object frame versions,
per-class entry schema, RAW/BOOL payload hashes, the mesh/BSP chunk table — all
classified `semantic-drift`, never benign). It immediately saw what the struct
dump could not. In parallel, a **single-variable engine bisect** localised the
failure instead of theorising about it: worlds built from the original's bytes
with exactly one structure replaced by ZenKit's output.

| Candidate | Engine |
|---|---|
| original + re-serialized VobTree (all 23,289 VOBs) / waynet / header / hash table | **loads** |
| original + re-serialized **MeshAndBsp blob** | **fails** — `sSize<READ_BUFFER_SIZE` |
| full re-save with the original blob spliced back | **loads** |

The blob was both necessary and sufficient. Isolating it chunk-by-chunk named
the two fatal defects exactly: a missing per-mesh alpha-test byte in chunk
0xB020 and a hard-coded BSP header version (`2` where retail G2 has `3`) in
0xC000. Both desynchronised the archive cursor — the engine *consumes* the blob
rather than seeking past it by the declared size — which is why an error inside
the mesh surfaced as a string-length assertion in the VOB tree.

**Where the writer now stands** — all three retail G2 BinSafe worlds
(NewWorld 75 MB, OldWorld 15 MB, AddonWorld 45 MB), re-saved and compared
byte-for-byte over every archive event:

- the **entire mesh/BSP blob is byte-identical** (69,146,243 / 12,962,396 /
  42,540,421 bytes, matching SHA-256)
- the hash table is byte-identical; the stream ends exactly at `hashTableOffset`
- saving twice is byte-identical (the writer was nondeterministic before)
- `classifyDumps`: **`identical`, 0 findings** on all three (measured 2026-08-25;
  patch `0028` cost all four BinSafe worlds that verdict for a day; `0044`
  gave it back)
- the only byte residual is `zCVobLight.colorAniList` (4/2/16 entries): the
  original writes ZenGin's greyscale shorthand `255 `, ZenKit expands it to
  `(255 255 255)`. Semantically identical, ZenGin's parser wrote and accepts both
  forms, and it was **A/B tested in the engine in isolation** — that candidate
  loads. Documented, not assumed.
- **Spacer II loads the re-saved NewWorld**, with the pristine original as the
  control in the same session.

**Consequences for the plan.** Plan B is not needed: untouched structures are
preserved by construction, as §5 assumed. Its splice machinery was nonetheless
built (it *was* the bisect) and is kept as diagnostic tooling — a working
fallback that has now been demonstrated end to end, should a later format or a
mod-specific world need it.

### Current save verdict — ASCII and BinSafe (2026-09-04)

The earlier T8 verdict below has been superseded for ASCII preservation saves.
Patches `0049`–`0052` closed its remaining signed-boolean, packed-physics,
wide-animation-mode, and legacy-rounding defects. Untouched, property-edited,
and structurally edited copies of the real `SURFACE_BEPPO.ZEN` ASCII world all
loaded through the Gothic II QuickTest gate under the production basename.
`saveWorld` therefore accepts ASCII and BinSafe normally; BINARY remains
refused unless a diagnostic caller opts out explicitly. The dated evidence and
hashes are in `docs/engine-acceptance-2026-09-04-ascii.md`.

### Historical verdict — BinSafe only (T8, 2026-08-25)

**Plan A holds for `zCArchiverBinSafe` worlds. The ASCII path is out of Phase
0's scope, and not because it was skipped — because it was measured and does
not work.**

Only 4 of the 28 `.zen` files in a retail G2 install are BinSafe: `NewWorld`,
`OldWorld`, `AddonWorld`, `DragonIsland`. All four round-trip `identical` with
a byte-identical mesh/BSP blob and a coverage gap of 0. The other 24 are
`zCArchiverGeneric`/ASCII — 20 worlds plus 4 VOB libraries that are not worlds
at all — and the T8 run over the whole install found **all 20 ASCII worlds
aborting the process when their own re-save was loaded back**
(`STATUS_STACK_BUFFER_OVERRUN`, `0xC0000409`), traced to four named writer
defects A1–A4.

**Three of those are now fixed** (patches `0024`–`0026`, 2026-08-27, acceptance record
§10.4): A1 the corrupt hex, A4 the header padding, and A5 — a fifth
defect the corpus only exposed once A1 let a file load far enough to reach it,
`write_byte`/`write_word` emitting type tokens the reader rejects. The same
command over the same install now reports **24 of 28 measured, 0 crashed, 0
unreadable**, all 24 container-instrumented.

**That changes the coverage, not the claim.** The 20 ASCII worlds classify
`semantic-drift`, not `identical`, and no ASCII world has been through the
engine. What remains:

- **A6** — `physicsEnabled` dropped on every save, and **not an ASCII defect**:
  it is the packed `zCVob` writer (`VirtualObject.cc:251` gating bit 6 on a
  `rigid_body` only savegames fill), so the BinSafe path this plan's save
  pipeline uses has it too. It changes no retail byte today — 0
  `physicsEnabled` VOBs across 41,393 in the three measurable BinSafe worlds —
  which is why it went unseen. **The 43,341-of-43,469 figure that used to sit
  here was not A6**: it was A2's packed conversion, and it went with A2 (§16.9).
  (The older "396 of 400" was the harness's per-world finding cap read as a
  total; the report says when it caps now.)
- **A2 and A3 — closed 2026-08-28**, patches `0045`–`0047`. What replaced them
  on the ASCII path was float text precision, closed the same day by `0048`;
  what is left after that is two residuals worth 8 findings, §16.9.
- **`animMode` on 128 VOBs — diagnosed, and no patch is possible.** 130 retail
  `oCMobContainer` chests store a heap-pointer-shaped `visualAniMode` (Spacer
  serialising an uninitialised member; 128 of them `0x08A8B0E8`). ZenKit narrows
  it twice — uint32 to the `uint8_t` `AnimationType` on load
  (`VirtualObject.cc:159`, `VirtualObject.hh:67`), then to two bits by the
  packed writer (`:255`) — giving the reported `104 vs 0`. **The save pipeline
  here is unaffected**, the opposite of A6: a packed reader can only produce
  0–3 and the mask is the identity on those, measured as 0 findings across all
  four BinSafe worlds. The packed format has two bits for this field, so a
  byte-faithful fix would need `AnimationType` widened upstream *and* the
  unpacked writer, which `0045`–`0047` have now resurrected.

**This Phase 1a consequence was superseded on 2026-09-04:** ASCII received the
engine verdict required above and is accepted by normal save. The refusal now
applies only to unverified BINARY worlds.

Evidence, the named defects and the full corpus tables:
`zenkit-node/docs/engine-acceptance-2026-08-25.md` §10.2 and §10.4.

#### What the `*_Part_*` files actually are, and why we are downstream of them

Called out because "the parts are Spacer's source layers" above is true but
undersells the consequence. Measured in the retail G2 install:

| | |
|---|---|
| Every `*_Part_*.zen` carries a `MeshAndBsp` blob | 67–94% of the file — they are **compiled** sub-worlds, not raw geometry |
| The 4 blob-less `.zen` (`FireTree_*`, `ItLsTorchBurning`) | **uncompiled** ZENs: the VOB tree only, no terrain |
| 11 NewWorld part blobs sum to 85,134,700 B | vs. the whole `NewWorld.zen` blob's 69,146,243 B — **the whole is 23% smaller than the sum of its parts** |
| 25,236 VOBs across the 11 parts | vs. 23,288 in the compiled `NewWorld.zen` |

The community documentation explains all four rows. Parts exist because **the
`.3ds` format caps an object at 65,536 triangles** (GMC also advises keeping a
submesh under 50k for performance) — a modelling-format limit, not a ZenGin
one; the modern alternative is one world mesh internally split into submeshes,
which removes the need for parts entirely. Parts are joined by a **Spacer
macro that recompiles**, not by concatenation:

```
Load world oldworld\SURFACE.ZEN
Load world oldworld\OLDCAMP.ZEN
compile world outdoor
compile light high
```

which is why the merged blob is smaller than its inputs — a global re-BSP and a
global light bake. And VOBs live in the **source** layer: GMC states the part
ZENs "are filled with VOBs separately and the world is compiled as a final
step", which the 25,236 → 23,288 count corroborates.

**So our output is a leaf, not a source.** VOB edits this editor makes to a
compiled world sit downstream of that macro: re-running the merge rebuilds the
world from the parts and our work is gone. Two things make that acceptable
rather than fatal, and they should be stated to users rather than discovered:

1. Re-merging is explicitly a **one-time final step** — GMC warns it "will
   cause issues with culling and stop interiors from rendering" — so mods do
   not re-run it casually. Editing the compiled world *is* the normal VOB
   workflow, which is exactly the position this editor takes.
2. Terrain is out of reach regardless of the archiver. `compile world` and
   `compile light` are a mesh compiler, a BSP builder and a lightmap baker;
   ZenKit implements **none** of them and we are not writing them. So fixing
   the four ASCII defects would let us round-trip a part file and still not let
   us do anything useful with one. The ASCII series buys VOB editing in the
   source layer — nothing more.

**The world mesh itself is read and never written, by decision (#420).** It is
in the file, not a name in the VFS: `extractWorldMesh` hands out render-ready
buffers and `saveWorld` never writes into `MeshAndBsp`, so the mesh and its BSP
ride the load→save cycle untouched — part of why the save corpus holds. A mesh
swapped in from Blender would drag the BSP tree with it (the collision
structure, not only the visibility one, and its heuristics are undocumented —
brief §4 — so a home-grown compiler yields worlds that load and play wrong),
the portals (material names on polygons: `P:_…` / `P:…_`, `S:…`,
`GHOSTOCCLUDER`, so a mesh whose materials happen to start with `P:` invents
portals nobody wanted) and the light baked into the vertices; Spacer's own
route is the macro `Load world …` / `compile world outdoor` / `compile light
high`. That is plan §11's *no BSP compiler, no terrain sculpting* — a settled
scope call, not a gap. If it is ever picked up the shape
is a hand-off, never a writer of ours: export the mesh for Blender, take the
re-export back, drive the compile step; the honest feature there validates and
reports (plan §16.18), it does not own the mesh. The VOB-visual half is a
different question and it is §9, *"Replace mesh…"*; the world-mesh hand-off below is
that shape, built.

**Replacing the world's mesh is a guided hand-off to Spacer (#537, maintainer
2026-12-08).** No headless path compiles a world: GMBT's `spacer` verb only
launches `Spacer2.exe` with `-ini`, `-vdfs physicalfirst` and log flags, its
`compile` builds no BSP, and Spacer's world compile is a menu with no command
line. So the World bar's *Replace world mesh* (`WorldMeshHandoffDialog`) owns
the steps around the compile and lists the ones only Spacer can do:

1. **Check before anything is copied** (`checkWorldMeshExport`, zen-world
   `validate/worldMeshExport.ts`) — what fails silently once Spacer has
   compiled it: an object at the `.3DS` 16-bit cap (65,535 faces or
   vertices; exporters cut there rather than fail), a malformed portal
   material (`checkPortalMaterials`' malformed half only — sectors are made
   by the compile), and against the open world's bbox a re-export at another
   scale (outside ½–2× the diagonal) or moved off the origin (centre more
   than a quarter of the old diagonal away). Errors are shown, not enforced:
   *Import anyway* stays available, because a mod may mean a name this reads
   as malformed.
2. **Copy** the parts into the GMBT project's own last asset folder under
   `Meshes`, textures beside them under `Textures` — the #419 rule and the
   #419 planner (`planMeshImport`); main keeps the checked plan, so the
   renderer never names a path to write, and asks before an overwrite.
3. **`gmbt compile --full`**, the Assets panel's compile, so the parts are in
   `_work/Data/Meshes` where Spacer reads them.
4. **`gmbt spacer`**, detached, logged to `gmbt-spacer.log` in userData; a
   failed launch reaches the dialog.
5. The Spacer steps, in order: Save VOBs; Open MESH (Merge MESH for further
   parts); Merge ZEN with the saved VOBs, which brings the static lights back;
   Compile World, then Compile Light; Save ZEN over the open world.
6. **Reopen** the world, because compiling changes what the file holds.

The dialog will not start while the world has unsaved edits: Spacer starts
from the file on disk. Two things the hand-off does not cover: a world built
from part ZENs should have the part replaced and re-merged rather than the
compiled whole swapped (GMC), and on a single-mesh world the compiled
`zCVobLevelCompo` visuals should be cleared before saving. Neither has been
run against Spacer — plan §16.41 row 20.

**A light edit marks the bake stale** (decision 3). Spacer bakes static light
into the mesh and the editor cannot, so any edit that reaches a `zCVobLight`
— move, rotate, properties, add, delete (`opsTouchLights`, classified against
the index before the batch) — raises a dismissible notice that the game shows
the last bake until *Compile Light* runs again. Every light counts:
`zCVobLight.isStatic` is not in the index. The notice clears when a world
opens; light edits are not refused.

Still open, and not to be reasoned about: whether the merge macro *preserves*
VOBs already present on a compiled target or rebuilds the tree purely from the
loaded parts (GMC does not say, and the count above is consistent with either);
and whether "uncompiled ZEN" — a plausible future export path for exchanging
VOB sets — is always ASCII, which would put it behind A1–A4 too. Every sample
in the retail install is.

Sources: [GMC — Worlds](https://gothic-modding-community.github.io/gmc/zengin/worlds/),
[GMC — Spacer](https://gothic-modding-community.github.io/gmc/zengin/worlds/spacer/),
[GMC — Meshes](https://gothic-modding-community.github.io/gmc/zengin/meshes/).

**What this verdict does not cover.** T6.5 is the plan's *E-early* pass — "does
the engine accept it" — and only checklist row 1 (Spacer) has run. Rows 2–10
remain as **T10 / E-full**. Gothic 1 is not installed on the Phase 0 machine, so
G1 coverage is still open.

But their *purpose has changed*, and §5's original worry about collision no
longer applies to an untouched re-save. The concern was written on the
assumption that the re-save would differ from the original in ways a semantic
diff might wave through. It does not. Accounting for **every byte** of NewWorld
(`tools/bytediff.js`, coverage gap 0 — the whole file, not a sampled subset):

```
COVERAGE: 75387729 of 75387729 bytes accounted for, gap 0
identical event bytes: 74952502
hash table identical:  true (434980 B)
differing events: 4 — all zCVobLight.colorAniList
text header: date/user writer stamps only
```

The engine therefore reads **bit-identical mesh, BSP tree, and VOB tree** — the
inputs collision is computed from. Given a deterministic loader, identical input
bytes cannot produce different collision; there is nothing left for row 3 to
discover on an untouched re-save. Rows 2–9 are now an end-to-end smoke test
(they would catch a mistake in *which file got installed*, not a fidelity
defect), and even the four differing light entries were engine-tested in
isolation.

Where the checklist still earns its keep is **row 10 and Phase 1b**: worlds the
editor has actually changed. There, bytes legitimately differ, and collision
becomes a live question the moment anything the BSP indexes is touched — which
is precisely why Phase 1 never edits mesh or BSP.

---

## 6. Workspace layout and app integration

```
daedalus-dialog-suite/
├── zenkit-node/                 # NEW: N-API binding, vendored ZenKit submodule,
│                                #      zen-roundtrip corpus harness
├── zen-world/                   # NEW: pure TS domain — no React/MUI/Electron/native imports
│   ├── model/                   #   VOB-tree ops, command/inverse (undo) definitions,
│   │                            #   part-workspace model, project file schema
│   ├── waynet/                  #   graph model + validations (orphans, unreachable, dupes)
│   ├── analysis/                #   script↔world: spawn extraction, routine timeline,
│   │                            #   occupancy conflicts, WorldState context object
│   └── coords/                  #   THE single ZenGin↔Three.js conversion module
├── daedalus-parser/             # unchanged; zen-world consumes its semantic model
└── daedalus-dialog-editor/      # gains the "World" surface (lazy-loaded)
    ├── src/main/services/WorldService.ts     # owns the zenkit-node worker
    ├── src/main/workers/zenkit.worker.ts
    └── src/renderer/components/world/        # viewport, scene tree, property grid,
                                              # asset browser, time slider
```

### Decision: integrate into the existing app (not a third app)

**Recommendation: the level editor is a new top-level surface of
`daedalus-dialog-editor`**, not a separate Electron app.

For: the differentiator features are *joins* between scripts and world — one
process, one project model, one problems panel, one Monaco, one go-to
navigation. A second app would duplicate `ProjectService`, `FileService`,
settings, updater, packaging, and still need cross-app IPC for exactly the
features that make the project worth building. The quest editor sets the
in-app pattern: pure domain package, thin UI, one-way imports (UI → domain).

Against (and mitigations): app bloat and stability risk for existing dialog
users → the World surface is a lazily loaded route/chunk (CSP-compatible,
same discipline as the Monaco self-origin move); `zenkit-node` loads only
when a world project opens; all level-editor domain logic lives in
`zen-world`, so if packaging size, startup time, or stability regress, the
tripwire response is a mechanical split into a separate app shell — the
domain and binding packages move unchanged.

The same reasoning retired the one second surface that was built and
prototyped: a Blender add-on driving `zenkit-node` through a stdio-framed
`daedalus-blender-bridge`, with its Python package and its bridge tests
removed 2026-10-31. It solved asynchrony and fault isolation (`zenkit.worker`
still does), but it duplicated the VOB projection and the undo/selection model
in a second UI with no access to the project's scripts — the joins above are
the whole point. Its design record is gone with it; do not take the removal as
evidence that a Blender round-trip is impossible, only that it is not this
editor's job.

Naming note: settled 2026-09-12 — the app is **Dandelion**, which is what its
UI always said; `productName` and the packaged `.exe` now agree with it.

#### The Phase 1a panels, landed (2026-08-26)

The surface is **scene tree | viewport | properties**, with the left panel
tabbed between the scene and the mounted assets and the right panel following
it — a VOB's properties belong beside the tree, an asset's preview beside the
browser.

- **Scene tree.** The hierarchy is two columns of `vobIndex` (`parent`,
  `childIndex`), reconstructed in `zen-world/model`. Collapsed by default and
  virtualized: verified against retail NewWorld, 23,288 VOBs are **23 rows in
  the DOM**. A viewport pick returns a VOB index and nothing else, so the tree
  expands the ancestors it is hidden behind and scrolls to it.
- **Property grid.** Read-only, and it keeps two conventions the viewport does
  not get to change: positions stay in **ZenGin centimetres** (the single
  conversion is the mirrored root node, and it is one-way), and `flags` is shown
  as named bits. It also answers what the viewport cannot — why a VOB that
  exists is not drawn — for level compos, particle effects and decals, all three
  of which are measured correct behaviour rather than gaps.
- **Asset browser.** Over the *mounted VFS namespace*, not the filesystem:
  `openVfs` merges the retail VDFs and any mod sources into one namespace, later
  sources winning. It needed one new binding call, `vfsList`, which walks **one
  level** — a Gothic install is tens of thousands of entries — and answers null
  for a missing path and for a file alike, because both mean "nothing here to
  list". A texture previews as an image, because `decodeTexture` already returns
  RGBA8 and a canvas is the whole of the work; a mesh does not, and says so
  rather than showing an empty frame.
  Each entry also carries the **mounts that hold it**, as indices into the mount
  list the summary now returns, and the panel turns that into a source facet:
  narrow the listing to one mount, and see an entry a later mount overrides
  shaded rather than hidden. ZenKit records no provenance on a merged node — the
  loser of an override is simply gone from the tree — so the only way to answer
  it at all is to mount each source a second time into a `Vfs` of its own and
  keep it beside the merged one, which is what `openVfs` does. What it costs is
  in §9.

  **`vfsFind` is the one recursive walk there is, and it exists because the
  listing refuses to be one.** One level at a time is right for browsing and
  wrong for finding: the thing a modder knows about an asset is its name, and
  the thing they do not know is which of thousands of directories holds it — so
  a filter over the current directory made an asset that *is* mounted read as
  missing, which is exactly how the first outside user reported it (#241). The
  call takes a needle and a cap, walks the merged tree breadth-first and answers
  at most 500 hits, each carrying the directory it was found in and the same
  per-mount provenance a listing carries. Directories come first, as in a
  listing, and a truncated answer says so rather than pretending it saw
  everything. The browser's filter box *is* this call: hits from elsewhere name
  their directory on the row, and opening one goes to its own path rather than
  to the path being browsed.
  A hit is **named by its source** where that is one name — `.MRM`/`.MSH` as
  `.3DS`, `.MMB` as `.MMS`, `-C.TEX` as `.TGA` (#361): a retail install mounts
  only compiled files, while a VOB, Spacer and the catalogue all say `.3DS`, so
  a search answering `.MRM` read as "the tree is not there". `vfsResolve` maps
  the source name back, so it previews and places as the compiled one does. A
  typed source extension is dropped before the walk (`searchStem`); models keep
  their compiled name, since an `.MDL` comes from an `.ASC` or an `.MDS`. A
  directory listing still shows what is actually there.

  **Retail root measurement (Steam Gothic II, 2026-09-27):** `describe-vfs-root.js`
  mounted six retail VDFs and the three loose `_compiled` trees. The merged
  root has one folder (`_WORK/`) and 144 files; the namespace contains 9,020
  files in 13 directories over six levels. `GRASSGROUP` is present once under
  `_WORK/DATA/MESHES/_COMPILED`; `FENCE` is present eight times across compiled
  meshes and textures. The retail namespace is nested, so the report that the
  browser has no folders is not explained by a flat root or missing mounts.
  Browsing remains one level at a time; the existing row, Up, and breadcrumb
  navigation paths cover the hierarchy.

- **Waynet overlay.** `getWaynet` is to `normalizeWorld`'s waynet section what
  `vobIndex` is to the VOB dump: the dump sorts waypoints by name and sorts each
  edge pair because order is noise to a diff, while an overlay needs stored
  order and edges as **index pairs into it**. Verified against retail NewWorld:
  **2,959 waypoints, 3,402 edges, 0 dangling, 0 out-of-range indices**, and the
  two independent readers agree on the waypoint set, the edge set, the positions
  and the flags. It is fetched only when switched on, hangs under the same
  mirrored root as everything else — so its positions stay in ZenGin
  centimetres — and shares ONE position buffer between its points and its lines,
  because two buffers can drift apart and one cannot.

Two rules came out of building them, both from running against real data rather
than fixtures:

1. **Label an unnamed VOB by its visual, not its class.** NewWorld's 23,288 VOBs
   carry 2,654 distinct names, so falling back to the class made the tree a
   column of the word "zCVob". Name, else visual, with the class beside it.
2. **"Nothing here" and "not listed yet" are different states.** Collapsing them
   made every directory flash as empty on the way in, and made an empty state
   nobody could trust. Found by a sabotage that should have failed a test and
   did not — the test was passing on the first frame, before the listing had
   arrived at all.

---

## 7. Process & data-flow architecture

```
┌ renderer ──────────────────────────────────────────────┐
│ React UI (scene tree, props, panels)   Three.js viewport│
│   Zustand worldStore: VobIndex,          GPU buffers    │
│   selection, dirty part set              (transferables)│
└──────────────▲───────────────────────────▲─────────────┘
        IPC: index, props, ops      IPC: mesh/texture payloads
┌ main ────────┴───────────────────────────┴─────────────┐
│ WorldService — authoritative op log, save orchestration │
│   └─ zenkit.worker (forked child process)               │
│        └─ zenkit-node (N-API) — ZenKit world in memory  │
└─────────────────────────────────────────────────────────┘
```

- **The React state never holds the world.** The renderer store holds the
  lightweight `VobIndex`, selection, and dirty flags — the direct extension of
  the existing render-performance rule ("don't pass `semanticModel` into
  memoized components"). Mesh/texture payloads flow as transferable
  `ArrayBuffer`s straight into Three.js `BufferGeometry`/textures, bypassing
  React entirely.
- **All edits are ops** (`MoveVob`, `ReparentVob`, `SetVobProp`,
  `SetVobClassProp`, `AddVob`, `DeleteVob`, waynet edge ops …) defined in
  `zen-world` with inverses.
  Gizmo drags preview locally in the viewport; on commit the op goes to
  `WorldService`, applies to the authoritative native model, and lands in the
  history stack. Undo/redo replays inverse ops through the same path —
  multi-select batch edits are just op batches.
- **Navigation is Blender's, and the left mouse button is not part of it**
  (2026-08-27). Middle orbits, Shift+middle pans, Ctrl/Cmd+middle zooms; `.`
  frames the selection and `Home` frames the world. The default OrbitControls
  mapping orbits on the left button — the same drag that picks a VOB and the
  same one that places one — and a click that both selects and tumbles makes the
  viewport unusable for the thing it exists to do. Framing the selection is not
  a convenience either: the orbit pivot starts at the centre of a 600 m island,
  so without a way to move it every orbit up close swings the camera through
  half the world. Spacer's camera slots are `Ctrl+Shift+1..4` to store the
  pose — camera and pivot together, so a recalled view orbits about what it
  did — and `Ctrl+1..4` to recall; four per open world, not persisted
  (2026-09-02).
- **Alt+left is the middle button, for a trackpad** (2026-08-30). A trackpad
  has no middle button, so the whole of the bullet above was out of reach of
  one — two-finger scroll reached the wheel zoom and nothing else reached
  anything. Alt+drag orbits, Shift+Alt+drag pans, Ctrl/Cmd+Alt+drag zooms:
  Blender's own *Emulate 3 Button Mouse*, and Alt is what is free, since Shift,
  Ctrl and Cmd on the left button already mean "add to the selection". The
  mouse mapping is untouched. Two things follow from the button being shared
  and both live in `WorldViewport`: the left button is *lent* to OrbitControls
  for the length of the drag and taken back on pointerup, or every later click
  would tumble the world; and the drag ends in a `click` on the canvas where a
  real middle button ends in `auxclick`, so that click is swallowed rather than
  read as a pick — cleared by the next left press rather than only by the click
  it belongs to, because the nav press is `preventDefault`ed and a prevented
  pointerdown may suppress the click that would have cleared it. The gizmo is
  switched off for the drag too, or an Alt+drag begun on an axis would move the
  VOB as well as the camera.
- **Adding to a selection is Shift, Ctrl or Cmd, in both panels**
  (2026-08-28). Ctrl/Cmd was there from the start and Shift is the gesture a
  level editor is actually reached for with; it is free precisely because
  panning is on Shift+**middle** (the bullet above), so no left-button gesture
  was spoken for. One rule for the viewport pick and the scene-tree row, because
  the tree is the only way to reach a VOB the viewport cannot draw and the
  viewport the only way to reach one the tree has not been scrolled to.
- **The rotate gizmo is damped to a quarter of `TransformControls`' rate**
  (2026-08-28). Its own rate is `20 / <camera-to-pivot distance>` radians per
  unit of pointer travel — a turntable's, and in a 600 m world where the camera
  is metres from the barrel it is turning, a short flick spins the VOB through
  several turns. Nothing in the library takes a number for it: the rate is a
  local `const` in `pointerMove`, and the `rotationAngle` it produces is defined
  `configurable: false`, so it cannot be wrapped on the instance either. What is
  reachable is the pointer, and the angle is linear in the travel since the
  press — so `DampedTransformControls` scales that travel and the turn scales
  with it, *inside* the gizmo, which keeps the ring, the live preview and the
  committed op the same number. Deliberately not applied to translation (world
  units, already one-to-one with the cursor) and deliberately not applied to
  `__worldViewport.turnGizmo`, which stands in for this pointer maths rather
  than running it — so `verify-world-edit.js` still means the radians it says.
- **The translate gizmo's plane handles are mirrored into the camera's octant**
  (2026-09-04). Each plane square — XY, YZ, XZ — is drawn once, in the positive
  quadrant of the two axes it names, and `setupGizmo` bakes that offset into the
  geometry, so `handle.position` is the gizmo's origin and the square never
  moves. Orbit past it and the square is behind the VOB, on top of the axis
  lines: dragging a VOB in a plane becomes a hunt for a few pixels. The arrows
  have no such problem — each is drawn at both `+0.5` and `-0.5`.
  `DampedTransformControls` chains onto the gizmo's own `updateMatrixWorld` —
  there is no event for it, and anything earlier is undone by the layout it runs
  every frame — and negates the handle's scale on each axis the eye is negative
  along, mirroring rather than moving because the offset is in the geometry and
  there is no constant of the library's to reuse. A mirrored handle is still
  pickable: it is a closed box, so a flipped winding still gives a ray one front
  face against its `FrontSide` material. `gizmoPlaneFacing.test.ts` pins that
  and the octant, against a stand-in — `three/examples/jsm` is ESM and the Jest
  suite is not, which is why every gizmo spec here mocks the library. What no
  test here reaches is the drag itself: unwitnessed until somebody moves a VOB
  in a plane from the far side.
- **A structural edit must not move the camera.** The scene is rebuilt from the
  world after one, which is the same path an open takes and therefore re-framed
  the camera from the bbox — throwing away the view a placement was aimed from,
  which is the one view that shows whether it landed. The pose survives a
  rebuild of the same world, keyed on the bbox so opening a different one still
  frames it.
- **Save** writes only dirty parts (brief §4.2), atomic temp+rename per the
  existing save pipeline, with the stale-vertex-lighting and
  savegame-invalidation warnings (brief §7) surfaced at save time.
- **Coordinates:** authoritative data is always ZenGin-space (cm,
  ZenGin handedness). Conversion to Three.js space happens in exactly one
  module (`zen-world/coords/`), used at the render/gizmo boundary, with
  property-based round-trip tests. No scattered axis flips.
- **Triangle winding belongs to that same single boundary (measured
  2026-08-26).** `zenkit-node` emits indices in stored order and makes no
  winding claim. Measured across the retail corpus with
  `zenkit-node/scripts/check-visual-winding.js`, the geometric normal of a
  triangle in stored order, read right-handed, points *against* the normals
  ZenGin stored on its corners: 230,395 of 230,395 triangles over 1351 loose
  `.MRM` visuals, and 475,146 of 475,184 decidable NewWorld world-mesh
  triangles — two independent readers, one answer. So the flip is uniform and
  is `coords`' job, exactly like the axis convention; it is never a per-mesh
  or per-visual decision, and the spike must not sprinkle
  `side: DoubleSide` over the problem instead.
- **The mirror does not perform that flip — `threeIndexOrder` does (corrected
  2026-08-26, after a screenshot).** The first version of this bullet reasoned
  that `ROOT_MATRIX`'s negative determinant inverts the rasteriser's front/back
  test and therefore settles winding for free. True of raw WebGL, and wrong
  here: Three.js exists to hide that effect and cancels it per object
  (`three/build/three.cjs`, `renderBufferDirect`: `const frontFaceCW = (
  object.isMesh && object.matrixWorld.determinant() < 0 )`). The two rules
  cancel, so every one of those 230,395 triangles was drawn from the inside —
  the world's floor transparent from above, `NW_HARBOUR_CRATE_01` inside out.
  The fix reverses index order once at the same boundary; `side: BackSide`
  would have been the identical flip written as a lie about the material, and
  would have left `Raycaster` — which culls by local winding, with no
  determinant compensation — picking by the opposite convention from the one
  drawn. **No matrix avoids this:** a change of handedness has a negative
  determinant by definition. `zen-world/test/coords.test.ts` now models both
  rules together, because a test of either half alone endorses whatever the
  code does — which is exactly how the wrong conclusion passed CI.
- **Multi-ZEN workspace (Phase 3):** parts are a storage format, not a work
  model (brief §4.2) — `WorldService` holds N part handles, the viewport
  renders their union with correct world transforms, every VOB knows its
  part, and only dirty parts are rewritten.

#### The op path, landed — everything but the UI that produces one (2026-08-26)

The first thing in this project that writes. `MoveVob` runs end to end:
`zen-world/model/ops.ts` → `WorldService.applyOps` → `zenkit.worker` →
`setVobPosition`, with undo and redo, and `verify-world-pipeline.js` applies,
undoes and redoes one edit against retail NewWorld.

Only `MoveVob` existed when this was written; `RotateVob` has since landed
beside it (below). `setVobPosition` is the one mutation the **engine** has
accepted — the acceptance record's row 10 moved a VOB through it and the real
game loaded the result — and the rest of the list above (reparent, set-prop,
add, delete, waynet) arrives when the binding call for it does.

What the shape had to get right, none of it obvious from either side alone:

- **A VOB has two addresses.** The UI selects a flat index into `vobIndex`; the
  binding takes an index *path* down the children lists. The path is the chain
  of `childIndex` values, **not** of VOB indices, and on retail NewWorld VOB 85
  lives at `2/71`. `vobIndex` deliberately emits only the last segment and
  leaves the chain to the consumer, so this is `zen-world`'s job and an op
  carries both addresses, resolved when it was made.
- **An op carries `from` as well as `to`**, which is the whole of what makes
  undo work: `invertOp` is pure, the history holds ops and not snapshots, and
  undo goes to the worker as an ordinary `applyOps`. Undo replays a batch's
  inverses **back to front** — two ops on one VOB compose, and unwinding them
  front to back leaves it where the first op put it.
- **A batch is atomic.** It is also one undo entry, so a batch that half-applies
  leaves the world in a state no entry describes — `WorldService` records
  nothing for a refused batch, so whatever it did move would never come back.
  `commitOps` unwinds what it applied, which the op model makes free.
- **The history belongs to the world.** Opening another world empties both
  stacks: an op addresses a VOB by its path down *that* world's tree, and
  replayed against the next one it resolves to whatever sits at that path.
  Nothing is recorded until the worker confirms it, and the stacks move only
  after a replay is confirmed too.
- **A commit is one at a time, and the repeats are dropped** (2026-09-11).
  `WorldService` serialises edits on the main side; this is the renderer's half,
  and it is not the same guarantee. Every builder reads `from` out of the
  columnar projection, and that projection is only written when the round trip
  is back — so two commits overlapping is two ops built from the *same* `from`.
  A held arrow key moved the VOB one step and recorded N identical undo entries;
  the second click of a double-click Duplicate built its `AddVob` against a path
  the first had already taken, and the main process refused it with an internal
  message. `commitOps` now holds an in-flight flag and drops a commit that
  arrives while one is out, putting the screen back exactly as a refusal does
  but showing no banner: auto-repeat is not something the user did wrong. The
  alternative — queueing each press and re-building it against a fresh reader —
  was considered and not taken (maintainer, 2026-09-11): it lands every press, at
  the cost of turning every call site's op array into a closure.

**No fidelity claim had moved when this was written.** Nothing here touches the
writer: an op mutates the in-memory ZenKit world exactly as the engine-accepted
row-10 edit did, and `saveWorld` was untouched and still BinSafe-only. A
UI-edited world has since been saved and re-loaded (below) — one VOB differs, and
mesh, BSP and waynet are byte-for-byte the original's. The claim still waiting on
the *engine* is Gate 2's, rows 7–9 included.

#### The loop closed — a VOB is moved in the app (2026-08-26)

A translate gizmo, the projection following the edit, and Ctrl+Z/Ctrl+Y. The
whole path runs against retail NewWorld in the real Electron app:
`scripts/verify-world-edit.js` selects a placed VOB, drags it 500 cm on each
axis, and watches the property grid, the gizmo and the scene follow it there,
back through undo, forward through redo, and back again.

- **A VOB is an instance, not an `Object3D`**, so there is nothing for
  `TransformControls` to attach to. A proxy object hangs under the same mirrored
  root as everything else, which makes its local position ZenGin centimetres and
  needs no conversion of its own — the root stays the only one. The gizmo's own
  helper goes in the top-level scene instead, or it would be drawn through that
  same 0.01 scale and mirror.
- **A visual with several draw groups puts one VOB in several `InstancedMesh`es.**
  `WorldScene.moveVob` writes every one of them, or the VOB is drawn in two
  places at once — and recomputes the bounding sphere, because `InstancedMesh`
  culls by the sphere it was built with and a VOB dragged out of it vanishes at
  some camera angles and not others.
- **The drag previews locally and commits on release.** The world in the main
  process still has the VOB where it was until then; a refused op sends it back
  and says so in a warning that does not replace the surface, because the world
  is still open and still correct.
- **The projection is written in place.** An op lands in the index's own
  `ArrayBuffer` columns, so no cached reader is invalidated — which also means
  React sees nothing change, and what re-renders the panels is the World
  surface's `appliedOps` state. It is a *prop* on the scene tree for the same
  reason: the row is memoised and reads its label through the reader, the filter
  is memoised on the index, and the expansion set holds flat indices a renumber
  moves — none of which any identity React compares would report.
- **Ctrl+Z in the World view is the world's undo, not the dialog editor's.** The
  layout's shortcut is a *window* listener that only checks a file is open —
  which it is, since the World surface lives inside a project like every other
  view — so it was undoing dialog edits in a file the user could not see.

Two defects came out of driving it for real, and neither was visible from the
unit tests as they stood:

1. **`Ctrl+Shift+Z` never fired.** Holding Shift changes the letter itself: the
   key arrives as `'Z'`, and a comparison against `'z'` never matches. The Jest
   test agreed with the implementation because `fireEvent` let it fake
   `{ key: 'z', shiftKey: true }`, which no browser sends. (The same latent bug
   is still in the dialog editor's own shortcut in `MainLayout` — noted, not
   touched.)
2. **Two undos in flight took the same batch.** Every edit is an IPC round trip
   and the stacks move only once the worker answers, so overlapping replays both
   read the same top of the undo stack, both applied it, and one entry never
   came off. `WorldService` now serialises edits. This was found by *looking*
   after the driver flickered — the driver's own failure was a fixed 250 ms wait
   where a condition was needed, which is the mistake §3 already records for
   throwaway Playwright scripts, and it had been hiding the race behind its own
   latency.

One build consequence: `TransformControls` puts the three chunk at **545.5 kB**
against the CI guard's 550 kB. It fits, with 4.5 kB to spare — the next thing
added to that chunk trips the guard and the limit will have to be argued about
rather than nudged.

What is still **not** built: any op other than `MoveVob`, and save. No fidelity
claim has moved — `saveWorld` is untouched — and until a UI-edited world is
saved and re-run through the engine checklist, the check above cannot prove the
*native* VOB moved is the one the flat index named, because the position it
reads back comes from the projection.

#### Multi-select — one gizmo, one batch, one undo entry (2026-08-26)

The op path was built for this and needed nothing: a batch was already atomic in
`commitOps` and already one undo entry in `WorldService`. What was missing was
the UI, and one decision underneath it.

- **A drag of a selection is a delta, not a destination.** One gizmo moves N
  VOBs and they keep the spacing they had, so `translateVobs(reader, vobs,
  delta)` builds one `MoveVob` per VOB, each carrying **its own** origin. That
  is also what makes the undo right: the inverses replay back to front and put
  a selection that was never uniform back exactly where it was, rather than
  collapsing it onto the anchor. A destination-shaped API cannot express this
  and reads correct on a selection of one — which is every unit test that stubs
  the viewport out.
- **The delta is measured from where the gizmo was when the drag began**, and
  each VOB's start position is read once, at the press. Reading it per frame
  would compound: the preview writes the same instance matrices it would read
  back.
- **The gizmo anchors on the last selected VOB that is actually drawn**
  (`WorldScene.anchorOf`). Last, because that is the one just clicked; *drawn*,
  because a selection may hold a decal or a sound VOB, and anchoring on one of
  those would detach the gizmo from a selection full of drawable VOBs. Those
  VOBs are still in the batch — the op is built from the index, which knows
  where they are; only the preview needs an instance.
- **`translateVobs` refuses the whole batch if one VOB is not in the index**
  rather than skipping it, which is the half-applied state `commitOps` exists
  to prevent, reached before the binding is ever asked.
- **A gizmo click that moves nothing is not an edit.** With one VOB that was a
  no-op op; with fifty selected it is fifty ops on the undo stack for a batch
  that undoes nothing.
- **The modifier is read before the pick's `await`.** The prop pick is
  asynchronous now (§3), and a modifier released during the readback would turn
  an additive click into a plain one — which empties the selection being
  built.
- The selection is one ordered list in `worldStore`, without duplicates: a
  repeat would put two ops on one VOB in a batch meant to hold one each. The
  property grid describes the last VOB and says how many are going with it,
  because a VOB out of view is not visible in the viewport either.

**Verified in the real app**, which is the only place any of the gizmo half is
reachable — `scripts/verify-world-edit.js` now selects two drawn VOBs on retail
NewWorld, Ctrl+clicks the second, drags both 500 cm on each axis and checks each
one's position in **both** projections (the property grid reads the index, the
gizmo reads the scene), then puts both back with a single Ctrl+Z. Sabotaged by
making the drag a destination again: the two VOBs collapse onto one point and
the script fails.

#### The translate gizmo stands on the VOB's own axes (2026-11-03; #414)

A VOB turned on a table has to still move along the table's edges, and a
world-aligned gizmo cannot do that — the report is Flo's, against Spacer's
behaviour ("der Pivot, die Drehachsen, mit dem Modell mitdrehen"). **Both sets
of handles now carry the anchor VOB's own rotation, and local is the default**:
the arrows stand on its axes and the rings turn with it. A selection still
leaves as *one shared delta* about the anchor's axes, which is the semantic
`rotateVobs` has (§16.4) — rings that each followed their own VOB would have to
pick one of them. In a selection the axes are the last picked VOB's, as every
other row of the property grid describes the last one. A VOB the scene draws no
orientation for — a sound, a decal — has none to give, and the gizmo falls back
to the world's.

Two pieces, and neither is visible in this repo's own source:

- **The proxy's quaternion is the stored rotation verbatim** (`localGizmoFrame`
  in `renderer/world/GizmoController.ts`), *not* conjugated by
  `mirrorRotation` the way a turn is. The handle frame is read back through
  `Matrix4.decompose`, which answers the mirrored root's negative determinant
  by negating `scale.x` and folding the flip out of the rotation; carrying the
  rotation unchanged is what survives that and puts the handles on the VOB's
  axes.
- **The library's local travel has to be corrected** (`localDragFix`):
  `TransformControls` lays its handles out from the *decomposed world* rotation
  but turns the pointer travel by the object's own quaternion, and under the
  mirrored root the two disagree by `A F A⁻¹ F`, F being the X mirror.
  Uncorrected, a VOB turned a quarter about Y drags the wrong way along two of
  its three handles — the fix's test reproduces the library's arithmetic and
  counts them. The correction is applied to the travel before the snap and the
  preview, so there is still one number on the proxy for everything to read.

**The snap step is measured along those axes too** (`snapAlongAnchor`), because
a step is a distance along the handle that was dragged; quantising the world
components of a diagonal travel would move the VOB off the edge it snapped to.
A VOB at `IDENTITY` has a world frame here, so an untouched world drags and
snaps byte-identically and the existing harness scripts did not move.

**A turn takes the same frame, and one more conjugation.** The rings are drawn
from the anchor's rotation, and the delta a drag leaves as is the proxy's own
turn conjugated out of that frame and back across the mirror — `C Q C⁻¹` with
`C = A F A⁻¹` (`turnReflection`), which is the world branch's `mirrorRotation`
when `A` is the identity. That conjugation is a reflection, so it squares to
the identity: `turnBy`, the harness's "turn about this ZenGin axis", reads the
same function backwards rather than deriving it again, and the e2e scripts'
turns mean what they say in either space. The turn's *visible* criterion is the
one that was tested: the VOB turns on screen about the axis the ring is drawn
on, by the angle dragged.

**A space switch sits beside the mode toggle, and local is its default** — the
maintainer's call: the report's complaint is world axes, so local is what the
gizmo starts on, and world stays one click away for lining something up with
the map. It applies to both modes; a turn's shared delta is unchanged by it.
The switch is component state in `WorldSurface` beside the gizmo mode: it
changes how an edit is made, produces no op of its own and is not part of the
world.

#### Save, from the UI — and the question the projection could never answer (2026-08-26)

`saveWorld` is reachable from the app: a **Save world…** button, the two
warnings §7 requires shown *before* the file dialog rather than after the write,
a main-process save dialog, and `WorldService.saveWorld` serialised with the
edits so a save can never write a world in the middle of a batch.

Three decisions are worth keeping:

- **The target is always chosen in a dialog, and the suggested name is never the
  file the world was opened from** (`NewWorld.zen` → `NewWorld.edited.zen`).
  The worlds this app opens are retail game files. Overwriting one stays
  reachable — the OS dialog asks — but it has to be asked for, and the renderer
  never names its own target: **`world:save` writes only to a path
  `world:saveDialog` handed back**, and refuses anything else before it reaches
  the whitelist at all.
  The whitelist cannot express that rule and was never enough for it (fixed 2026-09-04;
  `docs/plans/level-editor-review-2026-09-04.md`, its section 2.1): the opened world is legitimately *readable*, so any
  grant that lets the worker load it also lets a `saveWorld` call name it — and
  until then those grants were `path.dirname(...)`, recursively, which for a
  world listed out of an install is the whole of `_work/Data/Worlds`. The world
  dialogs and the world list now grant the **exact file plus its
  `.folders.json` sidecar** (`allowWorldFile`), as the script dialogs always
  did.
- **The warnings are about whether to save at all**, so they come first: the
  lighting a world was compiled with is not re-baked by an edit (only Spacer's
  `compile light` does that, and re-running it rebuilds the world from its
  parts), and a savegame carries its own copy of the VOB tree.
- **The binding's refusal is passed through verbatim.** "Only the binsafe writer
  path is verified" is the one sentence a user can act on, and replacing it with
  a generic failure hides it.

**And it closes the question every check before it had to leave open.** Until
now every witness in `verify-world-edit.js` was a *projection* — the property
grid reads the renderer's index, the gizmo reads the scene — and neither could
prove the VOB the **native** world moved is the one the flat index named. A VOB
has two addresses and on a depth-first-enumerated retail world they agree often
enough that the wrong one passes. The driver now saves the edited world to a
temp file, re-loads it **in its own process through the binding**, with nothing
of the app's in the path, and compares the dump against a fresh load of the
original:

```
Saved and re-loaded    VOB 0 is at 31413, 5299, -14341 in the file
  VOBs differing       1 of 23,288 — mesh, bsp and waynet identical
```

**Exactly one VOB differs, and it is the edited one.** That is the semantic-diff
half of Gate 2 answered for a world edited through the real UI.

**It is not a Gate 2 pass.** Whether the *engine* accepts a UI-edited world is
decided by the engine, and no engine run covers one — nor a rotated VOB, nor the
refitted bounding box. Rows 7–9 of the acceptance checklist regain their full
force there and must actually run, which needs a person at the keyboard.

> **Superseded 2026-08-27 — Gate 2 has since run and passed.** `03-ui-edited.zen`
> carried exactly this: a UI-edited world including a turned table and a retail
> VOB whose bounding box the app re-fitted on rotation, and it loaded clean in
> both Spacer2 and Gothic2. The paragraph above stands as the state at the time
> of writing. What is *still* uncovered is narrower and is listed in the
> acceptance record's "Not run and not claimed here either": `DeleteVob`,
> `MoveWaypoint`, `SetVobClassProp` and `RenameWaypoint` all shipped after that
> candidate was built.

#### The turn gizmo — the second op, and the first that rewrites a bbox (2026-08-26)

`RotateVob` runs end to end on the same path `MoveVob` does: `zen-world`'s
`rotateVobs` → `WorldService.applyOps` → the worker → **`setVobRotation`**, a new
binding call, with undo and redo, and `verify-world-edit.js` turns a VOB in the
real app on retail NewWorld.

What made it more than "the same again with a different verb":

- **It rewrites the bounding box, and the box is refitted from the *visual*, not
  from the box that is already there.** The engine culls by that box and an
  axis-aligned box does not rotate into an axis-aligned box. Re-fitting the
  stored box would grow it on every turn and never shrink back, so an undo would
  not restore it and the op would stop being invertible. The measurement below
  is what says refitting from the visual is right: a stored box *is* the tight
  world AABB of the VOB's own visual placed by its own transform.
- **So the op carries a box for each pose**, and `invertOp` swaps both pairs.
  Swapping only the matrix is half an inverse: the VOB goes back and stays
  culled by a box fitted to a pose it no longer holds.
- **`zen-world/scene` now emits each visual's own bounds** with the geometry —
  six numbers next to buffers that are already crossing — so the renderer can
  build an op without a round trip, and a VOB with no instance correctly has
  none.
- **`setVobRotation` takes the box rather than deriving one.** The binding would
  have to load the visual to derive it, which means the asset layer inside a
  mutation; the box is a pure function of (visual, rotation, position) and the
  caller that already owns the asset layer computes it.
- **The matrix is row-major everywhere** — `vobIndex` emits it, `normalizeWorld`
  dumps it, the op carries it, `setVobRotation` takes it — and the binding
  transposes once, into `zenkit::Mat3`'s columns. A transpose is invisible on
  identity and on every symmetric matrix, which is why the fixtures are
  deliberately neither.
- **A selection turns about each VOB's own origin**, not about the selection's
  pivot: turning about a pivot moves the VOBs as well as turning them, which is
  a different feature. The delta composes **on the left**, so
  differently-oriented VOBs all turn the same way on screen.
- **A selected VOB's subtree comes along** (#292). ZenGin positions are
  world-space, so a parent moved alone left its children standing. Every
  transform of a selection — the gizmo's drag and turn, the nudge, a typed
  position or rotation, drop to ground, align to normal — goes through the
  subtree counterpart in `zen-world/src/model/subtreeTransforms.ts`: a
  descendant moves by the same delta, or turns by the same delta *and* swings
  round its selected ancestor's origin, which is a `RotateVob` then a
  `MoveVob` for it in the same batch (the move carries the box the turn
  refitted). A child selected with its parent moves once, and the gizmo's
  preview drives the same members the ops are built from.
- **1 and 2 switch the gizmo**, as the Spacer binds them (#387) — bare keys
  (by `key` or `code`, so AZERTY works) on a window listener, so they step
  aside for anything that takes typing. W and E were, until W became a nudge
  and E became a yaw key (#404). Ctrl+digit stays the camera slots.
- **Ground placement has two explicit modes** (#372). Rest on ground (`G`)
  puts the rotated visual's world-space bounding-box minimum Y at each VOB's
  downward raycast hit; Into ground (`Shift+G`) puts the pivot at the hit for
  foliage that should be rooted in the terrain. Both carry descendants by the
  root's delta. Scatter uses Rest by default and exposes the same choice while
  the brush is active. When a visual has no resolved bounds, Rest uses the
  pivot rather than guessing a base.

**The engine has not accepted a rotated VOB.** The acceptance record's row 10
covered a moved VOB and an inserted item; a rotation, and the refitted box in
particular, is exactly what Gate 2 has to answer — including the 30 measured
VOBs whose stored box is bigger than their bind-pose mesh.

Two fixtures were too special to catch a real defect first time, and both were
found by sabotage rather than by reading:

- a quarter turn about an axis maps a box's min corner to the min corner, so
  fitting the box from **two** corners instead of eight passed; and with bounds
  symmetric about that axis the matrix is its own transpose, so reading it
  column-major passed too. A 45° turn with asymmetric bounds is neither.
- two turns about the **same** axis commute, so composing the delta on the wrong
  side passed. The fixture now turns about a different axis than the VOB's own.

#### The property editor — the first edit the viewport cannot show (2026-08-26)

`SetVobProp` runs the same path the two gizmos do — `zen-world`'s `setVobProp` /
`setVobProps` → `WorldService.applyOps` → the worker → **`setVobProp`**, a new
binding call — and the property grid writes: the name, the six flags, and the
visual. `verify-world-edit.js` renames a VOB in the real app on retail NewWorld,
toggles a flag, undoes each separately, and reads the new name back **out of the
saved file**.

What separates it from a move and a turn, and decides most of its shape:
**every field it writes is invisible in the viewport.** A VOB moved by the wrong
op is on screen. A VOB renamed by the wrong op is not, and neither is an inverse
that restores the wrong set of fields — until somebody presses Ctrl+Z.

- **An op carries exactly the keys it sets, on both sides.** `from` is read out
  of the index for precisely the keys `to` names. Carrying every property the
  VOB has gives an inverse that undoes edits the op never made; carrying fewer
  leaves one unrestored. The grid therefore posts **only the field that
  changed**, and an edit that changes nothing is not sent at all — the rule the
  gizmo already had, and with a selection it is the difference between one undo
  entry and fifty.
- **A visual is renamed, never re-typed.** A visual is its own object frame in
  the archive with its own class, and the class is **not** implied by the file
  name. Measured across the three retail worlds, and re-measurable —
  `zenkit-node/scripts/check-visual-types.js` is the script, its tabulation is
  pinned by `test/visualTypes.test.js`, and it reproduces every number below:

  | extension | type | | |
  |---|---|---|---|
  | `.3DS` | `MULTI_RESOLUTION_MESH` ×20,716 | `MESH` ×31 | **ambiguous** |
  | `.TGA` | `DECAL` ×1,932 | | |
  | `.PFX` | `PARTICLE_EFFECT` ×1,391 | | |
  | `.ASC` / `.MDS` | `MODEL` ×914 / ×502 | | |
  | `.MMS` | `MORPH_MESH` ×158 | | |
  | *(none)* | `UNKNOWN` ×15,749 | | |

  Those 31 `.3DS` VOBs carrying a `zCMesh` are the whole argument: a rule that
  derived the class from the extension writes the wrong object frame for them
  and nothing downstream reports it. So the object found on the VOB is kept and
  only its name changes. A VOB whose visual is `UNKNOWN` has none to rename —
  and that is not an edge case, it is **15,749 of the 41,393**, which is what
  "this VOB has no visual" actually looks like on disk (no retail VOB has a null
  visual pointer at all) — **38.0 %** of the corpus. The binding refuses it and
  the grid disables the field rather than offering an edit that would be
  refused at the bottom of the stack.
- **Only a visual swap can move the box, and its two sides are different
  visuals** — not one visual under two transforms, which is what a rotation has.
  So the op carries a box for each and `invertOp` swaps both, and the *new*
  visual's bounds are the one thing in the system that has to be **asked for**:
  every other op refits from bounds that crossed with the geometry, and a visual
  the world does not currently use has no instance and no payload.
  `zen-world`'s `visualBounds` computes them through `mergeChunks` and the same
  `groupBounds` the scene uses, so a swapped visual's box is the box the scene
  would have given it by construction rather than by two implementations
  agreeing.
- **The viewport follows a visual swap through the placements, not the op.** A
  move rewrites an instance matrix; a swapped visual is a different mesh in a
  different `InstancedMesh` that may not exist yet. The surface re-requests the
  instanced visuals as a structural op does (below), and the VOB leaves one
  visual's meshes for the other's — with geometry only if the scene did not
  draw the new visual already.

**One defect, and only the real app could show it.** The grid's fields are
uncontrolled inputs keyed on the VOB, which is right for a selection change — a
half-typed name must not follow the selection to the next VOB. It is not enough
for a change of *value*: an undo changed the name in the world and the panel went
on showing the old one, then would have written it back on the next blur. Every
Jest fixture moved the selection and none changed the value, so all of them
passed. The key is on the VOB **and** the value now, and the test that was
missing is the one that changes the value under a fixed selection.

Eleven sabotages this session across the binding, the op model and the grid, all
caught — writing the flag word wholesale (which passes on any props object that
sets all six), a batch sharing one `from`, a half inverse that leaves the box
behind, deriving the visual's class from its extension, and ignoring an unknown
key rather than refusing it. Two of them were reported as *surviving* first, by a
harness that grepped for the test runner's pass/fail glyphs: PowerShell 5.1 reads
a UTF-8 scratchpad script as ANSI, and jest wraps those glyphs in ANSI colour
codes. **A sabotage run that reports every sabotage as surviving is a broken
harness, not a broken test suite** — count the runner's own summary.

Still not built: `ReparentVob`, `AddVob`, `DeleteVob`. And **no engine verdict
covers a renamed VOB, a swapped visual or a changed flag** — like the rotation
before it, that is Gate 2's business.

#### Placing a VOB — and the renumbering that decides what add, delete and reparent can be (2026-08-26)

`AddVob` runs the same path the other three ops do — `zen-world`'s `addVob` →
`WorldService.applyOps` → the worker → **`insertVob`** — and the surface places
one at the last point clicked on the terrain. `verify-world-edit.js` places a
VOB in the real app on retail NewWorld, watches the scene tree go from 23,288 to
23,289, and undoes it.

**One fact about the enumeration decides the shape of this op and of the three
that are still missing.** A VOB's flat index is its position in a depth-first
traversal. Every op in the history carries one of those numbers, and an index
path built from it. So a VOB inserted anywhere *except* the very end is
enumerated before VOBs that already exist and renumbers every one of them —
which silently re-points every op on the undo stack at a different VOB.

Appending a **root** is the one position that shifts nothing: it is enumerated
last and takes the index one past the end. That is why `insertVob` takes no
parent at all, rather than taking one and hoping. `commitOps` still checks the
path the insert actually landed at, because a world whose roots have changed
since the op was made would put it somewhere else — and the op's own inverse
would then delete somebody else.

The consequences worth keeping:

- **A null side means "not in the world".** `AddVob` carries `from: null` and
  `to: spec`, so `invertOp` turns an add into a delete by swapping the two sides
  exactly as it does for a move. There is no separate delete op and no special
  case.
- **An added VOB is invertible because the call that made it describes it
  completely.** Undo deletes it, redo makes it again from the same spec, and
  nothing is snapshotted beside the history. That is emphatically **not** true of
  an arbitrary retail VOB — an `oCMobInter` carries per-class properties,
  children, an AI and an event manager that no op describes. *(That is why
  deleting one is `DeleteVob` rather than this shape with a null `to`. It landed
  on 2026-08-27 with no inverse and gained one on 2026-09-14, by having the
  binding retain the subtree rather than describe it — "The delete, and the
  restore that inverts it" below.)*
- **The projection cannot follow it.** The columnar index cannot grow, so
  `applyOps` refuses a structural op *by name* rather than skipping it, and the
  index is re-read whole (`refreshIndex` — from the world the worker already
  holds, since re-opening would re-load from disk and discard every edit). The
  batch re-reads it before answering, so `visuals` never places a VOB the op
  failed to move; that read is what `refreshIndex` hands the renderer, and a
  second read there was a whole second enumeration of the world per add or
  delete (fixed 2026-10-31). The path the worker reports with it follows a
  **Save As** — the open world is the file that was written, and the renderer
  keys the VOB folders sidecar and the `STARTUP_` function name off it.
- **The scene follows it in place (2026-10-08).** It used to be rebuilt from a
  whole new instanced payload, because an instance cannot be appended to an
  allocated `InstancedMesh`. That cost, per placement on NewWorld, the worker
  re-extracting all 379 visuals (70 ms warm) and shipping 6.1 MB of geometry
  that had not changed, then every mesh, the picker, the markers and the spawn
  overlay rebuilt — the last re-fetching every NPC body. Now the worker keeps
  its merged visuals per VFS (`VisualCache`), the renderer names the visuals it
  draws (`getWorldVisuals(have)`), and those come back as placements only
  (`groups: []`): 8 ms and no geometry. `WorldScene.updateInstancedVisuals`
  writes them into the meshes it has; a visual that outgrows its meshes gets
  new ones over the same vertex attributes with half again as much room, so a
  run of placements of one asset re-allocates a handful of times; one with no
  VOB left is kept at no instances. The viewport mounts once per world, so a
  payload after the first is never asked to build a scene by itself. The
  renderer half was not measured here — no GPU timing in this session.
- **`insertVob` derives the visual's class from the extension, which is exactly
  what `setVobProp` refuses to do.** Renaming an existing visual has a fact to
  preserve — `.3DS` is `zCProgMeshProto` 20,716 times and `zCMesh` 31 times —
  and authoring a new one has none, so the measured majority is the only
  defensible choice. A `.TGA` is refused: a `zCDecal` carries dimension, offset,
  alpha function and weight that this call does not take.
- **A placed VOB goes at the terrain point, unrotated, with a box fitted from its
  visual.** The point because it is the one position the user actually chose;
  unrotated because inventing an orientation from a surface normal is a feature
  with its own decisions; and the box because the engine culls by it and the
  binding's fallback is a 10 cm cube that would cull a house.

**Two defects, both found by thinking about how the driver would exercise this
rather than by a failing test.** `deleteVob` must *erase* the slot rather than
blank it — `CollectVobs` and `CountVobs` both skip a null child, so a delete that
left a hole reads identical in the dump, the VOB count, the mesh, the BSP and the
waynet, and only hands the writer a gap. And **undo does not go through
`commitOps`**: the op log lives in the main process, so the keyboard handler asks
it what it undid and applies that — without the same refresh, an undone
placement leaves the renderer holding a VOB the world no longer has.

Eleven sabotages across the binding and the op, all caught. Still missing, and
all three waiting on the same answer: placing a VOB **under a parent**,
`ReparentVob`, and deleting an arbitrary VOB. And no engine verdict covers a
world with a VOB added to it. *(The answer landed on 2026-08-27 — see "The
renumbering answer" below. It is the history's LIFO discipline, not a property
of the ops. `ReparentVob` landed with it, placing under a parent on 2026-08-28,
and the general delete on 2026-08-27 — the objection against it was never
renumbering.)*

#### Two defects the viewport shipped with, and the shape they share (2026-08-26/27)

Both were live from the day the viewport was built, both were green in CI
throughout, and both come from the same mistake about the same matrix.

**The world was drawn inside-out.** Every floor was transparent from above,
every roof visible from underneath, every VOB turned inside out — all 230,395
measured triangles, uniformly. Recorded in full in the winding bullet in §7; the
short form is that a negative determinant *does* invert the rasteriser's
front/back test, and Three.js exists to hide exactly that, so it inverts it
straight back. The two cancel.

**The rotate gizmo turned VOBs the wrong way.** `Matrix4.decompose` answers a
negative determinant by negating `scale.x`, so `ROOT_MATRIX` decomposes to a
scale of (-0.01, 0.01, 0.01) and a rotation of **identity** — the mirror is
absorbed into the scale and never reaches the quaternion.
`TransformControls` builds its parent-inverse from that decomposition, so a
world-space drag was applied to the proxy's local quaternion unconjugated: the
VOB turned by `R` where it should have turned by `M⁻¹RM`. Conjugating by
diag(-1, 1, 1) maps a rotation about (x, y, z) to one about (x, -y, -z), so **X
was correct and Y and Z were reversed** — and yaw is the one anybody tests.
`coords`' `mirrorRotation` is that conjugation; it is an involution, so one
function converts both ways and cannot be applied backwards.

**Positions were never affected, and the reason is worth keeping.**
`TransformControls` divides its offset by the same `_parentScale` the
decomposition produced, so the negative x comes back. A translation survives a
mirror that a rotation cannot, because the scale still carries it and the
quaternion does not. "It works for moves" was never evidence about turns.

**What the two share is the failure of the tests, not of the code.** Both were
protected by an assertion that re-states the implementation: `coords.test.ts`
asserted the determinant was negative — true, and silent about whether that
achieved anything — and `verify-world-edit.js` drives rotation through
`turnGizmo`, which sets the proxy's *local* quaternion and so bypasses precisely
the world-space maths that inverted it, checking the result against an
expectation computed the way the app computes it. It passes identically before
and after the fix. **When a rule has two halves that can cancel — a mirror, and
a library's compensation for mirrors — a test of either half endorses whatever
the code does.** Both suites now model both halves, and the rendering one states
the requirement in terms anyone can check: turn a point in ZenGin and convert
it, or convert it and turn it on screen, and it must land in the same place.

The other lesson is cheaper: **the screenshot is a test.** The winding defect
was visible the instant anyone looked at the viewport, and it survived a full
green suite for the whole of Phase 1a.

#### The renumbering answer, and `ReparentVob` on top of it (2026-08-27)

Three ops were held back by one question — placing a VOB under a parent,
`ReparentVob`, and deleting an arbitrary VOB — because a VOB inserted or moved
anywhere but the end of the roots renumbers every VOB after it, and every op in
the history carries one of those numbers and a path built from it.

**The answer was already in the code, and it is a property of the history rather
than of the ops.** `WorldService.applyOps` clears the redo stack on every new
edit, and undo and redo move whole batches between two stacks through one
serialised queue. So a recorded op is only ever applied to a world in **exactly
the enumeration it was recorded against**: new edits destroy the redo stack that
would otherwise hold ops from a different one, and LIFO replay unwinds
enumerations in the order they were created. Renumbering cannot reach the
history at all.

What renumbering *does* reach is two things, and both are handled where they
belong:

- **The renderer's projection**, which is columnar and cannot grow or reorder —
  re-read whole, exactly as an add re-reads it. `isStructuralOp` is the name of
  that, and it now covers `ReparentVob` too.
- **Other ops in the same batch**, whose paths were resolved before the batch
  ran. That is a real hole and `commitOps` now refuses it: a reparent must be
  the only op in its batch. **Not** the same rule as "structural", and the
  distinction is the point — appending a root renumbers nothing, so an add
  legitimately shares a batch, and a guard written against `isStructuralOp`
  would have broken the batches it already appears in. `renumbersPaths` is the
  narrower predicate.

  **The exception is a batch of reparents alone (#293)** — a selection moved
  under one VOB in one gesture, from the scene tree's multi-row drag or the
  context menu's "Make the other N VOBs children of this one". `reparentVobs`
  builds it as a *chain*: it simulates the tree and resolves each op against
  the world the ones before it leave, so every op is exactly what
  `reparentVob` would build against the world it is applied to (the
  destination's own path moves as VOBs ahead of it leave its list). Undo walks
  the same worlds back to front. Nothing in a path can prove it was resolved
  that way, so the landing check stands behind it, and `commitOps`' unwind of
  a refused chain goes through `invertOp` — a raw swap of `from` and `to`
  names the old parent where it was, not where the move left it, which a lone
  reparent never had to unwind. `landedPaths` says where the run stands once
  the whole chain has landed, which is what the surface reselects by.

`reparentVob(handle, fromPath, parentPath | null, slot)` takes a **slot** rather
than appending, because that is what makes it invertible: putting a VOB back at
the end of the list it came from is a different world from the one it left. Two
consequences fall out of the move having two ends:

- **The removal vacates a slot before the insert happens**, so a destination
  numbered after the source in the same list has already shifted down one. Both
  sides make that adjustment — the binding to find the list, the op to predict
  the path its own inverse will address — and `commitOps` checks the two agree,
  the same guard an insert already had. The duplication is deliberate; the
  disagreement is the signal that the world moved under the op.
- **A VOB moved into its own descendant is unreachable from the roots**, so it
  is not enumerated, not counted and not written — it disappears at the next
  save rather than being misplaced. Refused in the binding and again in the op
  factory, so the UI never offers it.

Three sabotages, all caught, and one of them was found by asking which branch no
test reached: the index adjustment was covered by nothing until a test moved a
VOB into a *later sibling* of itself, which is the only shape that exercises it.

Still missing: **deleting an arbitrary retail VOB** — which is not blocked by
renumbering at all but by invertibility: an `oCMobInter` carries per-class
properties, children, an AI and an event manager that no op describes, so undo
cannot rebuild one *from an op*. *(Placing a VOB under a parent and the
between-rows drop both landed on 2026-08-28 — below. **The invertibility
objection was withdrawn on 2026-08-27 — §15**, and the delete landed the same
day with a history barrier in place of an inverse. It has a real inverse since
2026-09-14, and the snapshot this paragraph expected to need turned out to be
unnecessary: the binding retains the subtree's pointer instead of describing it
— below.)*

#### The reparent that never reached the binding, and the parent an insert can now take (2026-08-28)

**`ReparentVob` was refused at the IPC boundary for as long as it existed.**
`assertApplyOpsRequest` checks an op's kind against a list, and the list was
never extended — so every drag-and-drop reparent in the running app came back
as `Invalid op: unknown op ReparentVob`, was caught by `commitOps` and shown as
an edit error. Three suites cover that gesture and all three were green,
because **every one of them mocks `applyWorldOps`**: the renderer test stubs the
IPC, the op test injects a fake binding, and the binding test calls C++ directly.
Nothing owned the seam between them. It is the same shape as the winding defect
— each half correct, the join untested — and the fix is the same shape too: the
validator now has a `ReparentVob` branch, and `ipcValidation.test.ts` has the
cases that would have caught it.

The op is also the first with **no top-level `path`**: a move has two ends and
carries one on each side, so the branch has to run *before* the loop's `op.path`
check rather than after it. A validator written around a field every op used to
have is what refused the first op that did not.

**`insertVob` now takes a parent**, `insertVob(handle, parentPath | null, opts)`
— the shape `insertItemVob` already had. A null parent renumbers nothing and a
parent renumbers, and the whole design is that one sentence: appended to the
roots a VOB is enumerated last, appended under a parent it is enumerated as soon
as that parent's subtree ends and every VOB after it moves up one. The safety
argument is the history's LIFO discipline, exactly as it is for a reparent; the
op-level guard is the narrower `renumbersPaths`, which is now `ReparentVob ||
(AddVob && parentPath !== null)` rather than a test of the op's name. **An
appended root still shares a batch**, which is the distinction that predicate was
introduced to keep.

It **appends rather than taking a slot**, which is the one place it deliberately
differs from `reparentVob`. A reparent has to be able to put a VOB back exactly
where it came from, so it needs a slot to be invertible; an insert's inverse is a
delete of the VOB it just made, and the end of a list is where a delete leaves no
hole to reason about.

`AddVob.vob` — the flat index — is computed for the parented case by walking
forward past the parent's whole subtree. That is sound **because the enumeration
is strictly pre-order**: `CollectVobs` and the columnar builder are the same
traversal, so a subtree is a contiguous run of indices. The branch that climbs
more than one link was reached by nothing until a test used a *grandchild*, which
is the only shape that exercises it — the same gap `reparentVob`'s index
adjustment had.

**The gesture is two clicks and a checkbox, and it works because a terrain point
survives a click in the scene tree.** Only a viewport pick replaces the point, so
"click the ground, then click the parent, then confirm" needs no new state: the
placement bar, which used to hide itself whenever anything was selected, now
stays up and the dialog says which list it will append to.

**A drop between rows means "immediately before the row under the line."** That
is the rule that gives a gap one meaning where the depth changes: the row below
is the only one whose own list the line is actually inside, so a drop under a
deeply nested last child means "before the next row at *its* depth", never one of
the outer levels the pixels also touch. The last visible row carries the only
"after" in the tree, because nothing is under it. The hit zone is a strip element
of its own rather than a zone measured off the pointer's Y — splitting one
element's height between two meanings makes both of them a guess about where the
mouse was.

The slot it passes is an index into the destination list **as it will be once the
VOB has left it**, which is the convention `reparentVob` takes. Within one list
that is a subtraction, and it needs **three siblings to test**: moving the first
of two before the second is where it already is, and the tree refuses that as a
no-op before the arithmetic is reached. A no-op is refused because it is still an
op — a batch, a history entry and a full re-read of the index for a world that
did not change — and that rule is also what refuses a row's own edges, so they
need no guard of their own.

**A selection does not survive an op that renumbers.** It is a list of flat
indices, and afterwards there is no telling which VOB one of them names — the
property grid would describe a VOB nobody picked and the gizmo would sit on it.
Cleared rather than followed: the moved VOB's new index is recoverable from its
path, but the *other* members of a multi-select are not, and a selection that
quietly lost some of them is worse than one that says it is empty. `worldStore`
documented the opposite ("there is no such op yet") for as long as `ReparentVob`
has existed.

#### The delete, and the restore that inverts it (2026-08-27, inverted 2026-09-14)

`DeleteVob` landed as the first op that shipped **without** an inverse, on §15's
decision. **It has one since 2026-09-14** (#271), and the way past
the objection was to stop trying to describe what was removed. Both halves are
below, because the first is why the second has the shape it does.

**It is not an `AddVob` with a null `to`, and that was the whole design
question.** §7 built that shape deliberately: a null side means "not in the
world", so `invertOp` turns an add into a delete by swapping the sides and
neither needs a case of its own. The shape carries a `NewVob` on the other side,
and *what it means* is "this op describes the VOB completely" — true of a VOB
the editor authored from a spec, false of every retail one. Reusing it would
have made the delete of an `oCMobInter` look invertible: the undo would insert a
bare `zCVob` wearing its name and visual, and would have thrown its class, its
children, its AI and its event manager away while reporting success. So a
separate op, carrying an address and nothing else.

**The inverse carries no description either — the binding keeps the subtree.**
Which is what made it possible at all. `deleteVob` used to `erase` the slot,
dropping the last `shared_ptr` to the subtree; it now takes a `retain` flag and
moves that pointer onto the handle instead, and `restoreVob` puts *the same
object* back at the slot it came from. So what comes back is what left, members
and all — the AI, the event manager, the per-class fields, the classes nothing
here catalogues. The two candidates #271 weighed, an opaque serialized blob
and a `NewVob`-style spec, were both answered by not serializing anything.

Three consequences worth stating rather than discovering:

- **It costs no memory a delete had not already spent.** The subtree was
  resident before the call; the retain only declines to free it. So the memory
  cap #271 expected to need has no reason to exist.
- **An undo of a delete only works in the process that made it**, because that
  is where the pointer is. Nothing else in the op set is process-bound.
- **The retained subtrees are a stack, and no token crosses a boundary.** The
  history is well nested — `WorldService` replays batches strictly LIFO and a
  delete is alone in its batch — so a restore always wants the most recent
  delete. `restoreVob` takes the index path as a *guard* rather than as an
  address and refuses one the retained subtree did not come from.

**`RestoreVob` is an insert at an index, which is what makes the undo correct
rather than merely present.** `AddVob` appends, and that is exactly why it
renumbers nothing. A subtree put back at the end of its parent's children is a
different world, and every entry still on the undo stack addresses VOBs by paths
the delete moved — so the restore has to move them back. `renumbersPaths` is
true for it, and `isStructuralOp` is too.

**`renumbersPaths` has no exception for a deleted root**, which is where it
stops being the mirror of an add. An appended root is enumerated last and shifts
nothing — that is the distinction the predicate was introduced to keep. A
*removed* root takes every VOB after it down by one, and there is no position in
the tree where a delete does not renumber. So a delete is alone in its batch,
with the two exceptions below.

**Two batch shapes, and they are mirrors.** A batch of deletes in strictly
*descending* document order is allowed (#253): removing a subtree shifts only
the slots after it, so each delete leaves every path still to be used where it
was resolved. A batch of `RestoreVob` in strictly *ascending* order is allowed
for the same reason upwards, and it has to be — `replayOne` undoes a batch by
reversing it, so a multi-VOB delete would otherwise be uninvertible *as a batch*
while each of its ops has an inverse.

**The barrier is gone, and with it the one batch that could not be
all-or-nothing.** `WorldService.applyOps` used to clear **both** stacks when a
batch contained a delete — clearing only the entry it would have made was never
enough, because every batch already on the undo stack addressed VOBs by indices
and paths the delete had just moved. The restore refills the slot, so the
enumeration those older entries were recorded against is the one they are
replayed into, and the delete is recorded like any other edit. `commitOps`'
unwind of a refused batch works on deletes too now: `'from'` on a delete is a
restore, and the unwind walks the applied ops back to front, which is exactly
the order the retain stack hands them back in. The "the world holds those, and a
delete cannot be put back — re-open it to resync" error is gone.

**`isBarrierOp` is gone; `isDeleteOp` is what is left.** The predicate had one
consumer whose question it was only standing in for: the World surface's
`commitOps` catch does `ops.map(invertOp)` to put the viewport's *optimistic*
draw back when an op is refused, and a delete must be dropped there — not
because it lacks an inverse, but because a delete is never drawn before the main
process has taken it, so inverting one would feed the scene a restore nothing
ever removed. `isDeleteOp` asks that directly, over both deletes; it replaced a
pair of predicates (`isBarrierOp` and `renumbersWaypoints`) that happened to
have the right membership for two different reasons.

**The validator takes the delete and refuses the restore.** `AddVob`'s rule
turned the other way up. A `RestoreVob` arriving from the renderer would be an
insert at an index — the one VOB call that renumbers on purpose — to put back a
subtree nothing in the main process saw deleted, and it carries nothing that
could say *which* subtree, since the binding holds it. It is built by `invertOp`
off the main process's own undo stack, which never passes the validator. It gets
its own message rather than "unknown op", because a refused op and a typo are
different facts. The `DeleteVob` branch is unchanged and still refuses an extra
`from`: that is a mislabelled `AddVob` or an inverse built out of fields, and
both are better refused than silently ignored by the writer. Same lesson as
`ReparentVob` — `assertApplyOpsRequest` is the one layer every suite mocks past,
so the branch and its cases landed in the same change as the op.

**The confirm stays, for a smaller reason than the one it was put there for.**
§15's requirement was that the user knows the undo stack goes with the delete.
That is now false, so the sentence is gone rather than softened — a dialog
asserting something untrue is worse than none. What is left is the part a user
cannot see coming from the selection on screen: everything *below* it goes too,
and Ctrl+Z puts it back. Same move the waypoint dialog made. It is
offered for a selection of any size (#253), named when it is one and counted
when it is several.

**Proved end to end on NewWorld**, not on a fixture:
`verify-world-pipeline.js` deletes the last root through the real
`WorldService`, after an ordinary invertible edit, then undoes it and checks that
the VOB count comes back, that the restored VOB is the *same class and visual*
rather than a bare `zCVob` wearing the name, and that the earlier edit is still
undoable. 23,288 VOBs → 18,828 under §15's run: the subtree really goes with the
VOB, which no unit test observes because no fixture has a 4,460-VOB child list.
That driver needs a Gothic install; the restore's fidelity is also pinned in CI
by `zenkit-node`'s own suite, which is the only other place the real binding
runs — the middle of a child list, the writer, and the LIFO discipline.

**Unwitnessed in an engine**: a world saved after a VOB delete *and* its undo.
Row 12 of §16.41.

#### The waypoint gizmo — the UI for an op that had none (2026-08-28)

`MoveWaypoint` landed with no gesture that produced one. This is that gesture,
and four things about it were decided by the waynet being a different shape from
the VOB tree rather than by anything the gizmo wanted.

**One gizmo, so one selection.** `selectedWaypoint` is its own field on
`worldStore` and is never held at the same time as `selection`: each pick clears
the other. Not fastidiousness — the mode keys, the property grid and the **Delete
VOB** button all follow `selection`, so a VOB selection standing behind a picked
waypoint is a delete aimed at something the user cannot see.

**Arrows and origin markers have different picks.** `WaynetOverlay.pick`
raycasts the solid arrows in ZenGin root space. Its pick proxy shares the drawn
instance matrices and filtered instance count, so the shaft and cone are
clickable even far outside the origin marker. The inverse clip matrix supplies
the near-to-far ray without changing the scene's world matrices. If no arrow
is hit, the 10 px origin reticles use an 8 px projection pick: their fixed
pixel size makes a world-unit raycast threshold unsuitable.

**The waynet is picked before the VOBs**, and only while it is switched on. It
obeys the marker occlusion and distance settings (#409), so picking it second
would select the wall behind a visible arrow. Hidden and out-of-range points
are excluded from the pick.

**The waynet forced an asymmetry on where `from` comes from.** Every other op in
this surface reads `from` out of the columnar index at commit time, and can,
because the live preview writes *instance matrices* — a different array. The
waynet has one `Float32Array` for both: the point cloud and the edge lines share
it, deliberately, so an edge cannot point at a stale waypoint. That sharing is
what makes the preview destructive. By the time the drag ends, the position the
op has to carry as `from` has been overwritten with `to`. So the viewport records
it at the press and hands it up with the drag, and the shell writes it back
before building the op — which keeps the op coming out of `moveWaypoint`, with
its range check and the name the address is guarded by, rather than being
assembled by hand at the call site.

**`applyWaypointPositions` is called once, in `applied`** — the same function
undo and redo come through, which is why it is there and not beside the commit.
It writes the *payload*, and the overlay's position attribute is a view over that
same buffer, so there is no second copy to keep in step: the viewport only asks
for the upload. `WaynetOverlay.test.ts` pins the view-not-a-copy, because a copy
would fail silently — the file would save the move and the overlay would go on
drawing the old position until the world was reopened.

Translate moves the point; the rotate ring turns it (#423). The ring writes the
waypoint's stored **direction** and nothing else — a direction is a field of one
point, not an orientation, so the ring stands still and the op carries the
vector it ended on (`TurnWaypoint`'s `from`/`to`) rather than an angle, which is
what makes undo the plain swap every other op in the set uses. A stored zero
means "unset" (retail holds them); turning one of those would be a no-op, so the
gizmo turns `+Z` instead — the facing `addWaypoint` gives a new point — while the
op still carries the zero as its origin, so undo puts it back.

The facing reaches the screen the same way a move does: the preview writes the
overlay's `directions`, and an applied op writes the payload through
`applyWaypointDirections`, whose buffer the arrows are built from. **That write
is also done in the viewport, and not only in the surface** — a *refused* op
never reaches `applied`, and without it the arrow would stay turned after a
refusal the banner says did not happen. Commit writes are idempotent, so doing
both costs nothing.

**Waypoint drop-to-ground** (`G`/`Shift-G`, the other half of #423) landed
2026-11-04: a waypoint is not a VOB, so `dropVobsToGround`'s batch cannot carry
it and the surface does its own ray from the waypoint's own position plus one
`MoveWaypoint`. Both spellings mean the same thing there — `rest` and `into`
differ only in which point of a VOB lands, and a waypoint has no visual and no
bounds. Still not wired, and out of that change: the **keyboard** move and turn
of a waypoint, because `GizmoController.beginNudge` answers false with no VOBs
under the gizmo and a waypoint is not one; the ring and the drag both work.

`verify-world-edit.js`'s `expectedWaypointMoves` moves from 0 to 1 — the number
§14.2 said this slice would change — and the driver's waynet comparison was
already differential and already narrowed a difference to *position*, so a
waypoint that changed anything else is a red row regardless.

Still not done, and unchanged by this: the edge ops, and waypoint add, delete and
rename. §14.2's addressing problem is untouched, because a move is precisely the
op that does not need it solved.

#### What the real-app driver had to be taught, to be worth running (2026-08-28)

`verify-world-edit.js` reported the reparent as a pass throughout the period the
IPC validator was refusing every one of them. **Two separate reasons, and both
are general.**

**Its assertion could not fail.** It checked that the VOB count held across the
reparent — and a reparent moves a VOB and never loses one, so a *refused* op
holds the count exactly as a successful one does. The row now checks the tree:
both VOBs involved are roots, so one that really became another's child is no
longer a row of its own. That check does fail without the validator branch,
measured by putting the defect back and running it.

**Its drag never happened.** All three events were dispatched in one
`page.evaluate`, and React 18 batches the `setDragging` that `dragstart` does —
so a `drop` in the same JS task ran before the flush, read "nothing is being
dragged" and returned, with no op, no error, and nothing for any assertion to
see. A real drag is three user gestures in three tasks; the driver is now three
`page.evaluate` calls. **The component tests could not have found this**:
`fireEvent` wraps every call in `act()`, which flushes between them. That is the
same class of gap as the mocked IPC — a seam that only exists outside the test
harness.

**Three assertions that look discriminating and are not**, all three measured by
sabotage rather than argued about, on the question "did this VOB go under the
parent or to the roots?":

- the VOB count — identical for both;
- the number of rendered rows, or of top-level rows — the tree is virtualized,
  so it is the viewport's worth either way;
- **finding a row with the placed VOB's name** — which passes for a root too,
  because the tree is still scrolled to where the previous step's placement was
  and the last root is on screen. This one went green on the sabotage.

What separates them is the flat index in the row's `data-testid`, because that
*is* the difference between the two cases: a root takes the index one past the
end, a child is enumerated as soon as its parent's subtree ends.

**And an index in a `data-testid` is not a stable name for a VOB.** After a
reparent the enumeration changes, so `world-vob-row-5` means a different VOB than
it did a moment earlier — an assertion written against it silently checks the
wrong VOB. The between-rows step compares the top two rows' *labels* across the
drop instead, and skips itself, saying so, when those two labels are equal.

#### Class properties — the item instance and the light (2026-08-28)

§14.1's row 1.4 is the largest single item in the parity inventory, so it lands
one class at a time. The first increment is **two classes and three fields**:
`oCItem.instance` (5,022 VOBs, 12.1 % of retail) and `zCVobLight`'s `range` and
`color` (4,649 VOBs, 11.2 %). Together 23.4 % of every retail VOB — counted over
the same 41,393 the rest of this file means by retail, the three main worlds and
not `DragonIsland` (whose 2,261 VOBs would add 108 items and 612 lights, and
which no other measurement here includes). Chosen not for the share but because
between them they are a cp1252 string, a bounded scalar and
a fixed-arity integer array — every value kind the machinery has to grow, with no
enum, no list and no inheritance chain deeper than one.

**The read was already written and unreachable.** `normalize.cc`'s `BuildProps`
dispatches on `VirtualObject::type` and emits every class-specific field of every
class the binding knows, and has since Phase 0 — but it sat in an anonymous
namespace and was called only from `CollectVobs`, on the whole-world
`normalizeWorld` dump the worker rejects for costing 933 ms. So the read half of
this was an **export, not an implementation**: `BuildProps` and `VobClassName`
were promoted into `normalize.hh` and `getVobProps(handle, indexPath)` calls the
same function `normalizeWorld` does. That deliberately couples them — a change to
either moves the golden dumps in `normalizeWorld.test.js` and `roundtrip.test.js`
— which is the point, because the alternative is two hand-maintained mirrors of
the vendor headers drifting apart in silence.

**The read is a prerequisite of building the op, not a display convenience.**
Every other property op reads its `from` out of the columnar index; the index
carries no per-class data at all, only the interned class *name*. So
`setVobClassProp(reader, vob, current, to)` takes the current values from the
caller, the way `moveWaypoint` does for the waynet, and keeps only the keys `to`
names. What stays forbidden is reading `from` back from the native world at apply
time — passing it at build time is not that.

- **A new op, not a widened `SetVobProp`.** Four things break on widening, all
  of them code rather than taste: `setVobProp`'s `from` loop is typed by the
  index's accessors and has none per class; `applyOps`' projection has no column
  and a typed array in a transferred payload cannot grow; `setVobProp` performs
  no class check anywhere, so `{ range: 500 }` on an `oCItem` would build
  cleanly and be refused by C++ halfway through a batch; and `PROP_KEYS` would
  become a union of ~135 keys, most illegal for most VOBs, multiplying the
  "added to the type, forgot the list" trap its own comment warns about. A
  separate op also sheds `fromBbox`/`toBbox` — no field in this slice can move
  the culling box — rather than carrying two permanent `null`s forever.
- **The op declares its `className`, and the binding does not believe it.**
  `assertApplyOpsRequest` is stateless with respect to the world: it sees
  `op.vob` and `op.path`, has no index and no handle, and therefore cannot tell
  whether `range` is legal for this VOB unless the op says what the VOB is. So
  the class is stamped from `reader.className(vob)` at build time and is a
  declaration of intent — `setVobClassProp` in C++ takes **no** class argument,
  resolves the VOB first and switches on its real `vob->type`, so a lie is
  refused by the key check naming the actual class. Same shape as `writeOp`
  re-checking `landed !== destination.path` for a reparent. It is directionally
  symmetric, so `invertOp`'s `{ ...op, from: op.to, to: op.from }` carries it
  through unchanged.
- **One catalogue, in `zen-world`.** Three allowlists already had to move in
  lockstep with nothing shared between them — `kKnownKeys` in the binding,
  `VOB_FLAG_KEYS` in the validator, `PROP_KEYS` in the op model. A fourth would
  have been worse than the first three, so `zen-world/src/model/vobClasses.ts`
  is the single table the builder, the IPC validator and the grid all read:
  class → key → kind (`string` / `float` / `color`) and bounds. Adding a class
  to the UI is one entry in it. The C++ table stays separate and unavoidable;
  what ties it to the TS one is a per-key round-trip test in
  `mutations.test.js`, not a shared constant. The catalogue is read through
  `classPropKeys` / `fieldOf` rather than indexed directly, because a class name
  is a boundary value and `CLASS_FIELDS['toString']` on a plain object literal
  answers with a *function* — which behind a `?? []` would hand the grid a
  method to iterate.
- **The read is addressed by native index path, the op by both.** A VOB has two
  addresses, and the renderer already resolves the path for every op it builds,
  so `world:vobProps` takes the path and validates it with the same
  `INDEX_PATH` regex every other world IPC uses. It sits **outside**
  `serialized()` in `WorldService` — it is a read, and queueing it behind a
  120 s edit timeout would stall the panel on an edit it does not depend on.
- **`applyOps` touches the VOB and writes nothing.** Not a fall-through to
  `unreachableOp`, not the structural throw, and deliberately not a new
  partition predicate in the `isWaynetOp` mould: a filter-it-out design has to
  be applied identically in the worker and in the store, and forgetting one
  leaves the world one edit ahead of a projection that threw *after* the commit.
  `touched` is what re-attaches the gizmo and re-renders the panels, so the VOB
  is reported touched and no column is written. One branch, one function, both
  callers.
- **The values are React state on `WorldSurface`, not the store and not a
  summary-keyed cache.** `worldStore.applyEdit` writes into the existing
  `ArrayBuffer`s and deliberately does not change the identity of `summary`, so
  a `WeakMap` keyed on it — the `vobModelOf` pattern — would serve pre-edit
  class props forever. The fetch is re-issued from `applied()`, which covers
  commit, undo and redo, and from `commitOps`' catch, where a refused edit would
  otherwise leave the grid showing what the user typed. The grid itself stays
  synchronous and prop-driven, so its fixture has no async in it.
- **Class fields edit the primary VOB only; base scalars keep batching.**
  `setVobProps` builds one op per VOB each with its own `from`, precisely
  because a shared `from` reads correct on a selection of one — which is every
  unit test. A class-field batch needs N reads before the edit and has no guard
  for a selection of mixed classes, so under a multi-selection the section says
  in as many words that it applies to the described VOB alone.

**Refusing a typed value had to un-type the field, not just drop the write.** A
refused parse is not a commit, so nothing re-renders and the uncontrolled input
goes on showing a colour the world does not have — the same defect the property
grid shipped with and fixed by keying on the value. The class fields fold a
refusal counter into that key, which is Escape's behaviour reached by a different
route.

Deliberately out, and each for a reason rather than for time. **`isStatic`**
changes *which fields the archive contains* — ZenKit writes the animation block
only when it is false — so its inverse does not restore the world; it needs an op
carrying the animation vectors in `from`. **Enums** (`lightType`, sound `mode`,
`lerpMode`) were out for the same shape of reason — retail data contains
out-of-range values, `zCMover.lerpMode` is 120 on three VOBs, and a dropdown that
cannot represent junk destroys it on write — and **came in on 2026-08-29**, eight
of them, once the decision above separated offering from coercing (§7). Only
`lerpMode` and `speedMode` are still out, and by `zCMover.speed`'s rule rather
than this one. **List fields**
(`colorAnimationList`, trigger targets, mover keyframes), the first unbounded
payloads in the op set, needing a length cap and a nested-record assertion
`ipcValidation.ts` has no idiom for. **The rest of `zCVob`** (§14.1 item 1.8),
where the measured hazard is that retail `farClipScale` is `20901904` on 33 VOBs
and `4.43e-33` on 17 — uninitialised memory Piranha Bytes shipped, which a grid
that writes back on blur would move under the fidelity gate.
**Class-specific insertion** (item 1.3): `insertItemVob` already exists in the
binding and is wired to nothing, which makes it adjacent and tempting, but it is
`AddVob` with a different invariant. *(I1 landed 2026-08-28 — it folded
`insertItemVob` into a class dispatch inside `insertVob`; see §16.15.)*
And **validating `instance` against the parser's item index** — a real hazard, since an unknown instance crashes the
engine, but it couples the World surface to the semantic model; the field ships
as free text at the trust level `name` already has. *(Closed 2026-08-28 — see
"The item instance stops being free text" below.)*

Still open, both noted rather than fixed: the re-fetch is unconditional, so
committing a gizmo drag on a light flashes the class section's loading line
before the re-read lands — narrowing it to ops that touch the primary VOB would
be a second rule to keep in step with `applied()`. And **no engine verdict covers
a class-edited world**; like every op before it, that is Gate 2's business, and
`verify-world-edit.js` does not yet set an instance or a range on retail
NewWorld.

#### Class properties, increment 2 — the sound family and the zones (2026-08-28)

Five classes and thirteen distinct keys, in the shape increment 1 left behind:
one C++ case, one `CLASS_FIELDS` entry, its tests. Nothing structural moved —
the IPC validator, the op builder and the property grid are all catalogue-driven
and were not touched, which is the claim increment 1 made and this increment is
the first test of.

| class | keys written |
|---|---|
| `zCVobSound` | `soundName`, `volume`, `radius`, `coneAngle` |
| `zCVobSoundDaytime` | those four **plus** `startTime`, `endTime`, `soundName2` |
| `zCZoneVobFarPlane` | `vobFarPlaneZ`, `innerRangePercentage` |
| `zCZoneZFog` | `rangeCenter`, `innerRangePercentage`, `color` |
| `oCZoneMusic` | `reverb`, `volume` |

- **`zCVobSoundDaytime` inherits, in both tables.** It derives from `zCVobSound`
  in ZenKit, so the binding's case falls through onto the same `VSound` members
  and the catalogue entry spreads the base list. An entry that listed only the
  three derived fields would draw a daytime sound with no volume and no radius
  and refuse an op that set one; a C++ case that wrote only the derived three
  would pass every test that did not name a base field, which is why the
  round-trip fixture sets all seven.
- **The kinds decided the field sets more than the classes did.** With
  `string`, `float` and `color` and nothing else, every boolean on these five
  classes was out by construction and so was `oCZoneMusic.priority`, an
  `int32_t` a float field truncates in silence. That is what increment 3 closed;
  the table above is superseded by the one below it.

#### Increment 3 — the `bool` and `int` kinds (2026-08-28)

Not a class at all. Two kinds, and the nine fields the five classes of increment
2 were holding back for want of them.

| class | keys added |
|---|---|
| `zCVobSound` (and so `zCVobSoundDaytime`) | `initiallyPlaying`, `ambient3d`, `obstruction` |
| `zCZoneZFog` | `fadeOutSky`, `overrideColor` |
| `oCZoneMusic` | `enabled`, `ellipsoid`, `loop`, `priority` |

- **`int` is not `float` with a rule attached, and that is the whole reason it
  is a kind.** `oCZoneMusic.priority` is an `int32_t`; offered as a float it
  takes `2.5`, truncates on the cast and reports success, and the caller never
  learns which of the two numbers the world now holds. Separating it at the
  *type* means the grid, `assertClassPropValue` and `OptionalInt32` each refuse
  it, rather than one validator that happens to remember. `OptionalInt32` also
  refuses anything outside the 32-bit range: a value past 2^31 is not a large
  priority, it is a wrap.
- **`priority`'s `min: 0` is documented *and* measured.** ZenKit says "`0` is
  the lowest possible priority", and the 2026-08-27 `normalizeWorld` sweep over
  the three retail worlds corroborates it: observed priorities run 0 (the three
  `oCZoneMusicDefault`s) through 30 (AddonWorld — NewWorld tops out at 3,
  OldWorld at 1), with no negative anywhere in 62 music zones. Every other new
  field is a boolean and carries no bounds at all: there is nothing between
  false and true to refuse.
- **A boolean is a checkbox, and it is the one kind that is not text.** Every
  other kind round-trips through `formatted`/`parse`, because one text control
  over a catalogue table beats a widget per kind. A boolean goes the other way
  precisely to avoid deciding what "true", "1" and "yes" mean — a parsing
  problem the panel would be inventing for itself, when the six base `zCVob`
  flags beside it already have a control that has none.
- **`overrideColor` is drawn immediately above the colour it governs**, and the
  catalogue's field order is what puts it there. ZenGin reads `zCZoneZFog.color`
  only while `overrideColor` is true, so increment 2 shipped a colour that was a
  legal write the engine ignored — which reads to a user as the editor having
  done nothing. The adjacency is the whole of the fix and it is deliberately not
  more than that: the two stay **independent keys**, because an op that set the
  flag because the colour changed would build an inverse restoring a value
  nobody edited. Nothing disables or annotates the colour when the flag is
  false; the grid has no cross-field logic anywhere and this was not the place
  to introduce it (see the open question in §14.1 row 1.4).
- **`randomDelay`/`randomDelayVar` are still out, and now for their own reason
  alone.** They were held back next to the booleans; the kinds are no longer the
  obstacle, but the engine still reads them only when `mode` is RANDOM, and
  `mode` is an enum this catalogue cannot set. They are the same shape of defect
  `overrideColor` just fixed for fog, and closing them means a `mode` control,
  which means enums.
- **Two enums stayed out for the reason the catalogue already gives** (sound
  `mode`, `volumeType`) — until §7 took both on 2026-08-29.
  `randomDelay`/`randomDelayVar` stayed out for a third reason that is neither:
  the engine reads them only when `mode` is RANDOM, and the grid commits one
  field at a time, so a delay set beside a mode change is a write with no
  effect. They are plain floats and are the cheapest thing here to add if a
  random ambient sound ever needs tuning.
- **A bound is only written down where something measured it — and the
  2026-08-27 `normalizeWorld` sweep over the three retail worlds settled the two
  that shipped unmeasured, plus one that was wrong.** `innerRangePercentage` is
  **0..1**: every stored value across NewWorld/OldWorld/AddonWorld (far-plane and
  fog zones, placed and `…Default` alike) is in [0.1, 1.0], and the world-default
  zones hold exactly 1.0 — 100% stored as 1.0 — where ZenKit's docs say
  "Unknown"; so `max: 1` now, in the catalogue and the binding. `volume` on
  `zCVobSound` lost its maximum: ZenKit documents "percent (0-100)", but retail
  NewWorld holds 130 on two sounds and 150 on four, so a max of 100 refused
  values the game itself ships. `coneAngle` stays 0–360 and the two daytime
  hours 0–24 (24 is a bound and not a modulus — midnight is 0).
  `oCZoneMusic.reverb` has no bound at all in either direction, because ZenGin's
  reverb level is negative decibels — retail holds −10 to −3.219 and nothing
  positive, so a `min: 0` copied from the light's `range` would refuse every
  music zone in the game.
- **The `…Default` zone variants are deliberately absent** from both tables.
  `zCZoneZFogDefault`, `zCZoneVobFarPlaneDefault` and `oCZoneMusicDefault` are a
  world's fallback settings rather than placed zones; adding a C++ case without
  a catalogue entry would make a class the grid cannot draw and the validator
  refuses, which is the drift the round-trip test exists to prevent.
- **The fixture VOBs went into the mesh-extraction variant, not the golden.**
  `BuildVisualVobTree` gained five VOBs at `1/3`–`1/7`, so `minimal.g2.zen` and
  its golden dump are untouched and no `fixtures:regen` was needed.
  `VZoneFarPlane`'s two floats have **no default initializer in ZenKit at all**,
  so a fixture that left them alone would have round-tripped whatever was on the
  stack.

Still open, and inherited unchanged from increment 1: **no engine verdict covers
a class-edited world**, and these five classes are further from one than
`oCItem`/`zCVobLight` are — a sound or a fog zone written wrongly is silent in
the viewport and audible only in the engine.

#### The item instance stops being free text (2026-08-28)

`oCItem.instance` is the only class field whose value is a **name in another
file**, and a name no script declares crashes ZenGin when the item spawns
(§14.1). Increment 1 shipped it as free text with the reason written down; this
closes that, and **where** it closes it is the durable part.

**The main process cannot make this check, and that is a fact about the
architecture rather than a gap to fill.** It holds no item index and nothing in
it is one round trip away from being one: `ProjectIndex` (`shared/types.ts`)
carries NPCs, dialogs, routines, prototypes and voice ids and **no instances at
all**, and `ProjectService.primedModels` is a *take-once* hand-off cache of at
most `MAX_PRIMED_MODELS` per-file semantic models — deliberately not a second
copy of the renderer's, and emptied as it is read. `ParserService` is stateless.
Making `assertApplyOpsRequest` able to answer "does this instance exist" means a
new project-wide index pass, a new IPC, and a lifetime coupling of
`WorldService` to `ProjectService`.

**And even with the index it could not be a hard refusal**, which is the reason
that survives the architecture: a world may legitimately be opened and edited
with **no script project loaded**, and the renderer's own index is empty until
ingestion has merged the item files. A validator that refuses an unknown name
must first know that "unknown" is not "unasked", and the main process cannot.

So the enforcement is split, each half as strong as its layer allows:

- **The renderer refuses a name the loaded project does not declare.**
  `WorldSurface` reads `mergedSemanticModel.items` — the parser's `C_ITEM`
  instances, uppercased once — and hands it to `WorldPropertyGrid`, which
  refuses through the same route a value out of bounds already takes: nothing is
  sent, no op is built, and the field remounts showing the world's own value.
  **An empty index means "nothing is known", never "nothing is legal"**, so a
  world edited with no project open behaves exactly as it did before. The field
  carries a helper naming the rule whenever the rule is active, because a field
  that silently declines what was typed is the complaint the refusal idiom
  already comes close to.
- **The main process refuses a `to.instance` that is not the shape of a Daedalus
  symbol** (`DAEDALUS_INSTANCE` in `ipcValidation.ts`) — the strongest statement
  a process with no index can make, and one that holds with no project loaded.
  `to` **only**, deliberately: `from` is the value the world already holds, and a
  hand-edited or third-party world is free to hold something the shape refuses —
  checking it would refuse the one edit that repairs such a VOB, and refuse the
  undo of an edit that has already applied.

**Daedalus is case-insensitive and the parser keys `items` by the name as it was
written**, so the fold has to happen on *both* sides — the index is uppercased
where it is built, the typed value where it is compared — and the value committed
is still the one the user typed. Both directions have their own test; each was
verified by breaking one fold at a time.

Not done, and each for a reason: **an autocomplete against the index**. The
obvious reuse is `VariableAutocomplete`, and it does not fit — it calls
`onChange` on every keystroke where the grid commits on blur or Enter, so wiring
it as-is would build an op per character, and its "Add …" affordance offers to
author a Daedalus symbol from the level editor. Making it fit means local draft
state and a second commit path beside `EditableField`'s, which is more machinery
than the refusal is. A `<datalist>` on the existing input is the cheap version if
suggestion is ever wanted. **A picker does exist, just not on this field**: the
Assets panel's **Items** tab (#412) lists the item index as a catalogue and
places one as an `oCItem` with `instance` filled in, through the armed `AddVob`
path — what it does not do is change the instance of a VOB already in the world,
which is still this field. **A refusal for the other direction** — an item
instance that exists in the scripts but whose *world* VOB is gone — is script→
world, which is the cross-reference job in §14.4, not this one. And **partial
ingestion can refuse a real name**: the index converges, the refusal writes
nothing, and the alternative is not enforcing at all.

#### The chest's contents follow the item instance (2026-09-03)

`oCMobContainer.contents` is the second class field whose value names symbols
in another file — a list of item instances with counts, held by the archive as
one `contains` string (`ItMw_1H_VLK_Dagger,ItMi_Gold:26`). It takes the split
above unchanged: **the main process holds the grammar, the renderer holds the
index.** `assertApplyOpsRequest` refuses a `to.contents` that is not
`INSTANCE[:COUNT]` entries separated by `,` or `;` (the two spellings retail's
294 chests actually use), or longer than 4 KB — `to` only, for the reason
`instance` is. The renderer's editor offers the loaded scripts' item index and
nothing else while there is one, and a shape-checked typed name while there is
none. What is written back is canonical (no spaces, a count only above one);
what is read is whatever the archive holds, and a string the grammar cannot
read is shown as it is and can be cleared, never rewritten by being looked at.

#### What a trigger fires at (2026-09-12)

The third kind of cross-reference a class field holds, and the one that breaks
the pattern the two above set. `target`, `vobTarget` and `failureTarget` name a
**VObject in this same world**, by its `vobName`, which is how ZenGin resolves
them — so the index that decides whether a value is real is the world itself,
not a script project. Until now every one of them was held out of the catalogue
as "a target string", which is why nothing in the editor could wire a trigger to
a mover at all.

Three things came out of doing it.

**The main process has nothing to add.** For `instance` the validator holds a
grammar, because a Daedalus symbol has one. A `vobName` does not: retail carries
names with spaces in them, and any string the archive can hold is a legal name.
So the catalogue's `string` kind *is* the whole shape check, and
`assertApplyOpsRequest` gained no branch — the first cross-reference field where
the main-process half of the split is empty, and that is a fact about the value,
not an omission.

**A dangling target is a warning, not a refusal**, which is the opposite of
`instance` and for a reason worth keeping: an item instance no script declares
crashes ZenGin when the item spawns, while a target no VOB answers to is a
trigger that does nothing. Refusing it would also block a real order of work —
wiring a trigger to a VOB that is not placed yet. So the grid warns beside the
field, against the **world's own interned name dictionary** (`vobIndex.names`,
which the grid already has in the summary — nothing is plumbed in for it), and
the warning describes the value the world holds rather than only what was just
typed, so it also flags the dangling targets a world arrived with. Matching is
case-insensitive because the engine's is.

**The family is not the hierarchy.** `zCTriggerWorldStart` and `zCTriggerUntouch`
derive from `zCVob`, not from `VTrigger` (`Trigger.hh`), so each has `target`
and no `vobTarget` at all — and `zCTriggerUntouch`, whose only field is that
target, had no catalogue entry of any kind until this landed. `insertVob` cannot
construct one either, so its write path is reachable only through a fixture VOB,
which is what `BuildVisualVobTree`'s `1/20` is for. The one trap in the C++:
`VTriggerList` declares a deprecated `using target = Target` for its per-entry
struct, which shadows the member it inherits — `list.target` is a *type*, and
the assignment has to be qualified.

**The movable-object family joined a day later (2026-09-12, #259).**
`VInteractiveObject.target` is the same kind of string — a `vobName` in this
world — and it is what a mob fires when it is *used*, so it takes the same three
decisions above unchanged: a `string` in the catalogue and in the validator, a
warning in the grid, no branch anywhere. It was held out only because the
family's *other* cross-references (`item`, and a door's `key`) are Daedalus item
instances that would need the renderer's other index, and that reason never
applied to the target. It sits where `VInteractiveObject` declares it rather
than at the front of the class: a trigger is opened to see what it fires, a mob
is opened to see what it is.

The same day closed `oCTriggerScript`'s gap: it is a `VTrigger` and carried only
its own `function` plus the pair of targets, because §16.3 catalogued the class
by that one field and the targets landing beside it did not change that. It has
the base fourteen now, so the class is complete — nothing on it is a list, an
enum or save-game-only. `zCTriggerWorldStart` was never this case: it derives
from `zCVob` and has no base to be missing.

Out of this slice by decision: the `targets` and `slaves` **lists**, still the
op set's unbounded-payload question.

#### What a mob needs to be used, and what unlocks a lock (2026-09-12)

The item-instance cross-reference, everywhere else it occurs.
`VInteractiveObject.item` is what the player or an NPC has to be carrying to use
a mob; `VContainer.key` and `VDoor.key` are the item instance that unlocks it.
Both name a Daedalus symbol, so both take `oCItem.instance`'s split unchanged —
the *shape* in `assertApplyOpsRequest`, which holds no item index, and the
*existence* check in the renderer, which does. Two things about them are not
`instance`'s, and both are decisions.

**Empty is legal, and exempt from the index.** A mob usable bare-handed carries
no `item` and an unlocked chest no `key`, so the empty string is the ordinary
state of both fields rather than an omission — an index check that refused it
would leave a user unable to clear either. It is *not* exempt on
`oCItem.instance`: an item VOB that spawns nothing is not a thing. So the
exemption is passed into the field by the caller that knows the class, never
inferred from the value.

**The check is keyed by class and key together.** `zCMoverController.key` is an
`int` — the keyframe it drives a mover to — so a rule matching on the field name
alone would refuse every number typed into it. Both layers therefore read the
catalogue (`fieldOf(className, key)`) rather than listing the classes a second
time, which is also what keeps them from drifting apart.

#### Which class a visual is placed as, and what a MOB is (2026-09-26; #288, #290)

**ZenGin reads a MOB's scheme off its visual's name** — the part before the
first underscore, `BENCH_1_OC.ASC` is `BENCH` — and plays that scheme's
animations; no `scemeName` is stored anywhere (spacer-gap-triage.md, B). So one
rule in `zen-world/src/model/mobClasses.ts` answers both questions Florian
asked: an **animated model** (`.ASC`, `.MDS`, `.MDL`, `.MDM`, `.MSB`) whose
scheme the table knows is a MOB, and the scheme names its class — `CHESTBIG`
and `CHESTSMALL` an `oCMobContainer`, `DOOR` an `oCMobDoor`, `LADDER` an
`oCMobLadder`, `LEVER`/`TOUCHPLATE`/`TURNSWITCH` an `oCMobSwitch`, `VWHEEL` an
`oCMobWheel`, and seats, beds, work places and shrines a plain `oCMobInter`.
Beds included: retail has 7 `oCMobBed` against its `oCMobInter` beds, so the
majority is what an author gets. **A static mesh is never a MOB**, whatever it
is called — it has no animations for a scheme to play — which is what keeps a
rock or a bush a `zCVob`.

- **The asset browser's VOB / MOB facet (#288)** is `assetRole` over that rule,
  in the directory walk and in the Favorites and Categories views alike;
  directories stay, and a file that is neither (a texture, a script) is not
  what either answer asked for.
- **The format facet (#289)** sits beside it and groups by the *kind* of
  asset rather than by extension — `assetFormat` in `zen-world/src/assets`:
  meshes (`3DS → MRM, MSH`), models (`ASC, MDS → MDL, MDM, MDH, MSB`), morph
  meshes (`MMS → MMB`), textures (`TGA → TEX`), animations (`MAN`) and the rest.
  A modder asks for the source format and the namespace mostly holds the
  compiled one, so a facet over raw extensions would offer `3DS` and find
  nothing in a retail install; a group finds both. It narrows a search as it
  does a listing, and holds across a navigation. The Favorites and Categories
  views do not carry it: a category is a list of visuals, which the VOB / MOB
  facet already splits.
- **The files facet (#399) is the listing's default lens**: the browser holds
  the source assets only — `.3DS`, `.ASC`, `.MDS`, `.MMS`, `.TGA`
  (`isSourceAssetFile` in `zen-world/src/assets/browsableAssets.ts`) — because
  that is what a modder works in and what a VOB's `visual` names, and a
  mounted install carries thousands of entries the surface has no verb for:
  scripts, sounds, fonts, `.MAN`, and a model script (`.MSB`) or a `.TEX`,
  which place nothing. The facet widens in two steps — `compiled`
  adds what the asset compiler made of the sources (`.MRM`, `.MSH`, `.MDL`,
  `.MDM`, `.MDH`, `.MSB`, `.MMB`, `.TEX`; `isCompiledAsset`), which is all a
  retail install mounts, so its default listing is empty and accepted — and
  `all` drops the lens. Like the facets beside it it holds across a navigation;
  directories always stay. **A search hit the browser can place is the
  exception (#406)**: a retail install mounts only the compiled form of a MOB
  model (`CHESTBIG_OCBENCH.MDS`, the `BED_*` family), so the walk found the
  name that was typed and the facet then answered "nothing matches" — for a
  `.MDL`/`.MDM` `isPlaceableVisual` accepts like any mesh. While a search is
  running, a hit it can place survives the facet; a listing is unchanged.
- **A placement from the asset browser (#290)** arms the class, and the status
  bar says it (`CHESTBIG_OCCHESTLARGE.MDS as oCMobContainer`). A container or a
  door also gets retail's `focusName` — the measured example in
  `focusNameExpectation` — as a `SetVobClassProp` in the add's own batch,
  `from` equal to `to` as a copy's is, since the add's inverse removes the VOB.
  An `oCMobInter` gets none: its name depends on what it is, 30-odd values. The
  Place VOB dialog stays the override, and takes a visual for the MOB classes
  now as well as for `zCVob`.
- **One rule for both ways in (2026-09-26).** The dialog chooses the class the
  way the asset browser does: until the class is picked by hand, it follows the
  visual field, typed or "Use previewed". The focus name is read off the final
  class (`placementFocusName`), so a door, container or switch chosen in the
  dialog gets it too. An asset's context menu offers **Place with options…**
  beside Place in world: the dialog prefilled with the asset and its class, for
  a placement that wants a name or a parent.
- **The property grid warns on a static mesh carrying a MOB class** — Florian's
  rocks placed as `oCMobInter`. It is certain for a mesh and said about nothing
  else: a model whose scheme the table does not know may be a mod's own. The
  class cannot be changed in place (`AddVob` decides it), so the warning says to
  place it again.

The scheme table is the modding community's list of Gothic II's schemes, not a
measurement; reading which class each retail visual is placed as wants a Gothic
install, and would replace the table rather than sit beside it (§16.41).
Whether a static mesh on `oCMobInter` costs the engine anything — Florian's
performance worry — is not measured either.

#### A script function name stops being free text (2026-09-13)

The last of the world → script cross-references (#269). `oCTriggerScript.function`
is what the trigger calls when it fires; `VInteractiveObject.conditionFunction`
gates whether the player may use a mob and `.onStateChangeFunction` runs when it
moves. All three were `kind: 'string'` with nothing checking them, and the
report's complaint is exactly what that costs: *"a typo produces no warning in
the editor and a silently dead trigger or empty chest in game."*

**It needed an index that did not exist.** `ProjectIndex` carried npcs, dialogs,
routines and voice ids and no functions at all, so unlike the item case there
was nothing for the renderer to check against either — the merged semantic model
covers the global files plus the selected NPC's, and a trigger function is
neither. `ProjectIndex.functions` is that index: every function of every file,
UPPERCASED and sorted, off the metadata pass's own per-file models rather than
off the site indexes, so a file that fails to parse still contributes the
functions it declares before the point it fails at.

**A warning, not a refusal — and that is the decision.** The split itself is
`oCItem.instance`'s unchanged (shape in `assertApplyOpsRequest`, existence in
the renderer), but the renderer's half is a warning beside the field, the shape
the dangling `target` already has. Two reasons, and the second is the one that
generalises:

- An instance no script declares **crashes** ZenGin; a function nothing declares
  is inert. The consequence sets the severity, as it did for `target`.
- The index is **staler than the item one where it matters**. It is built at
  project load and reindex, so a function written a minute ago is not in it —
  and a refusal would block the name that is about to be right, on the exact
  workflow the field exists for.

Empty passes at both layers, for `item`/`key`'s reason: a trigger with no script
function and a mob with no condition are ordinary.

#### The third array kind (2026-09-12)

`zCEarthquake` was readable and uncatalogued for one reason: its `amplitude` is a
float triple, where the catalogue's array kinds were `color` (four integers) and
`vec2` (two floats). The maintainer took the third kind over half a class, so `vec3`
exists and the class is whole — `radius`, `duration`, `amplitude`.

What the kind cost is one table. `ARRAY_ARITY` is exported from `vobClasses.ts`
and read by the op builder's carriable check, the IPC assertion and the property
grid's parse; each of the three used to carry its own `? 4 : 2`, and a third
kind is exactly the change that makes a ternary wrong in three places at once.
The arity belongs to the *kind* and not to the field because every layer below
reads these arrays positionally into a C++ struct — an arity a field could vary
is one the binding could not.

`radius` and `duration` are floored at 0 and `amplitude` is not: a component is
the displacement along its axis, so a negative one is a direction rather than a
distance that cannot be negative. The class is editable and not authorable —
`insertVob` has no construction for it — so its write path is reachable only
through the fixture VOB `1/23`.

**The other half of a target field is knowing the name (#258, 2026-09-12).** The
warning says a typed name is wrong; a `<datalist>` on the same input offers a
right one, so wiring a trigger no longer means remembering the name or finding
it in the scene tree first. Three things decided it:

`VariableAutocomplete` stays ruled out, and the datalist is not a lesser version
of it — it is the control that fits a grid whose fields commit on blur. The
input remains uncontrolled and the commit remains the blur or the Enter; the
only thing the typed text drives is the filter, which is local state in the
field and reaches no store. A control that called `onChange` per keystroke would
build an undo stack per word.

**It is filtered, not enumerated, and that is what let it land without the
measurement the issue asked for.** How many distinct names a retail world holds
is still unknown. Offering only the names matching what has been typed, capped
at fifty, costs the same at any world size, so the number stops being a
blocker — it would only decide whether a *full* list was affordable. The match
is a case-insensitive substring, because retail names nearly all carry a prefix
(`NW_`, `OC_`, a chapter number) and the memorable part is in the middle; the
sort is alphabetical so the cap takes a stable fifty rather than archive order.

**An empty field offers nothing**, deliberately. A browser shows a datalist in
full on focus, so an arbitrary first fifty of a thousands-strong dictionary
would be a list nobody could use and a claim the field cannot back. Browsing is
what the scene tree is for.

One thing all this left behind. The `VTrigger` base is now read and assigned
field by field in **five** `SetVobClassProp` cases, twenty-six near-identical
lines each, and the interactive-object base in four more. It is the shape the
switch has had since the catalogue began and no case has ever drifted, but it is
the largest copy-paste in `binding.cc` — `docs/refactoring-targets.md` carries
it.

#### What a VOB's bbox is, and why there is no scale gizmo (measured 2026-08-26)

Rotation is the next op, and it cannot be built the way `MoveVob` was.
`setVobPosition` translates `bbox` by the same delta it moves the VOB, because
the engine culls by that box and a moved VOB with a stale one may vanish — but
an axis-aligned box does not rotate into an axis-aligned box. So before writing
a `RotateVob`, `zenkit-node/scripts/check-vob-bbox.js` asked the data what the
stored box actually **is**: it places each VOB's own visual by that VOB's
rotation and position, in ZenGin space throughout, and compares.

| | NewWorld | OldWorld | AddonWorld |
|---|---|---|---|
| VOBs with a resolvable visual | 12,370 | 4,808 | 3,324 |
| **Stored box is the tight AABB of the placed visual** (<1% of the VOB's size) | **12,347** | **4,806** | **3,319** |
| Looser than that | 0 | 0 | 0 |
| Stored box *smaller* than the visual | 23 | 2 | 5 |
| Mean slack | 0.11 cm | 0.02 cm | 0.07 cm |

**So the box is a pure function of (visual, rotation, position)** — not of the
VOB's history. That is the finding that makes a rotation op possible at all: the
binding can recompute the box from the visual on every rotation, undo recomputes
the box it started from, and nothing has to be carried in the op or snapshotted
beside the history. Re-fitting the *stored* box instead would have grown it on
every rotation and made the op non-invertible.

**The 30 exceptions are all animated visuals** — `SNA_BODY.ASC`, `ORC_BODY.ASC`
(NPC bodies, soft-skin), `SMOKE_WATERPIPE.MDS`, `BSFIRE_OC.MDS` — where the
stored box covers the *animation* and the bind-pose mesh is up to 1 m smaller.
Recomputing from the visual would shrink those boxes, and the engine consequence
(early culling at the extremes of an animation) is **unmeasured**. It applies
only to a VOB someone actually rotates, and it belongs on the Gate 2 checklist
rather than being argued away here.

**And there is no scale to gizmo.** `zCVob` stores a `Mat3` and a `Vec3` and has
no scale field at all (`far_clip_scale` is a render-distance multiplier, not a
transform), so the only way a scaled VOB could exist is a rotation matrix with
non-unit columns. Measured across **all 41,393 VOB transforms** in the three
retail worlds: the worst deviation from unit length is **1.0e-2**, and it is on
a `.pfx` particle effect. Nothing in the corpus is scaled — every stored
transform is a rotation to within 1% — so a scale gizmo would be authoring a
representation ZenGin's own tools never wrote and whose acceptance nothing can
be checked against. It is **out**, and the handoff item asking for "rotate and
scale on the same gizmo" is answered by this measurement rather than by code.

**A finding's locus is part of the finding, and there is one panel**
(2026-08-29, maintainer). `Problem` required a `filePath` and navigated by NPC,
dialog and function, which a portal or an overlap has none of — so four checks
sat built or blocked behind "where do world findings go". They go in the
Problems panel, which grows a **locus discriminated union**: a script locus
carries the file and its navigation keys, a world locus carries the waypoint,
VOB or polygon it stands on, and the panel's click branches — open the file, or
select and frame in the viewport. The earlier assumption that the answer was a
separate World-side surface (§7) is **superseded**, and Phase 1c is what
changed it: a duplicate spawn is script-locus and an occupancy overlap is
*both*, so two panels would split siblings apart and make one mod's problems two
places to look. Long form and what it unblocks: §16.20.

**A portal finding carries the geometry it is framed by** (2026-09-12, maintainer;
#222). The polygon *index* in a world locus addresses nothing the renderer can
reach: the scene holds merged draw groups keyed by material, with no polygon
mapping, so a finding that named only an index was listed without a jump for ten
days after the rest of slice 2 landed. Three answers were on the table — a
`_drillMesh` window per click, a readout of every portal polygon in the world,
or the finding bringing its own corners. **The corners ride along**, because a
finding is a polygon that is *wrong*: the four retail worlds produce one finding
between them across five rules, so this is kilobytes of a world's defects and
never the megabytes of its mesh that the first cut refused. `checkPortals`
attaches them in the worker where the geometry already is; the corners reach
`WorldLocus.polygonCorners`, and `worldFocusOf` answers a `polygon` focus only
when they are there — a finding on a material no portal face carries has no face
to frame and stays the one unclickable portal row.

**And framing draws.** A portal is an invisible face inside solid geometry, so a
camera flown to its centroid alone shows a wall — the picture the user already
had. `PortalOutline` draws the polygon as a depth-test-free line loop under the
mirrored root and answers the centroid and bounds the camera is framed with, so
the outline and the camera cannot end up on different polygons; the next pick in
the viewport puts it away. The centroid is of the *corners*, not of the bounding
box, because retail ships 7-gons and 12-gons whose box centre is off the polygon.

**An enum property is an editable combobox, never a plain dropdown**
(2026-08-29, maintainer). The objection that held §14.1 1.4 shut — retail carries
out-of-range values a dropdown would destroy — is an argument against *coercion*,
not against offering the known values. The field offers them, and an
unrecognised value is preserved verbatim and marked rather than snapped to the
nearest legal one. Long form: §7.

#### Filtering the tree, and hiding a class (2026-08-28)

Two questions that look like one and are not: the tree's filter says which VOBs
a search *selects*, hiding a class says which the scene *draws*. They share the
predicate and nothing else — `matchVobs` (`zen-world/src/model/vobTree.ts`)
answers the query against the interned `names`/`classes` dictionaries the
summary already carries, so the sweep is an integer lookup per VOB and neither
question costs per-VOB IPC. The tree's filter stays in `WorldSceneTree`;
`WorldSurface` holds `hiddenClasses` and asks `matchVobs` the complementary
question. No second matcher, no lifted state, and the tree keeps listing what is
hidden so a switched-off VOB is still findable.

Four behaviours anything touching this must preserve:

- **A match's unmatched children are not shown** — `hasChildren` on a filtered
  row means the *kept* children, so a matched crate does not unfold into its
  forty unmatched contents.
- **A filtered tree ignores the expansion state and does not write to it**, so
  clearing the filter gives back the tree the user had, not 41,393 rows the
  filter left expanded.
- **Hiding is `instanceHidden`, not `mesh.visible` and deliberately not a
  zero-scale matrix.** A VOB is one instance in an `InstancedMesh` shared across
  its visual, so the first cannot express it — and the second is a trap, because
  the instance matrix is what `positionOf`/`rotationOf` read a pose back out of:
  collapsing it would put a hidden VOB's gizmo at the origin and let an op carry
  it there. The flag is one float per instance and the VOB vertex shader pushes a
  flagged instance outside the clip volume — no draw call, no recompile.
- **The pick pass reads the same attribute object.** `VobPicker` clones the
  geometry and a clone *copies* attributes, so the flag is re-`setAttribute`d
  onto the proxy as the same object; without that a hidden VOB stays clickable.
  `WorldViewport` re-applies it on `mesh`/`visuals`: a new world's scene draws
  everything, and a structural op moves VOBs between instance slots.

#### What a waypoint op owes, and how one addresses a waypoint (2026-08-28)

All five waynet ops are in — the move's gizmo, W1's rename, W2's append, W3's
edge ops and W4's delete. The constraints they were built under bind anything
added beside them:

- **A waypoint is addressed by its index into `getWaynet`'s list, checked
  against its name** — and that address is only sound for an op that inserts,
  deletes and reorders nothing, which is why the move, the rename, the append
  and the edge ops could all take it and W4 could not. **Names are not unique in
  the format**: the binding matches edge endpoints by pointer identity for that
  reason, and retail's 24 worlds hold 12,341 waypoints with 0 collisions — a
  fact about the shipped data, not a guarantee. So an op that *persists* an
  address may not key on a name; a read-only jump may. The alternative stays on
  record: a stable synthetic id every op carries, which is what a future
  capability needing undo across a delete would have to buy.
- **W4 renumbers, so it travels alone in its batch** — but it is no longer a
  barrier (2026-09-13; #271). It was one under §15, and what bought it an
  inverse was not the synthetic id above: a waypoint is a small enough record for
  the op to carry the whole of one — position, direction, water depth, both flags
  and every edge, as `WaypointRecord` — so the delete's other direction is
  `insertWaypoint`, the one waynet call that lands a point anywhere but the tail.
  The restore goes back into the slot it came from, which is what makes the
  entries already on the stack address the waypoints they were made against
  again. `renumbersWaypoints` carries the batch rule, which was always the half
  of the barrier that was not about the inverse; `isBarrierOp` narrowed to
  `DeleteVob` alone and then went altogether when that op gained its own inverse
  on 2026-09-14 (`isDeleteOp` is what the one caller actually needed). `barrier`
  on `removeWaypoint` is still **never defaulted**: a caller that did not say
  must not get either — and `retain` on `deleteVob` is the same rule for the same
  reason.
  Two things the restore does not put back, both inherited and both documented
  where they are: a neighbour promoted to a free point stays free (the
  asymmetry below), and the edge *order* is the graph's, not the file's.
- **`WayNet::save` writes only free points plus edge endpoints**, and
  `free_point` is not a stored field — so a non-free waypoint in no edge is
  **dropped at save**. Any op that can leave a waypoint edgeless owes it the
  promotion to free point. The promotion is **not symmetric**: the add direction
  does not demote, so deleting an edge and undoing that leaves the waypoint in
  the points section where it was not before. Carrying the flag on the op is the
  fix if a world ZenGin did not write ever needs it.
- **The overlay payload cannot be patched after a structural waynet op.**
  `positions` is a typed array the point cloud and the edge lines draw
  *through*, and a typed array cannot grow — so the op re-reads rather than
  patches.
- **`normalizeWorld` emits waypoints sorted by name.** A test comparing two
  dumps positionally reads that as a *moved* waypoint. Compare by name.
- **Coverage is Jest against the mocked IPC, structurally.** The browser harness
  has no world to open, so there is no Playwright reach into any of this; and
  `verify-world-edit.js` / `verify-world-pipeline.js` were deliberately **not**
  extended, because an unrun addition to a verification script is worse than
  none.

#### What a duplicate carries, and what it cannot (2026-08-28)

Copy, paste, duplicate and the subtree are all ordinary `AddVob` batches — no
new op. What a copy **drops** is the part worth knowing, and each drop is a
constraint rather than an omission:

- **`physicsEnabled`**, because `NewVob` has no place for it: restoring it means
  a `SetVobProp` beside the add, and `commitOps`' batch exception is deliberately
  *"all adds"* so that the inverse batch is the same sentence — undo replays back
  to front. Widening it must keep that. Deferred anyway: A6 (§16.9) says the
  packed `zCVob` writer drops `physicsEnabled` on every save, so restoring it in
  a duplicate is invisible until A6 lands.
- **Class properties**, because `InsertVob` hard-codes `type = zCVob` and
  `SetVobClassProp` refuses a `zCVob`. A duplicated light has the binding's range
  and colour, not the original's.
- **`oCItem`'s class**, and this one is a shape constraint: `instance` is a class
  property behind `getVobProps`, so carrying it is the one case where the copy
  path would have to become asynchronous and issue an IPC read per selected VOB.
- **A class outside `AUTHORABLE_VOB_CLASSES`** is dropped rather than carried,
  because carrying it would be *refused* by the validator — turning today's lossy
  duplicate of an `oCMobDoor` into no duplicate at all.

Two smaller things anything here must respect: the flat `vob` index on each op is
an approximation — one low for a copy whose parent is an ancestor of another
copy's — and is safe only because nothing reads it; and none of this is reachable
from Playwright, since the browser harness has no native addon and therefore no
open world. Unmeasured: a subtree deep or wide enough to matter for performance,
and what a paste of a subtree does about name collisions.

#### The base `zCVob` fields, and why their bounds are the packed layout's (2026-08-28)

`presetName`, `visualCamAlign`, `bias`, `dynamicShadows` and a decal visual's
seven fields are writable; two fields are out, each for a fact rather than for
time.

- **`sleepMode` cannot be written at all.** `VirtualObject::load` and `::save`
  touch it only inside `if (r.is_save_game())`, so a value set on a world archive
  never reaches the file — the same guard covers `nextOnTimer` and the rigid
  body. The measurement alone would have read this as "retail never uses it"
  rather than as "this cannot be written", which is the reason to keep the
  distinction written down. **`farClipScale`** is out because retail ships
  uninitialised junk in it (§14.1 1.8).
- **The bounds are the packed layout's bit fields, not the C++ type's and not the
  documented enum's** — `bias` has no sign bit, `visualCamAlign` and
  `dynamicShadows` are two bits each. Both sides of a `SetVobProp` are validated,
  so a tighter bound would make an edit on a VOB already holding an out-of-range
  value **un-undoable**.
- **A base edit is the described VOB's alone.** `from` must come from
  `getVobProps`, so a multi-VOB batch of base fields is refused: a defaulted
  origin is an inverse that writes a value the VOB never had.
- **`BASE_FIELDS` stays outside `CLASS_FIELDS`.** Folding them in would make
  `classPropKeys` answer non-empty for every string, which is the check
  `SetVobClassProp` refuses an unknown class by.
- **The decal keys stay flat and prefixed**, so the IPC assertion remains a flat
  key walk and `decalSubKey` is the single tie to the nested read. The refusal is
  made three times at different strengths on purpose: the main process holds no
  world, so it cannot know whether a VOB has a decal.

The committed `minimal.g2.zen` predates the decal visual, so the decal tests
author their own world; regenerating that fixture is the reviewed act its regen
script reserves.

#### Jumping between a script reference and the place it names (2026-08-29)

The waypoint-name index, the panel that shows who names a waypoint, the
`waypoint-not-in-world` rule and the jump button are all in. Four constraints
hold them up and none is visible from the code that depends on them:

- **The index may not be built off `mergedSemanticModel`.** That is capped at
  `PARSED_FILES_CAP = 512`, and *which* files are in it depends on the selected
  NPC — so an index built there is wrong by construction and non-deterministically
  so. It is built main-side, over the project.
- **The waynet is read at world open, not lazily.** Left lazy, the rule would say
  nothing until somebody happened to show the overlay — silently. A future
  performance change that defers the waynet read breaks the rule and the jump
  button together, and neither would fail a test.
- **The rule's inputs change on exactly four ops** — `AddWaypoint`,
  `DeleteWaypoint`, `RenameWaypoint`, and `SetWaypointEdge` by way of its
  free-point promotion — enforced by `waynetLoaded` object identity in
  `storeSync`. A new waynet op that can change a name must be added there.
- **The editor holds one world and no index of the others**, so it can say "not
  in *this* world" and can never, on its own, say "no such waypoint anywhere".
  The third answer stays reserved: either it keeps saying only what it knows, or
  somebody indexes the other worlds. 84.3 % of literal sites resolve against the
  three main worlds, 98.0 % against all 24.

Deliberately not references, each for a reason: `C_Npc.wp` (an instance-field
assignment rather than a call site — a second extraction path for the 2 sites the
corpus has), the reverse direction (a waypoint no script names is not a finding;
it would flag most of a retail waynet), `AI_GotoFP` / `Wld_IsFPAvailable` /
`AI_UseMob` / `Wld_AssignRoomTo*` (different namespaces), and
`Npc_GetNearestWP` / `Npc_GetNextWP` (they return a name rather than take one).

#### What a selection is on screen, and what a click can reach (2026-08-30)

Five of the six findings from the first real editing sessions, and they share a
seam: the viewport had exactly one way to say "this VOB", the gizmo, and exactly
one thing in its pick scene, the props.

**A selection is a per-instance attribute, never a second pass.**
`SELECTED_ATTRIBUTE` sits beside `HIDDEN_ATTRIBUTE` and for the same reason: a
VOB is one instance inside an `InstancedMesh` shared with every other VOB of its
visual, so neither `mesh.visible` nor anything on the material can speak about
one of them. The emphasis is the attribute written into the outline *mask*,
plus a body tint mixed into `outgoingLight` in the VOB shader — no draw call,
no geometry, no per-VOB uniform. The tint is on only while the outlines are off
(#362: on top of the line it read as the VOB turning yellow), switched by one
shared `uSelectTint` uniform. The line itself is `VobOutline`'s: since 2026-09-01 the
VOB outline is a screen-space pass, one full-screen quad over a two-attachment
target, and the selection colour is one of the things the mask carries (plan
§16.12). What §3 refused was an outline pass as a second `InstancedMesh` per
visual — 724 more draw calls — and that is still refused; the mask rides the
draws that exist. `setSelectedVobs` clears by walking only what it last
switched on, so a click uploads the attribute of the meshes that changed
rather than all 724.

**The selection style is switchable (2026-10-10).** Besides the outline flag,
a selection can be drawn as Spacer draws it: a box around each selected VOB,
`SelectionBox` — one `LineSegments` on layer 0, each box the world AABB of the
visual placed by the VOB's pose (`placeBounds`, i.e. what a stored `bbox` is).
`WorldScene.setSelectionStyle` picks one and clears the other; `box` is the
toolbar default, and the body tint only ever stands in for the *outline*
style. A VOB with no instance — a marker, a decal — gets no box.

**The gizmo's anchor is the mode's, not the selection's.** Translate stands at
the centroid; rotate stays on the last VOB picked. That asymmetry is not a wart
and must not be tidied away: `rotateVobs` turns each VOB about *its own* origin,
so a rotate gizmo at the centroid would draw a pivot the op does not use and the
first multi-VOB rotate would look broken. Whoever lands rotate-about-a-pivot
lands the centroid anchor for rotate with it, in the same change. `setMode`
re-attaches for this reason — 1 and 2 move the handles, not only their shape.

**The pick pass needs something to hide behind.** It drew the VOB proxies and
nothing else, so no world geometry ever wrote depth into the 1x1 target and a
VOB behind a wall won the pixel — reported on a Khorinis tower. `setWorldMeshes`
draws the world mesh into the same one-pixel view offset, `colorWrite: false`,
sharing the `WorldScene`'s geometry (and therefore never disposing it). Black is
already what the readback reads as "nothing was hit", so a click on a wall falls
through to the BVH raycast exactly as a click on empty sky does. A **blended**
world surface is **left out**: it writes no depth when drawn either, and what is
behind glass or water is on screen and must be clickable. An alpha-tested one is
drawn through an occluder material that samples the same texture at the same
threshold as the visible mesh, so a wall occludes and the hole in a fence does
not — leaving those out was the leak that let every VOB stay clickable through
the floor above it, ZenGin's default alpha function being NONE and `WorldScene`
therefore giving nearly the whole world an `alphaTest`.

**An exact pick, then a near-miss one (#230).** Sampling the drawn alpha is
right about what stands in front of what and wrong about what a click means:
picking a grass VOB meant hitting a blade, and the gaps between them fell
through. So a pick that finds nothing draws a second 1x1 pass with the *props'*
alpha test off — the cut-out quad's full rectangle — and answers with that. The
order is the whole rule, and it is what settles the two readings the ask can
have: "click what you see" and "click anywhere in the outer surface" disagree
wherever two VOBs overlap, and running the loose pass **only on a miss** means
an exact hit always wins, so no near miss can take a click away from the wall
behind a bush. The occluders keep their own alpha test in both passes — a fence
that went solid would stop the bush behind it being clickable through the gaps,
which is the complaint inverted. It costs one more draw and one more readback,
on misses only, and `warm` compiles both programs so neither lands in a click.

**A paste lands in front of the camera, and selects it** (#373). Beside the
original along world +X, as it first did, read as random from the camera — off
to one side, or behind the view. The viewport's `pointAhead` answers the point:
the first world-mesh hit along the screen-centre ray within `PASTE_REACH`
(10 m), and past it the ground under the ray's point at that reach, so a view
of the horizon does not put the paste hundreds of metres off. The copied
group's union box lands centred over that point with its **floor** on it, not
its pivot, so a model whose pivot is mid-trunk does not stand half underground.
With no scene to ask, the old placement stands: the group's own extent along
X, floored at `PASTE_MIN_OFFSET`, height unchanged. Either way it is one delta
for the whole batch, so a group copied as a group keeps its spacing, applied to
every node of every subtree, because ZenGin VOB positions are world-space — the
tree is organisational, not a transform hierarchy. Duplicate is untouched: its
copy still lands in place, on the original. The copies are then selected **by path**, not by the `vob` the
`AddVob` carries: that index is the enumeration as it was, and appending moves
every index after the insertion point. `vobAtIndexPath` is the inverse of
`vobIndexPath` this needed and the first caller of it.

**A locator that cannot locate says so.** `frameVob` and `framePoint` answer
`FrameFailure | null` instead of nothing. Every link of
`onFocus -> focusVob -> frameVob -> frameVobRef` was optional-chained, so a null
anywhere was a no-op with no error — which is how a locator that had stopped
working went a whole session unreported. `no-scene` and `not-drawn` are told
apart because only one of them is a defect. Note the trap the first attempt fell
into: `frameVobRef.current?.(vob) ?? 'no-scene'` is wrong, because `null` is what
*success* answers and `??` would turn every landed jump into a reported failure.

**A bound taken from ZenKit's documentation rather than from a `normalizeWorld`
sweep is a live refusal risk, not a cautious default.** `zCVobSound.volume`
shipped `max: 100` on ZenKit's "percent (0-100)" wording while retail NewWorld
holds 130 and 150 — an edit refused on a value the corpus contains. Every bound
in the catalogue is now measured or derived from the packed layout; the next one
added owes the same sweep. `coneAngle`'s 0-360 is the exception that proves it:
retail holds 0 on all 1,237 sound VOBs, so nothing tests the ceiling and nothing
refutes it either.

#### The VOBs with no visual, drawn (2026-09-10)

`buildInstancedVisuals` opens its loop with `if (name === '') continue`, and
that one line was **15,749 of the 41,393 retail VOBs, 38.0 %** — every sound,
light, zone, trigger, mover, code master, message filter, touch-damage volume,
startpoint and spot. Nothing was drawn where they stand, so `VobPicker` had no
pixel to write for them, `positionOf` answered null and the gizmo detached even
for one selected in the scene tree: placing a sound was typing three
coordinates, and the per-class hide switched off something that was never drawn.

**The criterion was the empty visual name, and since #249 it is "nothing else
draws this VOB".** Those are two causes rather than one. An empty name is what
"this VOB has no visual" is on disk and is the line `buildInstancedVisuals`
skips on. A `.TGA` or a `.PFX` is a *name* that resolves to no geometry, which
was deliberately excluded while a decal had no other picture; now it has one,
and both are marked — a decal's quad is the picture and the pip at its centre is
the handle, and a particle effect has only the pip. The one VOB left with
neither is a drawable *kind* of visual the VFS did not hold, which is a missing
asset rather than a class of object.

The colour then comes from the **visual** where there is one to read, because
the class does not say: every retail decal sits on a plain `zCVob`, so colouring
those by class would make 1,932 of them the same grey as everything
uncatalogued.

**A marker needed no new data.** `VobIndex` already carries a position and a
class for every VOB, `markerSprite` already builds the rimmed pip and
`SpawnOverlay` already draws a `THREE.Points` layer of them — so this is one
buffer and one draw call under the same mirrored root, with no binding change,
no IPC, no worker op and nothing that touches the `.zen` file. One shape at one
pixel size for all of them, and the colour is what tells a sound from a trigger:
a class table keyed by what the class *is* — sound, light, zone, trigger family,
named point, everything else — written into a `color` attribute so the whole
layer stays one draw. A class the table has never heard of still gets a marker,
because the table is a way of reading a world rather than a list of what a world
may contain.

**The pick is the waynet's pick.** The GPU id-pass draws instances and has
nothing to draw a marker into, and `THREE.Points.raycast`'s threshold is in
world units while the layer draws `sizeAttenuation: false` — the two reasons
`pickWaypoint` already exists. Its loop is now exported as `pickPoint` and both
layers project through it; 15,749 is five times the waynet's 2,959 and still one
loop, once per click. A click therefore asks the waynet, then the markers, then
the props, then the world mesh: the first two draw over the props, so picking
them later would mean clicking a dot you can see and selecting the wall behind
it.

**Marker visibility and distance are separate view options (#409).** VOB
markers have their own on/off toggle; Waynet keeps its existing toggle. Both
layers share an occlusion choice: **Occluded** (the default, depth-tested with
no pass through walls), **Faint** (a quarter-strength pass through walls under
the depth-tested pass), or **Fully visible** (full strength through walls).
The camera radius defaults to 100 metres, with 25, 50, 250, 500 and Unlimited
also offered. These are surface-local view settings; no world op or save is
involved. Spawns retain their separate visibility behavior.

**Shapes and waypoint facing (#408).** Lights draw sun-shaped markers;
particle visuals and `zCPFXController` draw diamonds, and other VOBs keep round
markers. VOB markers are 14 px; waypoint origins use 10 px reticles. One shared
white-and-black sprite atlas supplies these four shapes, retaining the existing
colours and dark rims. A per-point tile attribute is compacted with positions
and colours, so filtering cannot swap a light's shape onto a particle. Both
the solid and faint materials use the same sprite shader.

Waypoint arrows are solid 3D geometry: a 70 cm shaft and 30 cm cone, one metre
from origin to tip. A shared instanced mesh rotates local +Y onto the stored
`directions` vector in all three axes, not onto a waynet edge. The scene root
performs the usual X mirror and centimetre conversion exactly once. Their
world size is fixed, so distance scales them and an end-on view shows the cone
instead of a billboard. A zero direction has only the origin reticle.
The solid and faint arrow meshes share geometry, instance matrices and colours;
range changes compact the same waypoint IDs used for picking. Poses rebuild
when positions or directions refresh, or range membership changes; camera
movement alone does not rotate arrows or rewrite unchanged poses.
The browser regression reads real framebuffer pixels to verify perspective
scaling, end-on foreshortening, mirrored facing, changed directions after
reopening and clicking the 3D head away from its origin. Native world loading
remains the real-Electron suite's responsibility.

VOB markers compact only the enabled, class-visible, in-range positions.
Waypoints keep their shared position buffer and filter point and edge indices;
an edge draws only when both endpoints are in range. The camera is converted
through the scene root's inverse to ZenGin centimetres, so distance is a sphere
in the same space as the positions. Camera movement and live object movement
refresh the range; the faint and solid passes share the filtered geometry.

The pick uses that same range. In Occluded and Faint modes it also checks a ray
against the world mesh and visible instanced props, stopping 10 cm short of the
marker so the floor does not hide a startpoint standing on it. Fully visible
mode allows picking through walls. Class-hidden props do not block the ray.
This is a geometry test, not a texture-alpha test. Scene-tree selection and
gizmo positions remain available for hidden and out-of-range objects.
Waypoint labels use the range-filtered candidates and test the capped label
set against the world mesh in Occluded and Faint modes; props are excluded
from this per-frame label test to avoid instanced raycasts in the draw loop.

**The layer draws only what the class filter left on, and hands the pick exactly
that.** A `Points` layer has no per-vertex "skip" — the instanced meshes push a
hidden instance out of the clip volume in their own vertex shader, and there is
no shader of ours here — so `setHidden` *compacts* the drawn markers to the
front of the buffer. That is what makes the pick agree with the picture by
construction rather than by two code paths agreeing, and it is what finally
gives the hide something to hide for these classes.

**`positionOf` falls back to the marker, which inverts the rule `anchorOf` and
`centroidOf` used to document.** Their comments said a VOB with no instance has
no position at all and named a sound VOB as the case; what they were protecting
is that a gizmo must not be dragged away from a selection full of VOBs it could
have stood on, and that survives — the set they step over is down to the decal
and the particle effect. `moveVob` writes the marker as well, so the gizmo's
live preview, a committed move, an undo and a redo all reach it through the one
call they already made. A **rotation** has no marker half on purpose: a dot has
no orientation to draw, so there is nothing a turn would change on screen, and
the op is still built from the index where the rotation lives.

**The index reaches the viewport through a ref, not a dependency.** A structural
op refreshes the summary one commit *before* the new `visuals` arrive, so taking
both as dependencies of the scene effect would rebuild 31 MB of buffers twice
per placement. `SceneHost` builds the layer beside the instances and the effect
re-runs on `visuals`, which is when the fresh index is read — the same window in
which the instance ids are momentarily the old ones.

**What is still not settled is what it should look like.** One shape for every
class is a decision by omission, and nothing has answered whether 15,749 dots
at once is the right default in a world that size — the per-class hide is the
only control over it, which is at least a control the old behaviour did not
have.

#### How far the selection reaches (2026-09-11)

A marker says where a VOB is, and for one family that is the smaller half of
the fact: a `zCVobSound` **is** its `radius` and a `zCVobLight` **is** its
`range`, so tuning either was still a save-and-play loop with the marker on
screen. `VobExtentOverlay` draws that reach as a wireframe sphere at the
selected VOB.

**It costs no new data and no new call.** `radius` and `range` are catalogued
class fields and already cross on the `getVobProps` read the property grid
makes whenever the selection changes; `vobExtentOf` (zen-world) is the lookup
that turns a class name and those props into a radius, and the renderer only
draws. A unit sphere is built once and scaled per selection rather than rebuilt
per radius.

**And a box where the extent IS a box (2026-09-11, maintainer; #248).** A zone's or
a trigger's volume is its bounding box, which the columnar index has no column
for. The two ways to draw one were a new index column — 41,393 × 6 floats paid
by every world load — and a per-selection fetch. The maintainer chose the fetch, and it
turned out to cost nothing new either: `getVobProps` now answers `bbox` beside
`class`, so the read the grid already makes on every selection change carries
it. Neither is a *property* — the dump keeps both on the VOB entry rather than
inside `props` — which is why both are set in `GetVobProps` rather than in the
shared `VobProps`.

`BOX_EXTENT_KINDS` (zen-world) is the list: the three placed zones and the
trigger family, `zCMover` and `oCTouchDamage` with it, and the `…Default` zone
variants out for the reason they are out of `CLASS_FIELDS`. A box is refused
when it is not six finite numbers or encloses nothing on any axis — a zone flat
in one axis is a plane with no inside, and a malformed box is a read that went
wrong rather than a volume of zero.

**Two facts the shapes do not share.** A box carries its own position and a
radius does not: six world-space numbers already say where the volume is, so a
box drawn at the VOB would sit wherever that VOB's origin happens to be inside
its own volume — and a VOB the scene cannot place still gets its box, where it
gets no sphere. And `oCZoneMusic.ellipsoid` makes one box mean two shapes: the
ellipsoid is the sphere wireframe under the box's own uneven scale, which makes
it the one inscribed in that box rather than an approximation. `zCZoneZFog` has
no extent field at all, so its shape is its bbox like the others.

**And a light's `color` tints its own sphere (2026-09-12, maintainer; #248).** It
is the other half of what a light *is*, and unlike the two extents it is a tint
rather than a shape — so it rides the wireframe that is already there instead of
adding anything to the scene. It costs nothing new for the third time: `color`
is as catalogued a `zCVobLight` field as `range`, so it crosses on the same
`getVobProps` read.

`vobExtentOf` drops a colour the drawer cannot use and the sphere then keeps the
class palette: not four numbers, a channel outside 0-255, and **black** — which
is a legal value whose wireframe is invisible, and invisibility is the whole
complaint #248 exists to answer. The alpha is dropped always, because a light's
alpha is not its tint. The colour is read through sRGB, as every other authored
colour in this scene is.

A light is the one class whose volume leaves `VobMarkerLayer`'s palette, and
deliberately: there the colour *is* the datum rather than a code for the class,
and the marker inside the sphere still carries the palette, so nothing about
telling a light from a sound is lost.

**What a light's colour is not.** It is not a light in the scene. The viewport
is unlit on purpose — `MeshBasicMaterial` throughout, ZenGin's lighting baked
into the vertex colours, and brightness is `setExposure` rather than a lamp —
so a dynamic light would be added on top of its own baked contribution and draw
a room lit twice. Asked and answered 2026-09-12 (maintainer).

**The light preview, which is the rest of that question (#256, 2026-09-12).**
The maintainer took the smallest honest version: a World-bar toggle, **off by default**,
that lights the picture with the **selected** light and nothing else. What it is
is one additive term at the same fragment hook `exposeBakedLight` uses, applied
*after* the exposure multiply — the reach of one light drawn on the finished
picture, not a lighting model.

Three facts decided its shape, and each is a thing it deliberately does not do.
The room already contains this light's baked contribution, so the preview is
off until it is asked for and the picture nobody asked about is unchanged.
`MeshBasicMaterial` has no normal in its fragment shader, so there is no N·L
term: the falloff is distance only, squared, which reads as a lamp where a
linear ramp reads as a disc with an edge. And every light at once is past
three.js's forward per-material light budget and would want culling, while the
modder tuning one light wants that one — the same argument the range sphere
settled two sections up.

Two mechanics worth knowing before touching it. The fragment needs its own
world position and `MeshBasicMaterial` carries no such varying — three's
`worldpos_vertex` is compiled out unless an envmap, a shadow or transmission
asked for it — so the injection adds one, in both material kinds, with the
instance transform behind `#ifdef USE_INSTANCING` exactly as three's own chunk
does. And the uniforms are in **Three.js space**, metres with X mirrored, while
everything under the root is in ZenGin centimetres: a uniform is not a child of
anything, so `setLightPreview` applies `ROOT_MATRIX` itself. A range of zero is
the off state — one number the shader branches on, rather than a second uniform
saying whether the first counts. A light whose colour the reader dropped (black,
or malformed) previews white, because what the preview is for is the reach.

**The selection only, and attached only while it draws.** The three retail
worlds hold 1,237 sound VOBs between them, so every radius at once is a screen
of overlapping spheres; the modder tuning one sound wants that one. The
wireframe joins the scene root when it has something to show and leaves when it
does not — the root's children are what the world is made of, and a permanent
invisible node in it is one more thing every reader of the graph has to know to
skip. It never answers a raycast, so a click still reaches the VOB inside it.

#### The decals, drawn as themselves (2026-09-11)

`extractVisual` cannot turn a `.TGA` into geometry, so **1,932 decals and 1,391
particle effects** across the three retail worlds landed in `unresolvedByType`
and nothing was drawn where they stand. They are not missing assets: a `zCDecal`
**is** a flat texture of a stated size, and drawing it as one is the answer.

Three facts decide the shape, and all three were read out of OpenGothic, which
reimplements the ZenGin renderer rather than guessing at it:

- **`decalDimension` is a half extent.** OpenGothic builds the sprite at
  `2 * decal->dimension` and spans that -0.5..0.5, so the drawn quad is twice
  the stored value across. The doubling happens once, in
  `buildDecalBillboards`, so nothing downstream has to remember it.
- **A decal is not oriented by its VOB at all — it faces the camera.** The
  quad's axes come from the camera basis and the VOB's rotation is unused;
  `visualCamAlign` picks between a full billboard and a yaw-locked one. That is
  why this is a billboard in the vertex shader rather than a plane placed by an
  instance matrix: a fixed quad would be edge-on and invisible from half the
  angles a modder looks from.
- **`decalAlphaWeight` is a plain multiply on the texture's alpha.** The decal
  material is `alphaWeight = float(decal.alpha_weight)/255` and the fragment
  shader is `tex.a *= alphaWeight`. Per-VOB data against a material that is per
  texture, which is what a per-instance attribute is for — so it rides the group
  rather than splitting one, and the multiply goes in *before* the alpha test so
  a decal turned all the way down is discarded instead of drawn black.

**The size is per-VOB, so the index grew a side table for it.** A `zCDecal` is
one object per VOB rather than per name, so `decalDimension` is in no column and
no dictionary, and drawing 1,932 decals at their real size through `getVobProps`
would have been 1,932 round trips. `vobIndex` answers `decalVobs`,
`decalDimensions`, `decalAlphaWeights` and `decalAlphaFuncs` — sparse, since
95 % of a world is not a decal, which is 23 KB on a retail world against the
331 KB a dense column would cost. The weight is a **byte** across the boundary,
as the archive holds it; the divide by 255 happens once, in
`buildDecalBillboards`, beside the doubling and for the same reason.

The quads are grouped by **(texture, alphaFunc)**, one `InstancedMesh` each, for
the reason VOBs sharing a visual are instanced at all: 23 textures carry 1,405
decal VOBs on NewWorld, and a quad each would be 1,405 draw calls against a
budget under 1,500. The func is in the key because it is the blend, which makes
it material state rather than instance data (#262). That costs little, and it
was counted before it was built (`zenkit-node/scripts/check-decal-alpha-funcs.js`):
retail decals use four funcs — BLEND 906, ADD 866, NONE 159, MULTIPLY_ALT 1 —
and only eight textures carry more than one, so the three worlds draw 34 groups
where they drew 26 (NewWorld 29 for 23). The blend per func is OpenGothic's:
DEFAULT and NONE an alpha-tested cut-out at the world's 0.5, BLEND transparency,
ADD and SUBTRACT additive, MULTIPLY source × destination and MULTIPLY_ALT twice
that. The material is made by `WorldScene`, one per (texture, func), and goes
through the same texture slot every other one does, so a decal's `.TGA` loads
by the path that was already loading the world's and decodes once however many
funcs draw it. Depth-write-off whatever the func, because a decal sits on the
surface it decorates.

**The quad is the picture and never the handle.** It does not enter the GPU id
pass: that pass draws instances through its own material, and a billboard there
would be a third shader variant of it whose only job is to agree with this one.
The pick, the gizmo and `positionOf` come from the marker at the decal's centre
instead — which is why a decal is now marked, and why `moveVob` writes the quad
and the marker together rather than one or the other.

**A particle effect is the same shape of thing, and is drawn as one.** A `.PFX`
is not a file the VFS resolves: the world carries a name and the definition is
an `INSTANCE … (C_PARTICLEFX)` in script source (`docs/plans/level-editor.md`
§16.45, #410). The editor joins the two through the project index — name → file,
then `file:read` and the existing instance reader — and draws the fields the
definition states: one camera-facing textured quad per live particle, born at
the rate the instance names, living the lifetime it names, growing toward
`visSizeEndScale` and ramping between its colour keys, with the alpha fade
OpenGothic's emitter applies. It is a plausible picture of a definition, not the
engine's particle system: no emitter volume, no direction, no collision, no
`zCEffect` chaining, no controller state, and nothing written to the `.zen`.
A VOB whose effect the project does not declare keeps its marker, which is also
the handle for every VOB that is drawn this way.

**Four of a decal's seven fields are invisible, all four for a settled reason.**
`decalDimension`, `decalAlphaWeight` and `decalAlphaFunc` are drawn. `decalTwoSided` cannot come
up, since a billboard is never seen from behind, and `decalIgnoreDaylight` is
about a lighting model the viewport does not have. **`decalOffset` is read by
nothing in OpenGothic**, so there is no reference reading to copy and drawing it
would be an invention. `decalTextureAnimFps` wants a numbered texture series
and a frame clock, which is a texture-pipeline feature. None of the seven has
an engine witness (`docs/plans/level-editor.md` §16.41 row 1), so what is drawn
is OpenGothic's reading of each field, not a played one.

---

## 8. Daedalus integration — open question 4

**In-process library, no LSP.** The parser already runs in this app with a
worker pool, crash budget, and project-wide semantic models; an LSP would add
serialization and process management to reach code we own in the same
runtime. (If an external-editor story is ever wanted, an LSP can wrap the
same analysis layer later.)

- `zen-world/analysis/` consumes the **parser's semantic model** (keeping
  `daedalus-parser` game-agnostic): extracts `Wld_InsertNpc`/`Wld_InsertItem`
  call sites, `TA_*` routine windows, `B_SetNpcVisual` chains,
  `Npc_ExchangeRoutine` sites. Statically unresolvable call sites (loops,
  `Hlp_Random`, guild/distance conditions) are **marked dynamic and excluded**
  from rendering and conflict checks — never guessed (hard rule from brief
  §5.1).
- **`WorldState` is an explicit object from day one** (brief §5.2 mandate):
  Phase 1 constructs only the constant start state, but every evaluation
  (time slider, spawn resolution, conflict checks) takes it as a parameter,
  so the scenario-context extension later swaps the object, not the logic.
- Cross-validation (waypoint existence both directions, freepoint-vs-waypoint
  spawns, duplicate NPC IDs, orphaned waypoints) feeds the existing problems
  panel; markers in the viewport drive the camera to the offending
  VOB/waypoint, mirroring the brief's "spatial, pre-compile" validation
  decision for portals.

#### Where it actually landed, and why not `zen-world/analysis/` (Phase 1c, 2026-08-29 to 09-02)

The bullets above are the Phase 1a design. The extraction did not go into
`zen-world/analysis/`: it is in the main process, in
`src/main/utils/semanticMetadataUtils.ts`, riding the `MetadataWorkerPool` pass
inside `buildProjectIndex` over the one whole-project model list
`fileModelsForSiteIndexes`. That pass is the only one that sees **every** file —
the renderer's `parsedFiles` is capped at `PARSED_FILES_CAP = 512` — and an
index that silently misses files under-reports every question asked of it.
Everything else in the bullets holds: `daedalus-parser` stays game-agnostic, the
excluded-never-guessed rule is enforced at each extractor, and `WorldState`'s
role is played by the time/state lens below.

Seven `ProjectIndex` fields carry the overlay, all built in that pass, all
reaching the renderer through `projectStore`:

| Field | Carries | Renderer |
|---|---|---|
| `waypointSites` | every waypoint-taking external's call site (pre-1c, §7) | `waypointSiteIndex` |
| `spawnSites` | flat `SpawnSite[]` — instance, spawn point, file, function, 1-based line | `spawnSiteIndex` |
| `routineSites` | every `TA`-family entry — window, waypoint, call location | `routineSiteIndex` |
| `routinesByNpc` | instance → the `daily_routine` it declares | `routineNpcIndex` |
| `routineStatesByNpc` | instance → `{ id, states: state → routine function }` | `routineStateIndex` |
| `exchangeSites` | literal-state `Npc_ExchangeRoutine` / `B_StartOtherRoutine` calls | `exchangeSiteIndex` |
| `routineLayouts` | UPPERCASED routine-carrying callee → where its window and waypoint sit, plus its declared spelling | `routineLayoutIndex` |

Every name in every one of them is UPPERCASED at extraction, and every lookup
uppercases to match. `spawnSites` is deliberately flat and deliberately not a
widening of `waypointSites`: a spawn is not a routine, they answer different
questions about the same waypoint, and the two consumers key it differently
(by instance, and by point). A site is kept only when argument 0 is a bare
identifier *and* argument 1 is a string literal, and the two spawn externals are
read from their own set rather than from `ENGINE_EXTERNAL_WAYPOINT_ARG_INDEX` —
every other entry there acts on `self` and would index a mover as a spawn.

Consumers, all one-way from the index: `SpawnOverlay` and `WaypointLabelLayer`
(`src/renderer/world/`), `routineSchedule.ts` (`src/renderer/routines/`, pure —
the split `quest/domain` and `problems/domain` keep), `duplicateSpawnRule`
(`problems/domain/rules/`), `WaypointPanel`, `npcWorldJump.ts`,
`components/world/insertNpcScript.ts`, and the routine editor
(`components/RoutineEditor.tsx`, `docs/plans/npc-editor.md` §6), which reads
`routineLayouts` to rewrite a `TA_*` call in its own layout and `exchangeSites`
to say which calls switch an NPC to a variant.

**A file's share of the index is re-read when it changes (#319).** A save from
the routine editor, and a `.d` file changed, added or removed outside the
editor (`useFileWatcher`), ask main for that file's share
(`project:indexFile`, run through `indexFile` with the renderer's
`routineLayouts`, since the wrappers a routine calls live in another file):
its routine, spawn and exchange sites, off a clean parse only as at load, and
the instances it declares. `projectStore.reindexFiles` replaces that file's
entries in `routineSiteIndex`, `spawnSiteIndex` and `exchangeSiteIndex`,
re-reads which NPCs it declares (the load's rule — parent C_NPC or a prototype
reaching it, or a `daily_routine`) into `npcFileIndex`, `npcIdIndex` and
`routineNpcIndex`, and derives `routineStateIndex` again over every file with
`routineStatesOf` (`src/shared/routineStates.ts`, the rule main runs at load),
since a variant may sit in another file than its NPC — which is why the index
carries `npcIds`. A watcher batch is one read per unique path and one store
update; a removed file is dropped without a read.

What still waits for the next load: `routineLayouts` (a wrapper added since is
not followed), `voiceIds`, `waypointSites`, `functions` and `parseErrors`; and
an ordinary editor save, which the watcher suppresses as a self-write, so a
spawn or exchange call written from the dialog editor is not indexed until then.

#### The four derivation rules, and why each is what it is

**A wrapper's argument layout is found by following the call, not by parameter
names.** Retail never calls `TA_MIN` from a routine; it calls a `TA_*` wrapper,
and only the two engine externals have a signature anything can know —
`TA(self, start_h, stop_h, state, waypoint)` and `TA_MIN(self, start_h, start_m,
stop_h, stop_m, state, waypoint)`, already rows 4 and 6 of the measured
`ENGINE_EXTERNAL_WAYPOINT_ARG_INDEX`. Keying on parameters *named* `start_h`
would be a convention nothing here has measured and it fails **silently and
totally**: a mod spelling them differently yields zero entries and no error. So
`buildRoutineParamIndex` reads which of a wrapper's parameters land in the time
slots of a carrier it already knows — that *is* the layout — and sweeps to a
fixed point, so a wrapper around a wrapper resolves. It assumes only that a
wrapper passes its parameters through, which is the one thing a wrapper can do
with them. A wrapper that hardcodes its window does not resolve, and is
reported rather than dropped.

**A routine variant is enumerated by the engine's name rule, not by exchange
sites.** `Npc_ExchangeRoutine(npc, "X")` runs `RTN_X_<id>`, where `id` is the
C_NPC instance's `id` field — engine behavior, grounded the way the waypoint-
externals table is. `routineStatesByNpc` matches the routine functions already
in `routineSites` against `RTN_<state>_<id>`, splitting on the *known* id rather
than guessing where the state name ends, so a state name with underscores or
digits parses. The cost is listing variants nothing in the scripts triggers; for
a lens that is the point, not a defect — an exchange-site enumeration would miss
every variant reached through a variable or a concatenation. `GlobalInstance.npcId`
is what makes it possible (`declaration-visitor.ts`, `extractNpcId`, read exactly
as `dailyRoutine` is: `id = <integer literal>`, a leading `-` included, anything
else `undefined`).

**A day is minutes since midnight, and a window is half-open.** Times normalize
at extraction, hour 24 to 0, which is what makes retail's `(06,00,24,00)` +
`(24,00,06,00)` pair partition the day exactly once instead of colliding on
minute 0. A zero-length window is the whole day — `TA_Stand_WP(00,00,00,00,…)`,
the idiom for a one-entry routine. `placementsAt` returns **every** entry in
force at a minute, never one: nothing in the format, in ZenKit or in this repo
says which the engine picks when two windows overlap, so a precedence would be a
rule the game does not have.

**An empty index means nothing is known, never that nothing is legal.** It is
the same rule `assertApplyOpsRequest` follows from the other side (`AGENTS.md`),
and it decides the UI: an empty `entries` is ambiguous between a hole in the day
and a routine that was never read; the *Spawns* toggle is offered with an empty
index, because a missing button cannot tell anybody the difference between no
project open and no spawn here; an instance the index does not know is a
**warning**, never a refusal. What no extractor can do is tell an instance name
from a `var` holding one, or resolve a constant hour or a constant id — those
are symbol questions and the main process holds no semantic model.

#### What the indexes see — measured against `mdk/Content` (2026-08-30, 2026-09-02)

Two parser defects were found by measuring rather than by reading, and both are
fixed; the numbers are what the fixes are worth.

- **Spawns: 3,976 of the 3,978 calls retail writes.** The two missed are
  `Externals.d`'s prototype declarations, which the counting script's regex
  cannot tell from a call. Before the fix it was 71%, and the loss was whole
  files rather than a scatter — `B_Enter_NewWorld.d` (400 calls),
  `B_Enter_OldWorld.d` (302), every `EVT_*.d`: **`DialogFunction.callSites`
  carried only a body's top-level calls**, so a spawn inside an `if` was not a
  call site at all. `shouldSkipChildren` now sweeps a skipped subtree for
  `call_expression` nodes and records each through `recordCallSite`; only the
  call record is taken, so `ConditionalAction` is still the one thing built from
  an `if` and round-trip fidelity is untouched.
- **Routines: 6,215 of the 6,275 `TA`-family calls (99%), all 60 wrapper callees
  resolved.** Before the fix it was 81%, and the missing fifth was **one file** —
  `Story/NPC/DMT_DementorAmbient.d`, 1,128 entries — which yielded no model at
  all because its `PROTOTYPE` body calls a function and the grammar's
  `prototype_declaration` took a `class_body`. It now takes `$.block`, as
  `instance_declaration` already did. The 60 left are `AI/Human/TA.d`'s own
  wrapper bodies (58, which is what a wrapper is and never an entry) and
  `BDT_1020_Wegelagerer.d` writing a `TA_Guard_Passage` pair in an *instance*
  body (2 — the extractor walks `functions` only).
- **Duplicate spawns: dialog is the discriminator, and it is the whole rule.**
  Unconditioned, "same NPC at two distinct points" fires 103 times, and nearly
  every one is a monster template — `Draconian` at 186 points, `Wolf` at 49 —
  which is how the game is built. Nothing in `ProjectIndex` separates a
  character from a template by instance alone (monsters are `C_NPC` instances
  too; all 961 spawned instances are in `npcs`). Requiring dialog takes the same
  corpus to **4**, all four story relocations. `dialogsByNpc` keys every C_NPC
  with an empty array, so the array's *length* is the test, never the key's
  presence.
- **Gap and overlap are how the game is built, at the margin only.** Of 1,154
  routines with an indexed entry, 1,143 cover the day exactly once; 11 leave one
  hole and 8 cover a window twice. No tail. `coverageOf` computes the
  distribution — a minute at a time, 1,440 counters, because the day is a circle
  and every wrap-around case an interval merge must get right is one this cannot
  get wrong — and **no gap rule was written on it**, on the §16.22
  precedent: the number comes first, and the number is allowed to kill the
  check, as the occupancy measurement's did.
- **States are events, not chapters.** 271 of the 663 NPCs with a declared
  routine have at least one variant (every one of the 663 has a literal id);
  **182 distinct state names, 501 NPC×state pairs**, of which 70 shared names
  carry 389 (78%) and 112 names reach one NPC only. The head is `START` (69),
  `TOT` (34), `SHIPFREE`, `FOLLOW`, `SHIP`, `WAITFORSHIP`. **No `KAPITEL*` state
  exists in retail** — the chapter is a spawn guard, never a routine name, which
  is why the picker's default is *Declared* and not "Chapter 1".
- **Exchange sites resolve 14% today.** 672 calls, 670 with a literal state. By
  target: 94 name an instance and all 94 resolve; 324 target `self` (48%,
  resolvable through the enclosing dialog's `npc` — a derivation nothing has
  needed yet); 252 target a local `var C_NPC` alias, 139 distinct names, a
  symbol question. Drift by name: 3 states triggered that no variant is written
  for, 12 written that nothing triggers by literal.

The instruments are `daedalus-dialog-editor/scripts/check-spawn-occupancy.js`,
`check-routine-coverage.js` and `check-routine-states.js`. `mdk/Content` is the
gitignored copy `environment-hazards.md` says is not retail-equivalent for
*compiling*; for an index count that does not matter.

#### The time and state controls are a lens, never an evaluator

The editor cannot know what state a playthrough is in, and the main process
holds no semantic model to evaluate a guard against. A *State* pick means "draw
the day as if this state were active", never "the game reaches this state" — and
that is what keeps it cheap: a lens needs an index and a resolution rule, not an
interpreter. The control chain is *Spawns → Time → State*, each meaningful only
given the one before, and switching an outer one off clears the inner: a filter
that survives behind a hidden control is one nobody can see.

**The weaker fact must never be able to read as the stronger one.** It is the
single decision the surface repeats, in four places:

- A minute splits the NPCs three ways, and only one is a position the scripts
  state. A routine covering the minute is a *placement*; a routine with a hole
  there, and an NPC declaring no `daily_routine` at all, are only their static
  spawn — the point they were *inserted* at, which is not a claim about this
  minute. `placementWaypointsAt` returns two lists and the overlay draws the
  fallback smaller, dimmer, in `UNPLACED` grey. This is also what keeps a
  coverage gap visible as grey markers rather than as an empty world nothing
  explains.
- A chosen state resolves the NPCs that *have* that variant and leaves everyone
  else on their declared day, so the picker ships a **reach readout** beside it —
  the NPC count the state resolved against the count it could have. *State: TOT*
  alone reads as "the world is in TOT". The readout counts NPCs, not markers:
  one point carries many.
- Null is the slider **off**, not midnight — where an NPC stands at 00:00 is
  something the routines answer and "no time chosen" is not, so the two cannot
  share a value. It opens at 08:00, because a slider opening on a sparse hour
  reads as a broken layer.
- A labelled point names the NPCs a *routine* puts there; an NPC merely inserted
  at that point keeps his own marker in the unknown layer rather than joining the
  label.

One marker per point throughout — nine NPCs on a waypoint are nine vertices in
the same place, and the scripts give no per-NPC offset, so the 175 distinct NPCs
on `NW_CITY_ENTRANCE_01` would need 175 invented positions. Who is standing
there is the waypoint panel's answer, and the label draws `<first> +174`
alphabetically (the sort is not cosmetic, or which name is drawn would depend on
enumeration order).

**Three drawing decisions worth not rediscovering.** The dummy is an
`InstancedMesh` capsule authored in ZenGin centimetres, depth-**tested**, with
the flat 9 px `sizeAttenuation: false` dot kept underneath it: the dot draws
through walls on purpose (a spawn inside a building is the one worth looking at)
and stays findable with the whole world in frame, which a body that shrinks with
distance is not. Its buffers are allocated once at the waynet's size and drawn
with `drawRange` / `.count`, because the slider rewrites both sets on every tick
of a drag and replacing an attribute orphans its GPU buffer each time —
`WebGLAttributes` frees one on the attribute's own dispose event, which a
replaced attribute never fires. And the known/unknown split is a per-instance
colour, **`instanceColor` alone**: adding `vertexColors: true` declares
`attribute vec3 color` in the vertex shader, an attribute a capsule has not got
and `MeshBasicMaterial` cannot default (`defaultAttributeValues` is
`ShaderMaterial`'s alone), so every dummy draws black. No colour assertion can
catch it — `getColorAt` reads the buffer, never the shader — so the regression
test asserts the material contract instead.

**The waypoint label layer is DOM, not Three.js.** There is no text anywhere in
this scene — no sprite, no canvas texture, no SDF font — so every option was new
infrastructure and the cheapest that is also the most legible is HTML over the
canvas; the renderer's CSP allows `style-src 'unsafe-inline'`
(`security-model.md`), which puts the transform straight on the element. Two
consequences: the viewport host is `position: relative`, or labels resolve
against the page; and nothing in the layer takes pointer events, or a label over
a dot would make the waypoint you are looking at the one you cannot select.
`chooseWaypointLabels` is `pickWaypoint`'s projection guard for guard (a
non-positive `w` is dropped, never divided) and caps at the nearest 24, so the
DOM write side does not grow with the world. The layer takes an
`occupantsAt(waypoint)` **callback** rather than a list: it is built once per
world while the occupancy under it changes on every tick, every state pick and
every rebuild of the spawn overlay.

`SpawnOverlay` cannot draw the waynet payload buffer the way `WaynetOverlay`
does — its markers are a subset — so it copies positions and keeps the waypoint
each stands on, which is why it has a `refresh()` the viewport calls beside the
waynet's on every applied waynet op. A spawn point the world has not got is
**dropped**, not drawn at the origin; the honest report for it is
`waypointNotInWorld`'s. And `setTime(minute, state)` is re-applied on the
overlay's rebuild dependencies, or a structural op silently resets an open
slider to no time at all.

#### Authoring into a file the editor is not editing — Insert NPC (2026-09-02)

The first write the editor makes outside the file it has open. `STARTUP_<world>`
is a *function*, not a file: retail has one `Content\Story\Startup.d` (4,801
lines, 2,356 `Wld_InsertNpc`) and `STARTUP_NewWorld()` holds no spawn itself, it
calls eight `_Part_` siblings. **The append goes to `STARTUP_<world>` anyway** —
picking a part would be a guess, and a spawn appended after the parts still
runs. `INIT_` is refused outright: it runs on every load, `STARTUP_` once, and
`Wld_InsertNpc` belongs in the former.

**The write is a text-level splice, not a regenerate, and that is a measured
decision.** Regenerating retail's `Startup.d` is not byte-identical: 4,801 lines
in, 3,944 out. Three differences, all cosmetic and all everywhere — blank lines
inside and between functions are dropped, a trailing `// comment` after a
statement moves onto its own line, and every `Wld_InsertNpc (X,"WP")` is
re-emitted as `Wld_InsertNpc (X, "WP")`; a block comment inside a function also
gains a tab per line. So a regenerate-and-save to add one spawn would rewrite
4,788 of 4,802 lines. `AppendInsertNpcFlow` is therefore `SaveFileFlow`'s shape
with no generate step: path-validate → read through `FileService` (its encoding
detection is what makes the write-back byte-faithful) → parse the bytes just
read → refuse on `hasErrors` → find the function case-insensitively → splice one
line before its closing `};`, in the file's own line ending and the indent of
the body's first indented line → write with the version that read returned → `notifySelfWrite`.
`DialogFunction` gained a `range` for it, as constants, variables and instances
already had.

**The flow's version guard covers only its own read.** The flow reads
immediately before writing, so its `expectedVersion` closes the race between
*that* read and the write. The dialog editor's open model carries its own
`diskVersion` (#378), so a `saveFile` from a model parsed before the spawn landed
is refused as an external modification rather than dropping the spawn — but that
lands the user in the conflict dialog. The friendly protection is renderer-side,
because main has no notion of which files the editor holds open: refuse when the
file is open and dirty (naming it), and on
success run the open slot through `fileStore.reloadFile` — the watcher's own
external-change path, and the only reload there is, since `notifySelfWrite` has
silenced the watcher for that write. `projectStore.addSpawnSite` and
`updateFileModel` then keep the index and the cached model current without a
reparse; the IPC's success is the fact.

The validator refuses a non-identifier instance and a waypoint containing `"` or
a line break, because both are spliced into source verbatim. Everything else is
a warning: an instance `npcList` does not know, and a site `spawnSiteIndex`
already holds for the same instance on the same point (retail spawns the same
NPC on a point more than once across chapters), where the confirm turns into
*Insert anyway*. A refusal *after* the waypoint op says so — "Waypoint X was
added, but …" — rather than hiding the half-state.

#### Opening the world an NPC lives in (2026-09-08)

The last piece of the Insert-NPC slicing, and it needed no setting of its own.
The dialog editor's *Show in World* already read the `.ZEN` an NPC lives in off
the spawn site's own function name — `STARTUP_NEWWORLD` names `NEWWORLD.ZEN`,
`null` for a helper that does not follow the convention — and said it in a
tooltip it could not act on. What turned that into a click is world discovery
(§16.31): the project's asset sources already say where worlds are, so a name
resolves to a path through the same `listWorlds` scan the world picker lists.
The `SettingsService` world-directory entry the card was written around would
have been a second answer to a question the project file had since answered.

Three sides, each doing only what it can: `npcJumpPlan` answers *jump*, *open*
or *why not* (`npcWorldJump.ts`, pure); the dialog editor puts the world's name
on the focus request it already sends (`WorldFocus.inWorld`); the World surface
resolves it, opens it, and jumps. The jump after such an open cannot be made
inline and cannot go back through `requestFocus` — React commits the open's
mesh and visuals on a task of its own, so the viewport that owns the camera is
not mounted yet, and a store update renders at sync priority and can skip the
`setWaynet` the same open just made. It is a `useState`, which lands in the
same batch as the open's own: one render, one commit, and the effect runs with
the world on screen and its waynet in hand.

Two answers stay out of reach for the same reason as before, and neither is
this card's: a point missing from the very world its site names stays a
disabled reason rather than an open that would find it missing again, and *"no
such waypoint anywhere"* still needs an index of worlds the editor does not
hold — it holds one world at a time.

#### What Phase 1c does not reach, and what each would need

- **NPC and item *visuals*.** §11's "NPC/item rendering" reads as the actual
  mesh, and the data does not exist: `ProjectIndex` carries `npcs` and
  `npcPrototypes` as name strings only, so the `B_SetNpcVisual` chain has nothing
  to walk. Closing it needs a pass over instance bodies, or a semantic model in
  main that `AGENTS.md` records the main process deliberately not having. The
  dummy is the answer to that gap, not a placeholder waiting on it.
- **Occupancy is dead** — measured, a cliff and no tail (§16.22 q4). **Gap and
  overlap survived the measurement**, and have since parted: the overlap is a
  minute the scripts do not determine, which left only the saying, and it
  **landed 2026-09-12 as a warning** (#235) over `coverageOf` — any minute
  covered twice is one finding, because a precedence between two `TA` entries
  would be a rule the game does not have. The gap is legal — the schedule
  falls back to the static spawn — and retail's eleven holes run 7 to 720
  minutes with no cliff to cut at, so there is no gap rule (#236).
  `coverageOf` and its script compute what both rest on.
- **Chapter-conditional presence.** `B_Enter_OldWorld.d`'s 302 spawns are one
  `if (Kapitel …)` after another, indexed since the nested-call fix but drawn
  unconditionally at every minute and every state. It needs the guard, and
  `recordCallSite` keeps no condition context — a parser widening (the enclosing
  guard chain on a call site) plus a literal-only evaluation in main. **Measure
  first, §16.22's manner:** of the 3,976 indexed sites, how many sit under any
  guard, and how many of those guards are pure `KAPITEL <op> <literal>` chains. A
  cliff makes a *Chapter* filter a second dimension of the same lens — one
  control stack, not two; a tail makes the honest UI a "conditional" marker
  *style*, never an evaluated one.
- **Highlighting what a state *changed*** — "which NPCs does this state move, and
  from where" is probably the most useful question in the feature, and it wants a
  third marker colour the layer has not got: the colour channel already carries
  the known/unknown split. A real slice, not a tweak.
- **The `self` exchange-target derivation** (324 sites, 48%) through the
  enclosing dialog's `npc`, and the "what triggers this state" jump that
  `exchangeSites` is the ground truth for. Both are real; neither has a consumer,
  and an API grown for a call site that does not exist is the thing this section
  has declined four times.
- **The facing of a dummy is unverified twice over, and nothing reads it.**
  `WaynetPayload.directions` has crossed the binding since Phase 1a and no
  consumer has ever confirmed what the vector means. On top of that the layer
  hangs under the mirrored root: `ROOT_MATRIX` negates X and a quaternion cannot
  carry a mirror (`coords/index.ts` drops it silently), so a per-instance matrix
  comes out rotated *and* reflected and a facing that looks plausible can still
  be wrong. The dummy is symmetric and writes no rotation, so it claims nothing
  it cannot back. Same answer as §16.4's: Spacer.
- **`pickWaypoint` projects waypoint origins with an 8 px radius**, so up close
  the clickable spot is at a dummy's feet and clicking its chest selects nothing.
  Worth knowing before it is filed as a bug.

**None of the overlay is witnessed on screen.** The browser harness has no world
— `openWorld` is refused there by design, so `summary` is never set and the World
bar never renders — which puts every toggle out of Playwright's reach. Jest pins
the scene graph, the schedule arithmetic, the label text and the toolbar wiring;
that the markers *move* when the slider or the state changes is unwitnessed, and
it is the same wall `world-render.spec.ts` exists on the other side of, not a new
one.

**The editor keeps its own structural copy of `GlobalInstance`** in
`src/shared/types.ts`, so a new instance field has to be added in both places or
the extractor does not compile. Worth knowing before the next one.

---

## 9. Project file and asset sources — settled 2026-09-03

A JSON project file, e.g. `myworld.gothicproject.json`, committed with the
mod's content:

```jsonc
{
  "version": 1,
  "target": "g2-notr",              // g1 | g2 | g2-notr — explicit, never guessed
  "scriptsRoot": ".",
  "worlds": [{
    "name": "NewWorld",
    "parts": [{ "path": "./Worlds/NEWWORLD.ZEN", "role": "main" },
              { "path": "./Worlds/NEWWORLD_PART_*.ZEN", "role": "part" }]
  }],
  "assetSources": [".", "C:/Games/Gothic II"],
  "gmbtProjectDir": "./gmbt"        // optional — the folder holding a .gmbt.yml
}
```

The ordered `assetSources` list supports up to 128 entries, with each configured
path limited to 4096 characters. Relative paths resolve against
the project-file directory; absolute paths are preserved. The project root is
required but may be reordered, and later entries override earlier entries.
Recognized Gothic installations expand through the archive/compiled-data
rules, while ordinary directories mount directly. The resolved mounts are
shared by world loading and the asset browser.

Every source is mounted **twice** — once into the merged namespace every read
goes through, once into a `Vfs` of its own so a listing can say where an entry
came from (§6, and `vfsList`'s `sources`). Measured on this repo's synthetic
worst case, two loose `_compiled` trees of 4,000 files sharing half their names
(2026-09-10, linux, warm cache):

| | one mount each | mounted twice |
|---|---|---|
| `openVfs` | 139–170 ms | 274–392 ms |
| resident after it | +2.2 MB | +3.4 MB |
| `vfsList /`, 6,000 entries | 11.8 ms | ~32 ms |

So roughly **2× the time, 1.55× the memory** on the mount that was already the
expensive one: `mount_host` walks a directory eagerly, while `mount_disk` on a
VDF is index-only, which is why archives beat loose trees by two orders of
magnitude in the first place (§3). Most of the listing's own share is the JS
array per entry rather than the lookup — pre-sizing that array took 45 ms back
to 32 — because the directory is resolved once per source and each child then
asked for by name, never a path walk per entry.

**On a retail install the cost is smaller in absolute terms and right at the
bar in ratio** (#239; 2026-10-12, Windows, warm cache). The mount list is what
the editor builds for this machine's Steam Gothic II, plus one mod: the six
VDFs, the three `_work/Data/*/_compiled` trees GMBT left there, and
`Data/ModVDF/BEPPO.mod` — ten sources. The baseline is this binding with the
second `mount_*` call removed and rebuilt, which is all the facet changed in
`openVfs`; `zenkit-node/scripts/bench-vfs-sources.js --install <dir> --mod
<file>` under `node --expose-gc`, four runs after and three before:

| | one mount each | mounted twice |
|---|---|---|
| `openVfs`, ten sources | 64–78 ms | 120–158 ms |
| resident after it | +2.1–2.3 MB | +4.5–4.8 MB |
| `vfsList /`, 145 entries | — | 0.3 ms |

About **1.9× the time and 2.1× the memory** — which is +60 ms and +2.5 MB on
a world open that takes seconds. Nearly all the time is the three loose trees
(20–38 ms each when mounted alone); a VDF costs 1–17 ms. The memory ratio
crossing 2× is what doubling an index costs, and building the per-source
mounts lazily on the browser's first provenance request would win back 2.5 MB,
so it is not done. The resident figure counts the trees, not the mapped
archive bytes, which nothing touches during a mount.

Opening a legacy folder atomically creates its v1 project file. Malformed or
ambiguous files block opening; missing or unreadable sources are skipped and
shown as persistent warnings naming the configured path. Dialog editing remains
available with no usable sources, while world opening asks the user to
configure one.

**The Gothic installation is machine-local again (2026-09-03, maintainer), and it
is not in this file.** §16.28 moved it into `assetSources`; that was wrong for
the one path that is a fact about the machine rather than about the mod — a
committed install path does not resolve on a collaborator's disk. It lives in
`SettingsService` as `gothicInstallPath`, is written only by a main-process
folder dialog (which is what lets it seed the path whitelist), and is
**mounted first, under every project's own sources**, so the mod overlays
retail exactly as it does in the engine. A project file that still carries an
install-shaped source hands it to the setting on the next open — the entry
stays where it is and is de-duplicated at mount time, so nothing is rewritten
and nothing is mounted twice. A set install that is missing or is not
install-shaped is a `gothic-install-unavailable` warning, and **opening a world
with none configured is refused with a message naming the setting**: every
visual and texture a Gothic world draws lives in the installation, so without
it a world opens white and empty, which is a silent failure worth turning into
a loud one. `OpenedProjectConfig.gothicInstallPath` carries the resolved path;
the Asset sources dialog shows it in its own section, saved through its own IPC
the moment it is chosen rather than with the list's draft.

**`gmbtProjectDir` (2026-09-03)** is the one other path the file carries, and
it is not an asset source: it is the working directory a `gmbt test` run reads
its `.gmbt.yml` from, so it is a field of its own rather than an entry in the
list. Optional, resolved the same way (relative against the project-file
directory, absolute preserved) and warned about the same way, with one extra
condition — a folder without a `.gmbt.yml` in it is a wrong path, not a GMBT
project. It is edited in the Asset sources dialog, below the list and outside
it, through the same native picker (which is what whitelists an absolute path
main-side) and under the same save-time rule: an absolute path must have been
picked, a relative one must stay inside the project. Until it resolves, the
World bar's quick-test button is disabled with a tooltip pointing at that
dialog. What the button then does is §16.29 of the plan.

**Detection from a GMBT project (2026-09-03).** A project folder that sits
inside a GMBT tree configures itself from the `.gmbt.yml` above it, which
already names the mod's asset folders, its Gothic root and its default world.
Detection walks up four levels. A *new* project file is seeded from it: the
project root, then `modFiles.assets` in the file's own mount order, then
`gothicRoot` only when that folder is install-shaped — all written
project-relative with forward slashes, so a detected folder is as committable
as a hand-written one. An *existing* file is never rewritten except to adopt a
`gmbtProjectDir` it does not name; its asset list's order is a decision the
user made, so what GMBT mounts and the list lacks is offered as a button in
the Asset sources dialog instead. The reader is a three-key subset of YAML,
not a dependency, and skips whatever it does not understand.

**An install a mod is built into mounts both halves.** `gothicAssetSources`
used to return the retail archives *or* the loose `_work/Data/*/_compiled`
trees; a GMBT-built install has both, and ZenGin reads the loose file first.
Since 2026-09-03 the mount order is archives, then whatever loose trees exist,
then the caller's mod sources — otherwise every asset a GMBT build just
compiled is invisible in the editor. A stock install has no `_work` and pays
nothing; the 2,170 ms measurement that motivated preferring archives was an
install with no archives at all, which still takes that path.

**What has not been compiled yet says so (#294).** The project root is always
a source, so the browser lists a mod's raw `.3DS`, `.ASC`, `.MMS` and `.TGA`
as they sit in its folders — and ZenKit reads only the compiled halves a GMBT
build writes into `_work/Data/*/_compiled`, so such a file previewed as
nothing, which read as "the tool is missing my assets". Each listing and each
search now asks `world:assetResolve` about its source files in one call
(`vfsResolve` per name), and `compileState` reads the answers: a name that
resolves to nothing, or only to itself — `vfsResolve` falls back to the name
as given — is **not compiled**, and its row, its tile and the preview panel say
so and name the GMBT build. A mesh stays placeable: the VOB names the source
file, as retail's do. `.MDS` is left out, since a model script compiles to an
`.MSB` nothing here resolves. The preview decodes a `.TGA` as a texture now,
by the source name the binding already maps to `-C.TEX`. The tag itself
compiles nothing.

**A raw `.3DS` is read anyway (#297).** When the binding extracts nothing for a
`.3DS` — no compiled half is mounted — the worker reads the file's bytes
(`vfsRead`) and `parse3ds` in `zen-world/src/assets/threeDs.ts` turns them into
the same `{ source, chunks }` a compiled mesh gives, so the merge, the preview,
the thumbnails, `visualBounds` for a placement's box and the viewport take it
unchanged; `extractVisualOrRaw3ds` is the one place that decides, and a
compiled half always wins. The conversion is **Y and Z swapped** — 3ds Max is
right-handed Z-up, ZenGin left-handed Y-up — which, being a mirror, also turns
Max's counter-clockwise faces into ZenGin's clockwise ones, so the face order is
kept; **V is flipped** (3DS bottom-left, Direct3D top-left); normals are
averaged per vertex, reversed from the right-hand cross because of that
winding. The winding was checked against how the editor draws retail meshes
(mirrored X, back faces culled). Bounds and V direction match the compiled
`.MRM` on every Archolos pair in the install (2026-10-09, §16.41 row 16).

**Every texture is uploaded unflipped (#368).** Decoded rows run top first, and
ZenGin's UVs put V = 0 at the top of the image — on the world mesh and on proto
meshes alike: retail `NW_NATURE_BUSH_01`'s lowest vertices carry V ≈ 0 and its
highest V ≈ −1. The world scene used to set `flipY`, which drew every alpha-cut
bush card upside down while its geometry stood upright; on terrain and rock the
flip did not show. The decal quad is the one surface whose UVs the editor
makes, so it carries V = 0 on its upper edge. The row keeps its "not compiled" tag and the preview says it is
showing the source. Models (`.ASC`) and raw textures (`.TGA`) are not read.

**And a button runs the compile (#296).** Once a source on screen is not
compiled, the browser offers **Compile**, which runs
`gmbt compile --full --noupdatesubtitles` in the project's `gmbtProjectDir` —
GMBT's own source (`Compile.cs`) is where the flags come from: only `--full`
passes `-zconvertall -ztexconvert` to the headless game, and a quick compile
leaves meshes for the game to convert on the fly. The dialog says first what
GMBT does to the install (it rebuilds what it manages in `_work/Data` from the
project's asset folders — environment-hazards.md, "GMBT empties `_work`").
Unlike the quick test it is **awaited**: `world:compileAssets` fails with GMBT's
exit code and the tail of its output, which the dialog shows. Before it — and
before a quick test — the worker **closes its VFS** (`releaseVfs`, the binding's
`closeVfs`): a live VFS holds every mounted file mapped, and Windows refuses
GMBT the `_Work` files it overwrites (#394). The next asset read remounts over
the same sources, lazily because `gmbt test` never says when its merge is done;
a mount maps the files that are there when it opens, so the remount is also what
shows a compile's output, and the world, its handle and its history stay as they
are. A read during the run itself remounts early and can take the lock back. `useAssetCatalog` then hands every VFS read out
afresh and rebuilds the thumbnail queue, so the listing, the tags, the preview
and a failed thumbnail all ask again, and the surface re-reads the world's
visuals so a VOB placed from the uncompiled source draws. One run at a time,
refused with no `gmbtProjectDir`, like the quick test.

**"Replace mesh…" rides on that compile (#419).** A VOB's mesh is a name, not a
blob — the geometry lives in the VFS — so replacing a prop's mesh is the compile
above plus, for a new name, the existing `SetVobProp.visual`. The Assets panel's
**Replace mesh…** is the seam between them: main shows the file dialog for a
`.3DS` (`world:importMesh`, no payload, so the renderer never names a path to
write) and `meshImport.ts` copies it into the GMBT project's **last asset folder
in mount order**, under `Meshes/`, with every texture it names that lies beside
it under `Textures/`; a name the folder already keeps, in any subfolder, is
overwritten in place after a confirm rather than duplicated, because the VFS is
one namespace by file name. Then the compile runs, and once it has finished the
selection is given the bare upper-cased source name (`NW_CRATE.3DS`, as retail
stores it) in one batch — the box refitted from the compiled mesh, one undo
entry. `meshVisualTargets` (zen-world) picks who takes it: only a VOB whose
visual already is a static mesh (`MULTI_RESOLUTION_MESH`, `MESH`); one already
carrying the name, by source or compiled spelling, is left alone because the
compile alone redrew it; `UNKNOWN`, decals, particle effects and models are
refused and counted in the dialog. Textures the mesh names but that are not
beside it are listed, not searched for — most are retail's and already mounted.
**Decided by the maintainer, 2026-12-08:** the import writes only into the GMBT
project's own asset folders — never a configured asset source the project does
not own, never the install, and with no GMBT project the verb is refused — and
giving a visual to a VOB that has none (plan §14.1 1.7) stays its own card.
Whether the game's converter can convert **one** file, which would make this a
seconds-long loop instead of a `--full` run, is unmeasured: plan §16.41 row 19.

**Worlds come off the same source list.** `world:listWorlds` scans each
configured source *as a folder* — `resolvedAssetRoots`, the list before an
install-shaped source expands into its archives — for `Worlds/`,
`_work/Data/Worlds/` and loose `.zen` files, and the World bar's "Open world"
is that list, with the GMBT `defaultWorld` marked. A later source wins the
same world name, which is the mount order the engine resolves through. Only
loose files: nothing downstream can open a world that has no filesystem path,
so one still inside `Worlds.vdf` would be an entry that fails on click, and
"Browse…" stays in the dialog for everything the scan does not reach.

With no world open the surface scans the same list on mount and shows it in
place of the empty state's prose, so the first thing a user sees is the worlds
they can open rather than a button that opens a dialog holding the same list.
The dialog stays for the routine flow and for switching worlds, and re-scans
when it opens: a project's asset sources can change under a mounted surface,
and the mount-time list is not re-read for that. The two lists are one
component (`WorldPickerList`) because they are one thing.

The project file is committed project state. Other machine-local state (window
layout and recent-project metadata) remains in `SettingsService`. Target
version is per-project and explicit (brief §7); the binding refuses to load
with a mismatched archive version rather than guessing.

**Sidecars beside it (2026-09-03).** Editor-only state that belongs to the
project and should travel with it lives in its own JSON file next to the
project file, never as a section of the project file (whose schema every
reader validates strictly) and never in `userData`: `<project>.assets.json`
holds the asset browser's favorites and user categories — what the project
added on top of the shipped vobbilder seed, which is merged in at read time
and never written back — and any category's collision override for placement
(`collision`, #291; a seed category gets one as a path with no visuals of its
own, and the project's setting wins the merge). A placement without an
override takes `placementCollision`'s name rule: soft vegetation off, the
rest on. A world-scoped sidecar keeps the world's name instead
(`<worldname>.folders.json`, `docs/plans/vob-folders.md`). Both are read
through a stateless service that takes the owning file's path per call,
validated against the exact sidecar path, written temp-file-and-rename, and a
corrupt one is preserved aside and read as empty.

**Filing many at once (#295).** A mod's own set — Archolos' is hundreds of
visuals — was filed one tile at a time, one sidecar write each. The browse
view's "file many" button files every mesh shown, or only the marked ones
(Ctrl/Cmd-click toggles a row or tile, Shift-click marks the run from the last
one), into any category or a new one, as one `addManyToCategory` and one write.
"Every mesh shown" is whatever the listing is narrowed to — a directory, a
search, one asset source — which is what stands in for a rule-based import: a
search for a mod's prefix, filed, is that rule applied once. Marks clear on
navigation, a new needle or another source, since a mark carried into a
different list would file something no longer on screen. Textures and scripts
are left out: a category is a list of visuals to place. The team shares its
filing the way it shares the project file, by committing the sidecar beside it.

**What is machine-local and stays out of the project:** thumbnails.
`userData/asset-thumbnails/` holds PNGs the renderer drew of mounted visuals,
keyed by name and the mount list's paths and mtimes, regenerated on demand —
derived images of files the VFS holds, nothing a collaborator needs to
receive. Because the key changes on every recompile, the old PNGs are never
reused: a put only takes a key a read minted, and the folder is held to the
newest 1024 files, so it stays bounded with no UI to show or clear it.

---

## 10. Multi-user — open question 6

Keep the part-split as the collaboration unit; no locking or merge
infrastructure. Because saves rewrite only dirty parts, two people editing
different parts merge cleanly in git; same-part conflicts are resolved like
any binary-file conflict (rare at hobby-team scale, and Phase 3 can add a
part-level "who edits what" convention in the project file if needed).
Anything beyond this is out of scope.

---

## 17. World surface interaction and layout

Settled 2026-08-31, extracting the decisions from the (now deleted)
`level-editor-ui-improvements.md` plan. The code cites this section; the
commit messages carry the slice-by-slice reasoning.

**Keyboard shortcuts are one window listener with one shared guard**, undo and
redo included — they were the exception until 2026-09-04
(`docs/plans/level-editor-review-2026-09-04.md`, its section 2.5), which
is how a Ctrl+Z typed into a property field undid a *world* edit and a Ctrl+Z
with the delete confirm open could renumber the VOB that confirm was about. The
surface stays mounted behind whichever view is on screen (§8 of
`refactoring-targets.md`), so every shortcut is bound only while
`summary && !hidden`. All of them share `isTypingOrInPopover` — a text-field
check *plus* `closest('[role="listbox"], [role="menu"], [role="dialog"]')`,
because MUI renders a `Select`'s options as `li` and a `Dialog`'s buttons as
`button`, neither of which a tagName check catches — and a `surfaceDialogOpen`
state check, which catches the case where focus is still on `window`. Both
halves are needed: the first sees where focus *is*, the second what is *open*.

- **Delete commits a leaf, and confirms a subtree.** Both deletes undo (§7),
  so the VOB dialog opens only when a selected VOB has children — the loss a
  user cannot see from the selection (#374). The waypoint dialog still opens
  for every waypoint delete.
- **Escape clears the selection**, but not while a surface dialog is open —
  it is a second listener on the same keydown as MUI's own Escape-close, and
  would otherwise discard the selection the closing dialog was about.
- **The fly's speed is one fixed number, and Ctrl is not its modifier**
  (2026-10-29, #405, #415). It used to be the camera-to-pivot distance clamped
  2–2000 m/s, which made a tap cost `distance × held time`: framed on the far
  side of an island, a 0.6 s Space press rose nearly a kilometre — "ich tappe
  LEER und mich fetzts tausend Meter in den Himmel". It is now `FLY_SPEED` in
  `renderer/world/flyNav.ts` — **10 m/s, a little over twice the walk's 4**,
  with **Shift ×4** for the hurry and no Ctrl creep at all. A Ctrl-modified
  move is *declined* rather than swallowed, so Ctrl+S, Ctrl+A and Ctrl+W stay
  the app's own shortcuts in the viewport: the fly's capture listener used to
  claim them and Save looked dead mid-hold. Dolly and pan keep their
  pivot-distance scaling in `cameraNav.ts`, where it is what makes aiming
  precise — the two are not the same question.
- **WASD and arrow keys nudge in the camera's horizontal plane** (left/right
  follow camera-right; forward/back follow the camera view), while PageUp/Down
  and Space/X (the fly's up/down) stay on ZenGin's vertical axis. Space is left
  to a focused button and to the Assets panel, which places on it. Shift
  multiplies the step by ten and Ctrl by a tenth (#386), and are read live, so
  either pressed mid-hold changes the speed — the nudge's own rule, since
  neither is the fly's except Shift (#405). The default
  step is 1 cm, or 1 mm with Ctrl (#403). The step is the
  *translate* snap grid when one is set and only while the Snap control is
  showing it. The camera axes are queried for each nudge, so orbiting changes
  the movement direction — W/Up away from the camera, S/Down towards it. A tap
  is one step; free movement continues immediately at 50 cm/s (5 cm/s with
  Ctrl), with each frame capped at 50 ms of travel to discard stalls. Snapped
  movement repeats after 250 ms at 50 cm/s or four snap steps a second if
  faster. OS auto-repeat is swallowed. The
  whole hold — several keys at once included — is previewed through the gizmo
  like a drag and committed once on the last key up, so it is one undo entry.
  A held key stays the gesture's whatever modifier joins it (Ctrl mid-hold on S
  slows, it does not save). Ctrl *starts* a nudge only on the arrows and
  PageUp/Down, whose Ctrl chords are nobody's; Ctrl+S, Ctrl+D and the rest stay
  their own chords. These defaults permit precision work; a measured Spacer
  speed comparison remains for maintainer feedback.
- **In rotate mode A/D and W/S turn the selection** (#387, #404): A/D lean it
  sideways about camera-forward (A tips the top left as the camera sees it),
  W/S pitch about camera-right (W tips the top away). Space/X and PageUp/Down
  are not turn keys in either mode — they stay the vertical movement keys, so a
  VOB can be lifted while the rotate gizmo is up, and mode 2's roll is A/D's
  (#422). **Q/E yaw about the vertical in either mode** — the Spacer's
  binding, and the only turn move mode has. 1° a tap, 45°/s held, the angle
  snap step when one is set (each axis snapped on its own), Shift and Ctrl as
  above; a move-mode yaw snaps to whatever angle the Snap control last showed
  in rotate mode. The camera axes are taken once, at the gesture's first key.
  A gesture is one verb from its first key: a move key pressed during a turn
  (or the reverse) waits for the gesture to end, so a move and a turn are never
  one undo entry. It is the gizmo's rotate path — previewed through
  `GizmoController.previewTurn`, committed once as `rotateSubtrees`, one undo
  entry. The selection is read *before* `preventDefault`, so an arrow with
  nothing selected is left to whatever would otherwise scroll. `[role="tree"]`
  is reserved for the scene tree's own navigation.

**The toolbar is four groups — file, add, edit, view — packed from the
left, with the view group pinned to the right edge** (`marginLeft: auto`).
Reworked 2026-09-10 after the maintainer's in-app pass found it "a mess of hidden
features, controls jumping around when others become visible and wasted
space": the counts had the widest group and wrapped first; `space-between`
spread the groups across the full width, so every one of them shifted
whenever any changed width; and Names and Time mounted only once their layer
was on. Now: the counts live in the status bar (below); every toggle is
mounted whatever its layer's state and *disabled* with a tooltip naming the
layer to turn on; the Open button carries its own spinner in place of its
icon; and the one thing that still appears — the time slider and its
quest-state lens, inside the view group — grows into that group's own slack
at the right edge and moves nothing else. Secondary actions are icon buttons
with the label in the tooltip and the accessible name; the add group keeps
text labels because it exists to be found. Each group is `flexShrink: 0`, so
the row wraps only *between* groups, never inside one; the rule between
groups is a border on the group's own container rather than a standalone
`Divider`, which wrapping would strand. Horizontal scroll was tried first and
**rejected** — it hid controls off-screen with no cue there was more toolbar
to see. A priority-"More" overflow menu was **rejected** too: it needs
`ResizeObserver` measurement jsdom cannot exercise, and moving controls into
a `Menu` breaks the synchronous `getByTestId` the large editing suite depends
on. Groups are pure props-down/callbacks-up; no state lives in a group — it is the
surface's, or one of the hooks the surface calls (`useScatterBrush` holds the
brush's own three values since #263) — and rules that touch two pieces of state
at once are passed down as one named callback rather than reassembled in a
child.

**The status bar under the viewport is the ground on the left and the counts
on the right.** It is the old terrain bar with the toolbar's chips moved
in: the hint or the picked point, the actions that take that point, and —
right-aligned, tabular figures — VOBs, triangles, draw calls and placed. It
is mounted whether or not there is a point, and reserves the height of the
buttons it only sometimes carries, because a bar that changes height shoves
the picture out from under the cursor that just picked it.

**The counts carry the missing-asset report (#273, 2026-09-13).** A world whose
assets are not mounted loads and draws holes, and the scene already knew which
visuals it could not resolve — it counted them by type and the layers drew
around them, and nothing ever said so. `buildInstancedVisuals` now carries the
names too (`stats.unresolved`: distinct name, the type it was used as, how many
VOBs wanted it, most-wanted first), and the bar shows the count as a link to a
list of them. **Decals and particle effects are held out of both**, because a
decal names a texture and a `.pfx` a Daedalus instance: neither is a mesh the
VFS could answer for, every retail world counts thousands, and a bar that warned
on those would be warning on every world there is. Distinct visuals rather than
VOBs, because the number that means something is how many things there are to go
and find.

**Adding things: the dialog first, the ground click second.** The add group
offers Place VOB…, Insert NPC… and Add waypoint… the moment a world is
open. Each opens its dialog straight away; where the result goes is the
ground point already chosen, or — with none chosen — the *next* ground
click: the confirm reads "Place on next click", the surface holds an
`armed` add, the status bar says what it is waiting for beside a Cancel, and
Escape drops it. The next terrain pick spends an NPC or a waypoint, one click
one add. While anything is armed a click asks the world mesh alone: a VOB,
marker or waypoint under the cursor is clicked through, never selected, and a
click over the sky does nothing. A **placement is not spent**
(#364): it places on every ground click until Escape, Cancel or a right-click
in the world — one that is not the end of a fly — puts it down, selecting
the last VOB it placed so a lone one can be positioned at once (#388), and a
"Random Y" box beside the hint turns each one by the scatter brush's
`rotationAboutUp`. The Assets panel's **Place in world** arms
the previewed mesh directly, with no dialog — the gesture the picker used to
need was preview, switch tabs, click the ground, open the dialog, "Use
previewed", Place. A row or tile arms it too (#366): a double-click on a mesh,
or Space on the selected one, where Enter still only previews; a double-click
whose first click opened a folder arms nothing. Insert NPC's waypoint field offers the world's own names:
an existing name means "spawn there" with no waypoint op, a new one is
authored first. Before this every one of the three was reachable only from
the bar that appears *after* a ground click — and two of them only with the
Waynet overlay switched on by hand, a precondition nothing on screen stated
(§16.27 item 2 was that exact support question). Now any action whose result
is a waypoint switches the overlay on itself, since only the overlay draws
one. The Problems panel's "Add to world" keeps its own arming
(`pendingWaypointName`): it pre-fills the *dialog* the bar opens after the
click rather than committing on the click, because that flow's name comes
from a script and wants a look before it lands.

**The scene tree is navigated by a container-level `onKeyDown`, never a roving
`tabIndex`.** `react-window` unmounts offscreen rows, so a roving tabindex
loses the node it was on the moment it scrolls out of view;
`aria-activedescendant` on the `role="tree"` container names the active row by
id instead. ArrowRight opens a closed row and *then* enters it on a second
press — the two-step every ARIA treeview uses. Home/End stay unbound: the
viewport owns Home.

**The side panels are resizable and collapse by hiding, not unmounting.**
Widths persist to `localStorage` (renderer view preference, the theme pattern
— `SettingsService` is for main-process/security-adjacent config) and are
clamped on the surface's side; the splitter reports a width, not a delta.
Collapse uses `display: none` for the same reason the Scene/Assets tab switch
does: the tree owns its expansion set, filter text and scroll offset, and the
property grid's fields are uncontrolled and corrected by remount-by-key
(`refactoring-targets.md` §7), so an unmount would discard a half-typed
coordinate.

**Undo/redo depth is read from the main process, never guessed.** The stacks
are private to `WorldService` (§7); `historyDepth()` is what the World bar's
buttons enable off, refreshed after every applied batch and after an open. The
app-bar undo/redo buttons drive the *dialog* history unconditionally, so they
are disabled while the World view is active — the button-shaped half of the
already-settled keyboard rule.

**The VOB context menu is the app's first, and becomes the pattern** for
production-readiness F10. Its items only call handlers the surface already
has; enablement mirrors the toolbar; right-clicking outside the selection
replaces it with the clicked VOB, while right-clicking inside a multi-selection
leaves it standing. Terrain right-click is reserved.

**The scene tree's "within reach of the camera" filter is a sphere, not the
toolbar's plane.** `matchVobs`' `VobQuery` grew a `near: { center, radiusCm }`
clause in `zen-world` — true squared Euclidean distance, alongside the
existing text/class predicates, so it composes with them for free through the
one mask `flattenMatching` already reads. The centre the tree filters against
is not derivable locally the way text/class are: `WorldViewportHandle` grew a
`cameraPosition()` query (same shape as `raycastDown`/`frameVob`, null during
the teardown-to-rebuild window) that `WorldSurface` forwards down as
`getCameraPosition`, and the tree **polls** it — every 300 ms while the filter
is on, not a push subscription the viewport has no channel for. Absent
`getCameraPosition` (no viewport beside the tree) hides the control entirely,
the same as `onFocus`; an unresolved centre leaves `near` off rather than
filtering on a stale or zero position, the hidden-classes filter's "nothing
known, not nothing legal" rule again.

## 13. Brief §10 open questions — answer key

| # | Question | Answer |
|---|---|---|
| 1 | Godot plugin or standalone? | Neither: Electron + Three.js surface in this suite (§3) |
| 2 | Non-mappable ZEN structures — passthrough blob or full model? | Full ZenKit model as source of truth; renderer is a projection; chunk splice only as harness-driven fallback (§5) |
| 3 | ZenKit bindings — C++, C#, or Rust? | Own N-API Node binding (`zenkit-node`) against the C++ API (§4) |
| 4 | Tree-sitter in-process or LSP? | In-process (already is); analysis layer in `zen-world` (§8) |
| 5 | Project file format? | `*.gothicproject.json` + machine-local settings split (§9) |
| 6 | Multi-user model? | Part-split as collaboration unit, git-based; no locking (§10) |
