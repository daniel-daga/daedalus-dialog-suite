import * as zenkit from 'zenkit-node';
import { notifyOverIpc, replyOverIpc } from './ipcReply';
import {
  applyOps,
  buildDecalBillboards,
  buildInstancedVisuals,
  buildNpcBody,
  buildVisual,
  buildWorldMesh,
  checkPortals,
  commitOps,
  createVobReader,
  extractVisualOrRaw3ds,
  groupTransferables,
  isStructuralOp,
  isWaynetOp,
  vobIndexPath,
  visualBounds,
  type MeshChunk,
  type NpcBinding,
  type NpcBodyRequest,
  type NpcBodyScene,
  type SceneBinding,
  type VisualCache,
  type VisualScene,
  type ZenBounds,
} from 'zen-world';
import type {
  ApplyOpsRequest,
  ItemInstances,
  VisualBoundsRequest,
  VisualRequest,
  VisualsRequest,
  VobPropsRequest,
  SaveWorldRequest,
  DecodedTexture,
  InstancedPayload,
  ResolvedOpenWorldRequest,
  WorldMeshPayload,
  WorldSummary,
  VfsEntry,
  VfsSearch,
  WaynetPayload,
  PortalFindingsPayload,
  WorldWorkerRequest,
} from '../../shared/worldTypes';

// The thread that holds the world (level-editor.md §7). Thin on purpose: every
// decision worth testing lives in `zen-world`, and this file is the adapter
// between the native binding and that domain plus the request loop.
//
// A load is timed *per phase*, never as one block. The spike's first report
// blamed the BVH for 2.7 s; timing each phase separately showed the two real
// costs were `normalizeWorld` (933 ms, replaced by `vobIndex`) and `openVfs`
// (2102 ms, fixed by mounting archives instead of loose trees), neither of
// which anyone had suspected.

let handle: zenkit.WorldHandle | null = null;
let vfs: zenkit.VfsHandle | null = null;
let index: zenkit.VobIndex | null = null;
// Extracted during `open` so its 267 ms sits inside the measured cold open
// rather than surfacing later as an unexplained stall.
let worldMesh: ReturnType<typeof buildWorldMesh> | null = null;
// What an open established and a structural edit does not change — kept so the
// index can be re-read without re-loading the world and losing every edit.
let openedPath: string | null = null;
let worldBbox: number[] | null = null;
let openedStats: WorldSummary['stats'] | null = null;
/**
 * Whether `index` describes the world as a structural edit left it and has not
 * been handed to the renderer yet. A batch re-reads it after the commit so
 * `visuals` never places a VOB the op failed to move; the renderer then asks for
 * it with `refreshIndex` for the same reason, and reading it again there was a
 * second full enumeration of the world per add or delete.
 */
let indexAwaitingHandOff = false;
/** The mount list the VFS above was built from — what a listing's per-entry
 *  `sources` index into, and the only place the renderer can learn the names
 *  behind those indices (architecture level-editor.md §6). */
let openedSources: string[] = [];
/** Every visual the instanced build has merged, against the VFS it came out
 *  of: a structural edit re-reads placements, never geometry. Keyed on the
 *  handle rather than reset beside each assignment, so an open, a remount after
 *  a GMBT compile and a project mount all start it afresh without remembering
 *  to. */
let visualCache: { vfs: zenkit.VfsHandle; cache: VisualCache } | null = null;

// `zenkit-node` omits `lights` on a proto-mesh chunk; `zen-world` wants the
// absence stated. This is the whole of the impedance mismatch between them.
function withLights(chunk: zenkit.MeshChunk): MeshChunk {
  return { ...chunk, lights: chunk.lights ?? null };
}

const binding: SceneBinding = {
  extractWorldMesh: (world) => {
    const mesh = zenkit.extractWorldMesh(world as zenkit.WorldHandle);
    return { ...mesh, chunks: mesh.chunks.map(withLights) };
  },
  // A mod's `.3DS` that no GMBT build has compiled yet is read raw (#297), so
  // it previews, thumbnails and draws; a compiled half wins where there is one.
  extractVisual: (vfsHandle, name, skeleton, fatness, animation, phase) => extractVisualOrRaw3ds(
    (wanted) => {
      const visual = zenkit.extractVisual(vfsHandle as zenkit.VfsHandle, wanted, skeleton, fatness, animation, phase);
      return visual === null ? null : { source: visual.source, chunks: visual.chunks.map(withLights) };
    },
    (wanted) => {
      const bytes = zenkit.vfsRead(vfsHandle as zenkit.VfsHandle, wanted);
      return bytes === null ? null : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    name,
  ),
};

const npcBinding: NpcBinding = {
  extractVisual: binding.extractVisual,
  extractHierarchy: (vfsHandle, name, animation, phase) => zenkit.extractHierarchy(vfsHandle as zenkit.VfsHandle, name, animation, phase),
};

// This runs as a forked child process, not a worker thread (#543): ZenKit is
// native code reading files the threat model calls hostile, and a segfault or
// abort in a thread ends the Electron main process with every unsaved script
// edit in it. A child dies alone, and `WorldService` reports it. See
// `ForkedWorker`.
//
// A fork has no transfer list, so every `transfer` below is a no-op on the
// wire: the buffers are copied by the structured-clone serializer. Measured on
// a synthetic 31 MB, 600-group mesh: ~80 ms copied against ~30 ms transferred,
// once per open, against the 2 s reload budget. The lists stay because they
// say which buffers this side hands over and no longer needs.
const send = process.send?.bind(process);

const timings: Record<string, number> = {};
let currentRequestId: string | null = null;
function phase<T>(name: string, run: () => T): T {
  if (send && currentRequestId !== null) {
    notifyOverIpc(send, { id: currentRequestId, type: 'phase', phase: name });
  }
  const started = Date.now();
  const value = run();
  timings[name] = Date.now() - started;
  return value;
}

function open(request: ResolvedOpenWorldRequest): { result: WorldSummary; transfer: ArrayBuffer[] } {
  for (const key of Object.keys(timings)) delete timings[key];

  handle = phase('loadWorld', () => zenkit.loadWorld(request.worldPath, request.gameVersion));
  // vobIndex, not normalizeWorld: the dump costs 877 ms on NewWorld's 23,288
  // VOBs and the render path wants none of what it adds.
  index = phase('vobIndex', () => zenkit.vobIndex(handle!));
  releaseVfs();
  vfs = phase('openVfs', () => zenkit.openVfs(request.assetSources, { overwrite: 'all' }));
  const mesh = phase('extractWorldMesh', () => buildWorldMesh(binding, handle!));

  worldMesh = mesh;
  openedPath = request.worldPath;
  openedSources = [...request.assetSources];
  worldBbox = mesh.bbox;
  openedStats = {
    vobCount: index.count,
    materials: mesh.stats.materials,
    worldDrawGroups: mesh.stats.drawGroups,
    worldTriangles: mesh.stats.triangles,
  };

  return {
    result: {
      worldPath: request.worldPath,
      bbox: mesh.bbox,
      vobIndex: index,
      stats: { ...openedStats },
      timings: { ...timings },
      assetSources: [...openedSources],
    },
    // Nothing is listed for transfer here, and that is deliberate — it was the
    // one choice that mattered while this was a thread, and stays the right
    // answer if it ever is again. Transferring the index's columns detaches
    // them on this side, and `visuals` reads exactly
    // those columns to decide what to place — measured against retail NewWorld,
    // doing so fails with "Construct on a detached ArrayBuffer". The index is
    // also the authoritative VOB enumeration this worker keeps for later ops.
    // Copying it is 1.69 MB; transfer is for the geometry, which is 31 MB and
    // which this side genuinely does hand over.
    transfer: [],
  };
}

/**
 * The VOB enumeration again, after a structural edit has changed it.
 *
 * A VOB's flat index is its position in a depth-first traversal, so adding one
 * changes how many there are and the renderer's columnar projection cannot be
 * patched — `zen-world`'s `applyOps` refuses a structural op by name rather than
 * pretending. This re-reads the index from the world **this thread already
 * holds**: re-opening would re-load from disk and throw away every edit.
 *
 * The world mesh is not re-extracted. Nothing structural about the VOB tree
 * touches it, and it is the expensive half of an open.
 */
function refreshIndex(): { result: WorldSummary; transfer: ArrayBuffer[] } {
  // A structural batch already re-read it (see `indexAwaitingHandOff`); this is
  // the request that consumes that read.
  const refreshed = indexAwaitingHandOff
    ? index!
    : phase('vobIndex', () => zenkit.vobIndex(handle!));
  index = refreshed;
  indexAwaitingHandOff = false;
  return {
    result: {
      worldPath: openedPath!,
      bbox: worldBbox!,
      vobIndex: refreshed,
      stats: { ...openedStats!, vobCount: refreshed.count },
      timings: { ...timings },
      assetSources: [...openedSources],
    },
    transfer: [],
  };
}

function takeWorldMesh(): { result: WorldMeshPayload; transfer: ArrayBuffer[] } {
  // Re-extracted if it has already been handed over: the copy now lives on
  // the other side of the fork, and keeping the original would hold 31 MB
  // resident for nobody. (Under the old worker thread the buffers were
  // transferred and so detached here — the same answer.) That re-extract is the
  // measured reload-after-an-edit path — 267 ms on retail NewWorld, against a
  // 2 s budget — so asking twice is slow, not broken.
  const mesh = worldMesh ?? phase('extractWorldMesh', () => buildWorldMesh(binding, handle!));
  worldMesh = null;
  return {
    result: { groups: mesh.groups, bbox: mesh.bbox },
    transfer: groupTransferables(mesh.groups),
  };
}

function visuals(payload: VisualsRequest): { result: InstancedPayload; transfer: ArrayBuffer[] } {
  const mounted = mountedVfs();
  if (visualCache?.vfs !== mounted) visualCache = { vfs: mounted, cache: new Map() };
  const { cache } = visualCache;
  const have = new Set(payload.have);
  // An `oCItem` names no visual, so the only thing that draws one is the
  // renderer's resolution of its script instance (#424) — sent back here as
  // "draw VOB n as this name" and never written to the world.
  const visualOverrides = payload.visualOverrides === undefined
    ? undefined
    : new Map(payload.visualOverrides.vobs.map(
      (vob, at) => [vob, payload.visualOverrides!.visuals[at]] as const,
    ));
  const built = phase('visuals', () => buildInstancedVisuals(
    binding, mounted, index!, { cache, have, visualOverrides },
  ));
  // Beside the meshes, not behind an op of its own: both are built from the one
  // index, and a placed or deleted decal has to arrive with the scene the
  // placement rebuilt rather than a round trip later (#249).
  const decals = phase('decals', () => buildDecalBillboards(index!));
  const transfer: ArrayBuffer[] = [];
  for (const visual of built.visuals) {
    transfer.push(visual.matrices, visual.vobIds, ...groupTransferables(visual.groups));
  }
  for (const group of decals.groups) {
    transfer.push(group.positions, group.sizes, group.vobIds);
  }
  return { result: { ...built, decals }, transfer };
}

function texture(payload: { name: string; maxSize: number }): {
  result: DecodedTexture | null;
  transfer: ArrayBuffer[];
} {
  // A name can resolve to something that is not a ZenGin texture at all — a
  // mod folder's *source* `.TGA` is the case that happens (level-editor.md
  // §16.31) — and the binding refuses it by throwing. That is one white
  // material, not a failed world: it answers null, exactly like a name the VFS
  // does not hold.
  let decoded: ReturnType<typeof zenkit.decodeTexture>;
  try {
    decoded = zenkit.decodeTexture(mountedVfs(), payload.name, 0);
  } catch {
    return { result: null, transfer: [] };
  }
  if (decoded === null) return { result: null, transfer: [] };

  // Pick a mipmap rather than resampling. Decoding every texture at full size
  // is 490 MB of RGBA for NewWorld; the level the caller asks for is a
  // projection-layer choice, so it comes in with the request.
  let level = 0;
  while (Math.max(decoded.width, decoded.height) > payload.maxSize && level + 1 < decoded.mipmaps) {
    const smaller = zenkit.decodeTexture(mountedVfs(), payload.name, ++level);
    if (smaller === null) break;
    decoded = smaller;
  }

  return {
    result: { name: payload.name, width: decoded.width, height: decoded.height, rgba: decoded.rgba },
    transfer: [decoded.rgba],
  };
}

/** One level of the mounted VFS, for the asset browser. Never recursive: a
 *  Gothic install is tens of thousands of entries. */
function assets(payload: { path: string }): { result: VfsEntry[] | null; transfer: ArrayBuffer[] } {
  return { result: zenkit.vfsList(mountedVfs(), payload.path), transfer: [] };
}

/** The one recursive walk of the namespace there is (#241). `vfsList` answers
 *  a directory, so a name whose directory the user does not know is
 *  unreachable — which is how an asset that is mounted reads as missing. The
 *  needle and the cap are what keep the walk from being the whole install. */
function assetSearch(payload: { query: string }): { result: VfsSearch; transfer: ArrayBuffer[] } {
  // The cap is the binding's own default: nothing here has a reason to want a
  // different one, and an option that exists only to be passed is scaffolding.
  return { result: zenkit.vfsFind(mountedVfs(), payload.query), transfer: [] };
}

/** Unmap every mounted file now (#394). Dropping the reference frees nothing
 *  until the GC finalizes the handle, and until then Windows refuses GMBT the
 *  files it overwrites under `_Work`. */
function releaseVfs(): { result: null; transfer: ArrayBuffer[] } {
  if (vfs !== null) zenkit.closeVfs(vfs);
  vfs = null;
  return { result: null, transfer: [] };
}

/** The VFS, reopened over the same sources if `releaseVfs` closed it. Lazily,
 *  because `gmbt test` keeps running while the game does and nothing says when
 *  it is done writing; and reopened rather than kept, because a mount maps the
 *  files that are there when it opens, so what a compile wrote is invisible
 *  until then (#296). Nothing else here holds on to the old one: every visual
 *  and texture is extracted per request. */
function mountedVfs(): zenkit.VfsHandle {
  vfs ??= phase('openVfs', () => zenkit.openVfs(openedSources, { overwrite: 'all' }));
  return vfs;
}

/** What each name resolves to in the mounted namespace — the compiled file
 *  `vfsResolve` finds for a source name, or null (#294). One call per listing:
 *  each lookup is a hash probe, and the answer is how the browser tells a
 *  source that has not been compiled from one that has. */
function assetResolve(payload: { names: string[] }): { result: (string | null)[]; transfer: ArrayBuffer[] } {
  return { result: payload.names.map((name) => zenkit.vfsResolve(mountedVfs(), name)), transfer: [] };
}

/** The waynet as a drawable graph. Small next to the geometry — NewWorld's is
 *  a few thousand points — so the buffers are copied rather than transferred,
 *  and the worker keeps its own world intact. */
function waynet(): { result: WaynetPayload; transfer: ArrayBuffer[] } {
  return { result: phase('waynet', () => zenkit.getWaynet(handle!)), transfer: [] };
}

/**
 * The portal checks, run here rather than in the renderer (level-editor.md
 * §16.20 slice 3). `getPortals` carries every portal *and sector* face with
 * its plane and corners — NewWorld's is 85,749 rows and 4.9 MB, measured — and
 * nothing in the renderer wants the geometry: framing a polygon is not built,
 * so only the findings cross. 11 ms to read and 151 ms to check on NewWorld.
 */
function portalFindings(): { result: PortalFindingsPayload; transfer: ArrayBuffer[] } {
  return { result: phase('portalFindings', () => checkPortals(zenkit.getPortals(handle!))), transfer: [] };
}

/**
 * The bounds of a visual a VOB is being *given* — the one thing a property edit
 * needs that is not already in the renderer.
 *
 * Every other op refits its box from bounds that crossed with the geometry. A
 * visual the world does not currently use has no instance and no payload, so it
 * has to be extracted here, where the VFS is. Null for a name that does not
 * resolve, which is a normal fact about a world rather than an error.
 */
function boundsOfVisual(
  payload: VisualBoundsRequest,
): { result: ZenBounds | null; transfer: ArrayBuffer[] } {
  return { result: visualBounds(binding, mountedVfs(), payload.name), transfer: [] };
}

/**
 * One visual on its own, for the Assets panel (level-editor.md §16.26 row 1).
 * The same merge `visuals` runs, on one name; the buffers are built here and
 * for nobody else, so they are transferred rather than copied.
 */
function visualOf(payload: VisualRequest): { result: VisualScene | null; transfer: ArrayBuffer[] } {
  const built = buildVisual(binding, mountedVfs(), payload.name);
  return { result: built, transfer: built === null ? [] : groupTransferables(built.groups) };
}

/** An NPC's body and head for the NPC editor's preview (npc-editor.md §4). */
function npcBodyOf(payload: NpcBodyRequest): { result: NpcBodyScene | null; transfer: ArrayBuffer[] } {
  const built = buildNpcBody(npcBinding, mountedVfs(), payload);
  return { result: built, transfer: built === null ? [] : groupTransferables(built.groups) };
}

/**
 * The per-class fields of one VOB — what a `SetVobClassProp` needs for its
 * `from` and what the grid shows.
 *
 * Read from `handle!`, never from `index`: the columnar projection carries a
 * VOB's class *name* and no per-class data whatsoever, and it is re-read only
 * after a structural op, so it would answer with pre-edit values for the rest of
 * a session anyway. This goes to the world itself, which is the only thing in
 * this process that is authoritative about it.
 */
function propsOfVob(payload: VobPropsRequest): { result: unknown; transfer: ArrayBuffer[] } {
  return { result: zenkit.getVobProps(handle!, payload.path), transfer: [] };
}

/**
 * The item instance every `oCItem` VOB names (#424), for the renderer to
 * resolve into a visual.
 *
 * One `getVobProps` per item row, in this process — 2,331 rows on retail
 * NewWorld and 28 ms for all of them, against an IPC round trip each if the
 * renderer did it over `vobProps`. A world with no `oCItem` reads nothing at
 * all and answers empty, so the cost is exactly proportional to what the world
 * holds.
 */
function itemInstances(): { result: ItemInstances; transfer: ArrayBuffer[] } {
  const reader = createVobReader(index!);
  const vobs: number[] = [];
  const instances: string[] = [];
  for (let vob = 0; vob < reader.count; vob++) {
    if (reader.className(vob) !== 'oCItem') continue;
    const path = vobIndexPath(reader, vob);
    if (path === null) continue;
    // An item with no instance spawns nothing and has no visual to resolve, so
    // it is left out rather than resolved to a marker with an empty name.
    const { instance } = zenkit.getVobProps(handle!, path) as { instance?: unknown };
    if (typeof instance !== 'string' || instance === '') continue;
    vobs.push(vob);
    instances.push(instance);
  }
  return { result: { vobs, instances }, transfer: [] };
}

/**
 * An edit (level-editor.md §7, Phase 1b). The world in this thread is the
 * authoritative one; the renderer's index is a projection of it.
 *
 * `setVobPosition` is the mutation the engine has actually accepted — the
 * acceptance record's row 10 moved a VOB through it and the real game loaded
 * the result — and it moves the bbox with the position, which the engine culls
 * by. `setVobRotation` takes the refitted box instead of deriving one, because
 * the box is a pure function of (visual, rotation, position) and the op already
 * carries both poses' boxes; the engine has **not** accepted a rotated VOB yet,
 * and that is Gate 2's business. `setVobProp` writes only the keys the op names
 * and refuses an unrecognised one, and it takes a box only for a visual swap —
 * the one property change that can move the box. `setVobClassProp` takes no
 * class from the op at all — it resolves the VOB and switches on its real type,
 * so the op's `className` is a declaration the binding re-checks rather than
 * trusts. The batch is atomic, and the
 * index this thread keeps is updated only after the world is, so `visuals` never
 * places a VOB where an op failed to move it.
 */
function applyOpsRequest(payload: ApplyOpsRequest): { result: null; transfer: ArrayBuffer[] } {
  commitOps(
    {
      setVobPosition: (path, to) => zenkit.setVobPosition(handle!, path, to),
      setVobRotation: (path, to, bbox) => zenkit.setVobRotation(handle!, path, to, bbox),
      setVobProp: (path, props) => zenkit.setVobProp(handle!, path, props),
      setVobClassProp: (path, props) => zenkit.setVobClassProp(handle!, path, props),
      insertVob: (spec, parentPath) => zenkit.insertVob(handle!, parentPath, spec),
      deleteVob: (path, retain) => zenkit.deleteVob(handle!, path, retain),
      restoreVob: (path) => zenkit.restoreVob(handle!, path),
      reparentVob: (from, parentPath, slot) => zenkit.reparentVob(handle!, from, parentPath, slot),
      setWaypointPosition: (waypoint, name, to) =>
        zenkit.setWaypointPosition(handle!, waypoint, name, to),
      setWaypointDirection: (waypoint, name, to) =>
        zenkit.setWaypointDirection(handle!, waypoint, name, to),
      setWaypointName: (waypoint, name, to) =>
        zenkit.setWaypointName(handle!, waypoint, name, to),
      addWaypoint: (name, to) => zenkit.addWaypoint(handle!, name, to),
      removeWaypoint: (waypoint, name, barrier) =>
        zenkit.removeWaypoint(handle!, waypoint, name, barrier),
      insertWaypoint: (waypoint, name, record) =>
        zenkit.insertWaypoint(handle!, waypoint, name, record),
      addWaypointEdge: (a, aName, b, bName) =>
        zenkit.addWaypointEdge(handle!, a, aName, b, bName),
      removeWaypointEdge: (a, aName, b, bName) =>
        zenkit.removeWaypointEdge(handle!, a, aName, b, bName),
    },
    payload.ops,
  );
  // A structural op changes how many VOBs there are, so the columnar projection
  // cannot be patched — `applyOps` refuses one by name. The index this thread
  // keeps is re-read instead, and the renderer asks for it with `refreshIndex`.
  if (payload.ops.some(isStructuralOp)) {
    index = zenkit.vobIndex(handle!);
    indexAwaitingHandOff = true;
  }
  // A waynet op is not structural — it changes no enumeration — but it has no
  // row in the VOB columns either, and `applyOps` refuses it by name. Partition
  // rather than guard the whole batch: the refusal would land *after* the world
  // was already committed above, leaving it one edit ahead of a history that
  // cannot undo it. The waynet payload itself is re-read on demand and cached
  // nowhere here, so there is nothing on this side to patch.
  else applyOps(createVobReader(index!), payload.ops.filter((op) => !isWaynetOp(op)));
  return { result: null, transfer: [] };
}

/**
 * Write the world out (level-editor.md §5, §7).
 *
 * The binding accepts verified BinSafe and ASCII worlds and refuses unverified
 * BINARY worlds. That refusal is passed through rather than worked around. It
 * writes to a temp file and renames, so a failed save leaves the target as it
 * was.
 *
 * `{ allowNonBinSafe: true }` exists for BINARY diagnostics and is deliberately not
 * reachable from the app.
 */
function save(payload: SaveWorldRequest): { result: null; transfer: ArrayBuffer[] } {
  phase('save', () => zenkit.saveWorld(handle!, payload.targetPath));
  // The open world *is* this file from now on — that is what makes Save As one.
  // `refreshIndex` answers with this path, and the renderer keys the VOB folders
  // sidecar and the `STARTUP_` function name off it; left on the previous world
  // it would point every later structural edit back at the file it was copied
  // from. A plain save passes the path it already has.
  openedPath = payload.targetPath;
  return { result: null, transfer: [] };
}

function close(): { result: null; transfer: ArrayBuffer[] } {
  // A live VFS keeps every mounted file memory-mapped and Windows refuses to
  // delete a mapped file until the handle is collected (zenkit-node README), so
  // the VFS is closed and the references are dropped rather than merely gone
  // out of scope.
  handle = null;
  releaseVfs();
  index = null;
  visualCache = null;
  worldMesh = null;
  openedPath = null;
  openedSources = [];
  worldBbox = null;
  openedStats = null;
  return { result: null, transfer: [] };
}

if (send) {
  process.on('message', (message: WorldWorkerRequest) => {
    const failed = (error: unknown) => ({
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
    currentRequestId = message.id;
    let answer: unknown;
    try {
      answer = { id: message.id, ok: true, result: run(message).result };
    } catch (error) {
      answer = failed(error);
    } finally {
      currentRequestId = null;
    }
    // Through `replyOverIpc`, never a bare `send` (#583): a result that will
    // not clone is answered with the error, and a closed channel is logged
    // rather than left to end the worker as an uncaught `'error'`. Replies
    // leave in request order, a clone failure's error reply included — see
    // `sendOverIpc`.
    void replyOverIpc(send, answer, failed);
  });
}

/** Mount the active project's configured assets without loading a level. The
 *  NPC preview needs the VFS for meshes and textures, but not a world handle. */
function mountAssets(payload: { assetSources: string[] }): { result: null; transfer: ArrayBuffer[] } {
  releaseVfs();
  vfs = phase('openVfs', () => zenkit.openVfs(payload.assetSources, { overwrite: 'all' }));
  openedSources = [...payload.assetSources];
  return { result: null, transfer: [] };
}

/**
 * Dispatch one request. Exported for the tests that pin the bookkeeping above,
 * the way `parser.worker` exports its handler.
 */
export function run(message: WorldWorkerRequest): { result: unknown; transfer: ArrayBuffer[] } {
  switch (message.op) {
    case 'open': return open(message.payload as ResolvedOpenWorldRequest);
    case 'mountAssets': return mountAssets(message.payload as { assetSources: string[] });
    case 'worldMesh': return takeWorldMesh();
    case 'visuals': return visuals(message.payload as VisualsRequest);
    case 'itemInstances': return itemInstances();
    case 'texture': return texture(message.payload as { name: string; maxSize: number });
    case 'assets': return assets(message.payload as { path: string });
    case 'assetSearch': return assetSearch(message.payload as { query: string });
    case 'assetResolve': return assetResolve(message.payload as { names: string[] });
    case 'releaseVfs': return releaseVfs();
    case 'waynet': return waynet();
    case 'portalFindings': return portalFindings();
    case 'visualBounds': return boundsOfVisual(message.payload as VisualBoundsRequest);
    case 'visual': return visualOf(message.payload as VisualRequest);
    case 'npcBody': return npcBodyOf(message.payload as NpcBodyRequest);
    case 'vobProps': return propsOfVob(message.payload as VobPropsRequest);
    case 'refreshIndex': return refreshIndex();
    case 'applyOps': return applyOpsRequest(message.payload as ApplyOpsRequest);
    case 'save': return save(message.payload as SaveWorldRequest);
    case 'close': return close();
  }
}
