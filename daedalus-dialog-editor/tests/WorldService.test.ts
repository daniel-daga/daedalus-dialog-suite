// WorldService owns the one zenkit worker that holds the world in memory
// (level-editor.md §7). Unlike MetadataWorkerPool this is a *stateful* worker —
// there is exactly one, it cannot be silently restarted, and a lost worker is a
// lost world. Everything below is about that difference: id routing, what
// happens when the worker dies, and what happens after close.
//
// The worker is injected, so none of this loads the native addon or needs a
// Gothic install.

import { WorldService, type WorldWorker } from '../src/main/services/WorldService';
import { WorkerRequestError } from '../src/main/services/WorkerRequestError';

interface SentMessage { id: string; op: string; payload?: unknown }

class FakeWorker implements WorldWorker {
  sent: SentMessage[] = [];
  terminated = false;
  private handlers = new Map<string, Array<(arg: unknown) => void>>();

  postMessage(message: SentMessage) { this.sent.push(message); }

  on(event: string, handler: (arg: any) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
  }

  terminate() { this.terminated = true; return Promise.resolve(0); }

  /** Answer a request the service sent, by the op it used. */
  reply(op: string, result: unknown) {
    const message = this.sent.find((m) => m.op === op);
    if (!message) throw new Error(`test asked to reply to ${op}, which was never sent`);
    this.emit('message', { id: message.id, ok: true, result });
  }

  /** The most recent request with this op — undo and redo send `applyOps`
   *  again, so answering the first one every time replies to the wrong call. */
  replyLast(op: string, result: unknown) {
    const message = [...this.sent].reverse().find((m) => m.op === op);
    if (!message) throw new Error(`test asked to reply to ${op}, which was never sent`);
    this.emit('message', { id: message.id, ok: true, result });
  }

  fail(op: string, error: string) {
    const message = [...this.sent].reverse().find((m) => m.op === op)!;
    this.emit('message', { id: message.id, ok: false, error });
  }

  progress(op: string, phase: string) {
    const message = [...this.sent].reverse().find((m) => m.op === op)!;
    this.emit('message', { id: message.id, type: 'phase', phase });
  }

  emit(event: string, arg: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler(arg);
  }
}

/** Edits are serialized in the service, so the request reaches the worker a
 *  microtask after the call. A macrotask boundary lets the queue drain. */
const tick = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

/** `tick` under fake timers: enough microtasks for a serialized edit to post. */
const flush = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

function makeService(timeoutMs?: number) {
  const worker = new FakeWorker();
  const service = new WorldService({
    createWorker: () => worker,
    ...(timeoutMs === undefined ? {} : { requestTimeoutMs: timeoutMs }),
  });
  return { worker, service };
}

/** A service with a world already open — the state every request below needs. */
async function openedService(timeoutMs?: number) {
  const { worker, service } = makeService(timeoutMs);
  const opened = service.openWorld(OPEN);
  worker.reply('open', SUMMARY);
  await opened;
  return { worker, service };
}

const OPEN = {
  worldPath: 'C:/Gothic/NewWorld.zen',
  gameVersion: 'g2' as const,
  assetSources: ['C:/Gothic/Data/Meshes.vdf'],
};

const SUMMARY = {
  worldPath: OPEN.worldPath,
  bbox: [0, 0, 0, 1, 1, 1],
  vobIndex: null,
  stats: {},
  timings: { load: 216, openVfs: 12 },
};

/** Any edit will do where the point is only that it is *an* edit — the op log's
 *  own batches are built in its describe below. */
const MOVE = {
  op: 'MoveVob' as const,
  vob: 1,
  path: '0/4',
  from: [0, 0, 0] as [number, number, number],
  to: [10, 0, 0] as [number, number, number],
};

describe('WorldService', () => {
  test('openWorld forwards the request and resolves with the worker summary', async () => {
    const { worker, service } = makeService();
    const pending = service.openWorld(OPEN);

    expect(worker.sent).toHaveLength(1);
    expect(worker.sent[0].op).toBe('open');
    expect(worker.sent[0].payload).toEqual(OPEN);

    worker.reply('open', SUMMARY);
    await expect(pending).resolves.toEqual(SUMMARY);
    service.close();
  });

  test('concurrent requests are routed by id, not by arrival order', async () => {
    // The world mesh takes ~267 ms and a texture takes under one; replying in
    // completion order rather than request order is the normal case, and an
    // implementation that assumes FIFO hands the mesh to the texture caller.
    const { worker, service } = await openedService();

    const mesh = service.getWorldMesh();
    const texture = service.getTexture('NW_WOOD.TGA');

    worker.reply('texture', { name: 'NW_WOOD.TGA', width: 4, height: 4 });
    worker.reply('worldMesh', { groups: [], bbox: [0, 0, 0, 1, 1, 1] });

    await expect(texture).resolves.toEqual({ name: 'NW_WOOD.TGA', width: 4, height: 4 });
    await expect(mesh).resolves.toEqual({ groups: [], bbox: [0, 0, 0, 1, 1, 1] });
    service.close();
  });

  test('releasing the assets closes the VFS in the worker and keeps the world open (#394)', async () => {
    // GMBT overwrites files under the mounts, and a live VFS holds every one
    // of them mapped. The world, its handle and its history stay; the worker
    // remounts on the next asset read, which also picks up what GMBT wrote.
    const { worker, service } = await openedService();

    const released = service.releaseAssets();
    expect(worker.sent.find((m) => m.op === 'releaseVfs')?.payload).toEqual({});
    worker.reply('releaseVfs', null);
    await expect(released).resolves.toBeUndefined();
    expect(worker.sent.filter((m) => m.op === 'open')).toHaveLength(1);
    const texture = service.getTexture('NW_WOOD.TGA');
    worker.reply('texture', null);
    await expect(texture).resolves.toBeNull();
    service.close();
  });

  test('releasing the assets with nothing mounted asks the worker nothing', async () => {
    // A compile may run with no world open and no NPC preview mounted.
    const { worker, service } = makeService();

    await expect(service.releaseAssets()).resolves.toBeUndefined();
    expect(worker.sent).toHaveLength(0);
  });

  test('the instanced visuals carry the names the renderer already draws', async () => {
    // After an edit the renderer asks for placements, and geometry only for
    // what it does not hold yet. A cold open asks for everything.
    const { worker, service } = await openedService();

    const cold = service.getInstancedVisuals();
    expect(worker.sent.find((m) => m.op === 'visuals')?.payload).toEqual({ have: [] });
    worker.reply('visuals', { visuals: [] });
    await cold;

    const edited = service.getInstancedVisuals(['NW_CRATE.3DS']);
    expect([...worker.sent].reverse().find((m) => m.op === 'visuals')?.payload).toEqual({ have: ['NW_CRATE.3DS'] });
    worker.replyLast('visuals', { visuals: [] });
    await edited;
    service.close();
  });

  test('a visual is asked for by name and comes back as the worker built it', async () => {
    // The asset preview's mesh (level-editor.md §16.26 row 1): one `visual`
    // request per name, and null passes through — an unresolvable name is a
    // normal fact about a VFS, not a failure.
    const { worker, service } = await openedService();

    const visual = service.getVisual('NW_CRATE.MRM');
    expect(worker.sent.find((m) => m.op === 'visual')?.payload).toEqual({ name: 'NW_CRATE.MRM' });
    worker.reply('visual', { name: 'NW_CRATE.MRM', source: 'NW_CRATE.MRM', groups: [], bounds: [0, 0, 0, 1, 1, 1], triangleCount: 0 });
    await expect(visual).resolves.toMatchObject({ source: 'NW_CRATE.MRM' });

    const missing = service.getVisual('PFX_SMOKE');
    worker.replyLast('visual', null);
    await expect(missing).resolves.toBeNull();
    service.close();
  });

  test('an NPC body is built in the worker from the request as sent', async () => {
    const { worker, service } = await openedService();
    const request = {
      model: 'HUMANS.MDS', body: 'hum_body_Naked0', bodyTexture: 1, skinColor: 0,
      head: 'Hum_Head_Bald', headTexture: 12, teethTexture: 0, scale: [1, 1, 1] as [number, number, number],
    };

    const body = service.getNpcBody(request);
    expect(worker.sent.find((m) => m.op === 'npcBody')?.payload).toEqual(request);
    worker.reply('npcBody', null);
    await expect(body).resolves.toBeNull();
    service.close();
  });

  test('a per-request failure rejects only that request', async () => {
    const { worker, service } = await openedService();

    const mesh = service.getWorldMesh();
    const texture = service.getTexture('MISSING.TGA');
    worker.fail('texture', 'no such texture');
    worker.reply('worldMesh', { groups: [], bbox: [] });

    await expect(texture).rejects.toThrow('no such texture');
    await expect(mesh).resolves.toEqual({ groups: [], bbox: [] });
    service.close();
  });

  test('a dead worker rejects every request in flight', async () => {
    // A stateful worker cannot be restarted behind the caller's back: the world
    // it held is gone, and quietly re-loading it would drop any pending edit.
    const { worker, service } = await openedService();

    const mesh = service.getWorldMesh();
    const visuals = service.getInstancedVisuals();
    worker.emit('error', new Error('addon segfaulted'));

    await expect(mesh).rejects.toThrow(WorkerRequestError);
    await expect(visuals).rejects.toThrow(WorkerRequestError);
    service.close();
  });

  test('a worker crash identifies the open world and native phase', async () => {
    const { worker, service } = makeService();
    const opening = service.openWorld(OPEN);
    worker.progress('open', 'vobIndex');
    worker.emit('error', new Error('addon aborted'));

    await expect(opening).rejects.toThrow(
      'The world worker died during open for "C:/Gothic/NewWorld.zen" at vobIndex (addon aborted)',
    );
    service.close();
  });

  test('a worker crash after open keeps the opened world path in its report', async () => {
    const { worker, service } = await openedService();
    const mesh = service.getWorldMesh();
    worker.progress('worldMesh', 'extractWorldMesh');
    worker.emit('error', new Error('native abort'));

    await expect(mesh).rejects.toThrow(
      'The world worker died during worldMesh for "C:/Gothic/NewWorld.zen" at extractWorldMesh (native abort)',
    );
    service.close();
  });

  test('a request after the worker died reports the crash, not a hang', async () => {
    const { worker, service } = await openedService();
    worker.emit('error', new Error('addon segfaulted'));

    await expect(service.getWorldMesh()).rejects.toThrow(WorkerRequestError);
    service.close();
  });

  test('a crashed worker is replaced by the next open, not kept forever', async () => {
    // The crash banner says "reopen the world", so reopening has to work. The
    // service used to keep the dead worker on the field: `openWorld` starts one
    // only when `worker === null`, and `startWorker` is the only place `failure`
    // is cleared, so every later request short-circuited on the stale crash for
    // the life of the process — with no escape hatch, since the renderer never
    // calls `closeWorld`.
    const workers: FakeWorker[] = [];
    const service = new WorldService({
      createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; },
    });

    const opened = service.openWorld(OPEN);
    workers[0].reply('open', SUMMARY);
    await opened;

    workers[0].emit('error', new Error('addon segfaulted'));
    await expect(service.getWorldMesh()).rejects.toThrow(WorkerRequestError);

    const reopened = service.openWorld(OPEN);
    expect(workers).toHaveLength(2);
    expect(workers[1].sent.map((m) => m.op)).toEqual(['open']);

    workers[1].reply('open', SUMMARY);
    await expect(reopened).resolves.toEqual(SUMMARY);
    service.close();
  });

  test('a request that outlives its timeout rejects and does not resolve later', async () => {
    jest.useFakeTimers();
    try {
      const { worker, service } = await openedService(50);

      const mesh = service.getWorldMesh();
      const settled = jest.fn();
      mesh.then(settled, settled);

      jest.advanceTimersByTime(51);
      await expect(mesh).rejects.toThrow(WorkerRequestError);

      // A late reply must not resurrect a request the caller was already told
      // had failed.
      expect(() => worker.reply('worldMesh', { groups: [], bbox: [] })).not.toThrow();
      service.close();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a timed-out request stops the worker, and the next open gets a fresh one', async () => {
    // A timeout used to reject the caller and nothing else: the thread stayed
    // alive, still working on whatever never answered, and `openWorld`'s
    // `worker === null` guard then posted the retry to it. The surface could
    // never recover, and every retry fed the same stuck thread.
    jest.useFakeTimers();
    try {
      const workers: FakeWorker[] = [];
      const service = new WorldService({
        createWorker: () => { const worker = new FakeWorker(); workers.push(worker); return worker; },
        requestTimeoutMs: 50,
      });

      const opened = service.openWorld(OPEN);
      workers[0].reply('open', SUMMARY);
      await opened;

      const mesh = service.getWorldMesh();
      jest.advanceTimersByTime(51);
      await expect(mesh).rejects.toThrow(WorkerRequestError);

      expect(workers[0].terminated).toBe(true);

      // ...so the retry reaches a new worker, not the one that went quiet.
      const reopened = service.openWorld(OPEN);
      expect(workers).toHaveLength(2);
      expect(workers[1].sent.map((m) => m.op)).toEqual(['open']);
      expect(workers[0].sent.filter((m) => m.op === 'open')).toHaveLength(1);

      workers[1].reply('open', SUMMARY);
      await expect(reopened).resolves.toEqual(SUMMARY);
      service.close();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a timeout rejects the requests that were in flight beside it', async () => {
    // The worker is gone, so a request that had time left on its own timer is
    // never going to be answered — leaving it pending would hang the caller for
    // the rest of its 120 s and then blame the wrong op.
    jest.useFakeTimers();
    try {
      const { worker, service } = await openedService(50);

      const mesh = service.getWorldMesh();
      jest.advanceTimersByTime(30);
      const visuals = service.getInstancedVisuals();

      // Only the mesh's timer expires here; the visuals request is 21 ms old.
      jest.advanceTimersByTime(21);

      await expect(mesh).rejects.toThrow(WorkerRequestError);
      await expect(visuals).rejects.toThrow(WorkerRequestError);
      expect(worker.terminated).toBe(true);
      service.close();
    } finally {
      jest.useRealTimers();
    }
  });

  // #575: the clock used to start when a request was posted, so a save queued
  // behind a slow read spent its budget waiting and was killed mid-write.
  test('a request\'s timeout runs from when the worker starts it, not from when it was queued', async () => {
    jest.useFakeTimers();
    try {
      const { worker, service } = await openedService(50);

      const mesh = service.getWorldMesh();

      void mesh.catch(() => undefined);
      jest.advanceTimersByTime(40);
      const saved = service.saveWorld(OPEN.worldPath);
      void saved.catch(() => undefined);
      await flush();
      const waynet = service.getWaynet();
      void waynet.catch(() => undefined);
      jest.advanceTimersByTime(5);
      worker.reply('worldMesh', { groups: [], bbox: [] });
      await expect(mesh).resolves.toBeDefined();

      // 51 ms after the save was posted, 46 ms after the worker reached it.
      jest.advanceTimersByTime(46);
      expect(worker.terminated).toBe(false);
      worker.replyLast('save', null);
      await expect(saved).resolves.toBeUndefined();

      // The read behind it starts its own clock now, and a wedge still ends it.
      jest.advanceTimersByTime(49);
      expect(worker.terminated).toBe(false);
      jest.advanceTimersByTime(2);
      await expect(waynet).rejects.toMatchObject({ kind: 'world-timeout' });
      expect(worker.terminated).toBe(true);
      service.close();
    } finally {
      jest.useRealTimers();
    }
  });

  test('close terminates the worker and rejects what is still waiting', async () => {
    const { worker, service } = await openedService();

    const mesh = service.getWorldMesh();
    service.close();

    await expect(mesh).rejects.toThrow(WorkerRequestError);
    expect(worker.terminated).toBe(true);
    await expect(service.getWorldMesh()).rejects.toThrow(WorkerRequestError);
  });

  test('asking for geometry before a world is open is refused, not queued', async () => {
    // Otherwise the request sits in the worker's queue until some later
    // openWorld makes it answerable — with the wrong world.
    const { service } = makeService();
    await expect(service.getWorldMesh()).rejects.toThrow(/no world is open/i);
    service.close();
  });

  test('getVobProps asks the worker for one VOB by its native path', async () => {
    // The per-class fields are not in the columnar index — it interns the class
    // *name* and nothing else — so this is a read of the world the worker holds,
    // addressed the way every op addresses a VOB.
    const { worker, service } = await openedService();

    const props = service.getVobProps('0/4');
    expect(worker.sent.at(-1)).toMatchObject({ op: 'vobProps', payload: { path: '0/4' } });

    worker.reply('vobProps', { class: 'zCVobLight', range: 2000, color: [255, 220, 180, 255] });
    await expect(props).resolves.toEqual({
      class: 'zCVobLight', range: 2000, color: [255, 220, 180, 255],
    });
    service.close();
  });

  test('class props are read beside an edit in flight, not queued behind it', async () => {
    // The edits are serialized (`serialized`) because two overlapping replays
    // read the same top of the stack. A read changes nothing and unwinds
    // nothing, and putting it in that queue would make the grid wait out an
    // edit's 120 s timeout to show a field.
    const { worker, service } = await openedService();

    const edit = service.applyOps([MOVE]);
    await tick();
    expect(worker.sent.at(-1)?.op).toBe('applyOps');

    const props = service.getVobProps('0/4');
    expect(worker.sent.at(-1)).toMatchObject({ op: 'vobProps', payload: { path: '0/4' } });

    worker.reply('vobProps', { class: 'oCItem', instance: 'ITMW_1H_SWORD_01' });
    await expect(props).resolves.toEqual({ class: 'oCItem', instance: 'ITMW_1H_SWORD_01' });

    worker.replyLast('applyOps', null);
    await edit;
    service.close();
  });

  test('getPortalFindings asks the worker for the checked portal findings', async () => {
    // §16.20 slice 3: the checks run in the worker, where the mesh is, and
    // only the findings cross — the renderer never frames a polygon.
    const { worker, service } = await openedService();
    const findings = [{ kind: 'portal-reversed', material: 'P:CAPTAIN_', polygon: 456754, sector: 'CAPTAIN' }];

    const pending = service.getPortalFindings();
    expect(worker.sent.at(-1)).toMatchObject({ op: 'portalFindings' });
    worker.reply('portalFindings', findings);

    await expect(pending).resolves.toEqual(findings);
    service.close();
  });

  test('asking for portal findings before a world is open is refused, not queued', async () => {
    const { service } = makeService();
    await expect(service.getPortalFindings()).rejects.toThrow(/no world is open/i);
    service.close();
  });

  test('asking for class props before a world is open is refused, not queued', async () => {
    const { service } = makeService();
    await expect(service.getVobProps('0/4')).rejects.toThrow(/no world is open/i);
    service.close();
  });

  test('the worker is not started until a world is actually opened', () => {
    // The World surface is lazily loaded (§6) and zenkit-node loads only when a
    // world project opens; spawning the worker in the constructor would pull
    // the native addon into every session, including dialog-only ones.
    let created = 0;
    const service = new WorldService({ createWorker: () => { created++; return new FakeWorker(); } });
    expect(created).toBe(0);
    // close() below rejects this, which is the point of the test — catch it so
    // the rejection is handled rather than crashing the runner.
    service.openWorld(OPEN).catch(() => undefined);
    expect(created).toBe(1);
    service.close();
  });
});

// The op log (level-editor.md §7: "WorldService — authoritative op log"). The
// history lives here rather than in the renderer for the same reason the world
// does: the renderer holds a projection, and an undo stack over a projection
// can outlive the thing it describes.
describe('a worker that dies after it was replaced', () => {
  test('a stale exit does not reach the worker that took its place', async () => {
    // `close()` and the request timeout both terminate and null `this.worker`,
    // and `exit` arrives asynchronously afterwards. The handlers were closures
    // over no particular worker, so an exit belonging to the *previous* thread
    // was taken as the death of the current one: it rejected the fresh open,
    // nulled the new worker reference — leaving that thread running and
    // unreferenced — and reported "the world worker died" for a worker that was
    // perfectly alive. The fake's `terminate()` never emits `exit`, which is why
    // no test saw this.
    const workers: FakeWorker[] = [];
    const service = new WorldService({
      createWorker: () => {
        const worker = new FakeWorker();
        workers.push(worker);
        return worker;
      },
    });

    const first = service.openWorld(OPEN);
    workers[0].reply('open', SUMMARY);
    await first;

    service.close();
    const reopened = service.openWorld(OPEN);
    // The first worker's exit lands after the second has been started.
    workers[0].emit('exit', 1);
    workers[1].replyLast('open', SUMMARY);

    await expect(reopened).resolves.toBeDefined();
    // And the new worker is still the one requests go to.
    const meshed = service.getWorldMesh();
    await tick();
    workers[1].replyLast('worldMesh', { groups: [], bbox: [0, 0, 0, 1, 1, 1] });
    await expect(meshed).resolves.toBeDefined();
  });
});

describe('the op log', () => {
  const move = (vob: number, path: string, from: Move['from'], to: Move['to']): Move =>
    ({ op: 'MoveVob', vob, path, from, to });
  type Move = {
    op: 'MoveVob'; vob: number; path: string;
    from: [number, number, number]; to: [number, number, number];
  };

  const A = move(1, '0/4', [0, 0, 0], [10, 0, 0]);
  /** The last op to gain an inverse (§7). It addresses a VOB and carries
   *  nothing else — what a replay uses is the subtree the *binding* retained,
   *  which is why the inverse can be a bare `RestoreVob`. */
  const DELETE = { op: 'DeleteVob' as const, vob: 1, path: '0/4' };
  const B = move(2, '0/5', [0, 0, 0], [20, 0, 0]);

  /** Apply a batch and let the worker confirm it. */
  async function applied(service: WorldService, worker: FakeWorker, ops: Move[]) {
    const pending = service.applyOps(ops);
    await tick();
    worker.replyLast('applyOps', null);
    await pending;
  }

  test('an edit still in flight when the next world opens is not recorded against it', async () => {
    // The history is dropped *before* the open is awaited, so an undo pressed
    // mid-open finds nothing (the test below this one). The other half of that
    // window was never covered: a batch already sent is ahead of the open in
    // the worker's FIFO, so it is answered — correctly, against the world it
    // was built for — after `openWorld` has already put the next world's empty
    // stacks in place, and `applyOps` recorded it there. The Undo button then
    // enabled over a freshly opened world, and Ctrl+Z replayed A's inverse, at
    // A's index paths, into B.
    const { worker, service } = await openedService();

    const editing = service.applyOps([A]);
    await tick();

    const opening = service.openWorld(OPEN);
    // A is answered first, as the worker's queue would: it edited the world
    // that was open when it was sent.
    worker.replyLast('applyOps', null);
    await editing;
    worker.replyLast('open', SUMMARY);
    await opening;

    expect(service.historyDepth()).toEqual({ undo: 0, redo: 0 });
  });

  test('a VOB delete is recorded, and undoes as the restore', async () => {
    // §15 cleared both stacks here, because a delete could not be replayed
    // backwards and the *earlier* batches addressed an enumeration it had just
    // renumbered. §7 closed both halves at once: the restore puts the
    // subtree back in the slot it came from, so the enumeration the older
    // entries were recorded against is the one they are replayed into.
    //
    // The service reads a predicate rather than a name, so the op left the
    // barrier rule without this file learning anything — but an undo stack kept
    // or lost is what a user actually feels, so the wiring is pinned here.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const removing = service.applyOps([DELETE]);
    await tick();
    worker.replyLast('applyOps', null);
    await removing;

    // The batch before it survived — that is the half the barrier used to take.
    expect(service.historyDepth()).toEqual({ undo: 2, redo: 0 });

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(undone).resolves.toEqual([{ op: 'RestoreVob', vob: 1, path: '0/4' }]);
    expect(service.historyDepth()).toEqual({ undo: 1, redo: 1 });

    // And redo is the delete again, so the stacks can be walked either way.
    const redone = service.redo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(redone).resolves.toEqual([DELETE]);
    service.close();
  });

  test('a multi-VOB delete undoes as one batch of restores, in ascending order', async () => {
    // #253 made N deletes one entry, which for a barrier meant one clearing
    // rather than one undo. Now it means what it means everywhere else — and the
    // restores have to refill the slots in the order `replayOne` produces, which
    // is the batch reversed.
    const { worker, service } = await openedService();

    const removing = service.applyOps([
      { op: 'DeleteVob' as const, vob: 5, path: '1' },
      { op: 'DeleteVob' as const, vob: 1, path: '0/4' },
    ]);
    await tick();
    worker.replyLast('applyOps', null);
    await removing;
    expect(service.historyDepth()).toEqual({ undo: 1, redo: 0 });

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(undone).resolves.toEqual([
      { op: 'RestoreVob', vob: 1, path: '0/4' },
      { op: 'RestoreVob', vob: 5, path: '1' },
    ]);
    service.close();
  });

  test("historyDepth reports each stack's length across an undo", async () => {
    // The World bar's undo/redo buttons have no other way to know whether
    // there is anything to do — the stacks themselves stay private to this
    // service (§7).
    const { worker, service } = await openedService();
    expect(service.historyDepth()).toEqual({ undo: 0, redo: 0 });

    await applied(service, worker, [A]);
    expect(service.historyDepth()).toEqual({ undo: 1, redo: 0 });

    await applied(service, worker, [B]);
    expect(service.historyDepth()).toEqual({ undo: 2, redo: 0 });

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await undone;
    expect(service.historyDepth()).toEqual({ undo: 1, redo: 1 });

    // A new edit takes the redo stack with it, as every new edit does — the
    // delete is no longer special here (§7).
    const removing = service.applyOps([DELETE]);
    await tick();
    worker.replyLast('applyOps', null);
    await removing;
    expect(service.historyDepth()).toEqual({ undo: 2, redo: 0 });

    service.close();
  });

  test('a waypoint delete is recorded, and undoes as the restore', async () => {
    // §16.7's W4, and §7: it was a barrier here until the op gained an
    // inverse. The predicate is what the service reads, not a name, so the op
    // left the rule without the service learning anything — but an undo stack
    // kept or lost is what a user actually feels, so the wiring is pinned here
    // rather than left to `isBarrierOp`'s own tests.
    const RECORD = {
      position: [1, 2, 3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      waterDepth: 0,
      underWater: false,
      freePoint: true,
      edges: [{ waypoint: 2, name: 'WP_CITY_00' }],
    };
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const removing = service.applyOps([{
      op: 'DeleteWaypoint' as const, waypoint: 3, name: 'WP_CITY_01', from: RECORD, to: null,
    }]);
    await tick();
    worker.replyLast('applyOps', null);
    await removing;

    // The batch before it survived — that is the half the barrier used to take.
    expect(service.historyDepth()).toEqual({ undo: 2, redo: 0 });

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(undone).resolves.toEqual([{
      op: 'DeleteWaypoint', waypoint: 3, name: 'WP_CITY_01', from: null, to: RECORD,
    }]);
    expect(service.historyDepth()).toEqual({ undo: 1, redo: 1 });
    service.close();
  });

  test('a delete the worker refused is not recorded', async () => {
    // Nothing is recorded until the worker confirms it: the inverse of an edit
    // that never happened would restore a subtree that was never taken.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const failing = service.applyOps([DELETE]);
    await tick();
    worker.fail('applyOps', 'no vob at indexPath');
    await expect(failing).rejects.toThrow('no vob at indexPath');

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(undone).resolves.toEqual([{ ...A, from: A.to, to: A.from }]);
    service.close();
  });

  test('an edit goes to the worker as ops', async () => {
    const { worker, service } = await openedService();

    await applied(service, worker, [A, B]);

    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(1);
    expect(worker.sent.at(-1)!.payload).toEqual({ ops: [A, B] });
    service.close();
  });

  test('undo replays the inverses, in reverse order, through the same path', async () => {
    // Reverse order is not decoration: two ops on the *same* VOB in one batch
    // compose, and undoing them front-to-back leaves it where the first op put
    // it. §7 says undo/redo replay inverse ops through the same path, so what
    // reaches the worker is an ordinary applyOps and nothing special.
    const { worker, service } = await openedService();
    await applied(service, worker, [A, B]);

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(undone).resolves.toEqual([
      { ...B, from: B.to, to: B.from },
      { ...A, from: A.to, to: A.from },
    ]);

    expect(worker.sent.at(-1)!.op).toBe('applyOps');
    expect(worker.sent.at(-1)!.payload).toEqual({
      ops: [
        { ...B, from: B.to, to: B.from },
        { ...A, from: A.to, to: A.from },
      ],
    });
    service.close();
  });

  test('redo sends the batch again, as it was', async () => {
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await undone;

    const redone = service.redo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(redone).resolves.toEqual([A]);

    expect(worker.sent.at(-1)!.payload).toEqual({ ops: [A] });
    service.close();
  });

  test('there is nothing to undo or redo on a freshly opened world', async () => {
    const { worker, service } = await openedService();
    const before = worker.sent.length;

    await expect(service.undo()).resolves.toBeNull();
    await expect(service.redo()).resolves.toBeNull();

    expect(worker.sent).toHaveLength(before);
    service.close();
  });

  test('a new edit drops the redo stack', async () => {
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);
    const undone = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await undone;

    await applied(service, worker, [B]);

    // Redoing A now would move a VOB the user never touched again.
    await expect(service.redo()).resolves.toBeNull();
    service.close();
  });

  test('opening a world starts an empty log — an op belongs to the world it was made against', async () => {
    // The paths in an op address one world's VOB tree. Replayed against the
    // next world they resolve to whatever happens to sit at that path.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const reopened = service.openWorld({ ...OPEN, worldPath: 'C:/Gothic/OldWorld.zen' });
    worker.replyLast('open', SUMMARY);
    await reopened;

    await expect(service.undo()).resolves.toBeNull();
    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(1);
    service.close();
  });

  test('an undo while a world is opening is refused, not written into the new world', async () => {
    // A world open is a multi-second load, and Ctrl+Z is bound the whole time.
    // The stacks belong to the world that was open, so replaying one now sends
    // A's inverse paths into whatever the worker holds when they arrive —
    // silently mutating whatever sits at `0/4` in B. Nothing records it either:
    // the entry comes off A's stack and the open then clears both.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const reopening = service.openWorld({ ...OPEN, worldPath: 'C:/Gothic/OldWorld.zen' });
    const undone = service.undo();
    await tick();

    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(1);
    await expect(undone).resolves.toBeNull();

    worker.replyLast('open', SUMMARY);
    await reopening;
    await expect(service.undo()).resolves.toBeNull();
    service.close();
  });

  test('an edit the worker refused is not in the log', async () => {
    // Otherwise undo sends the inverse of something that never happened, which
    // moves a VOB that was never moved.
    const { worker, service } = await openedService();

    const failing = service.applyOps([A]);
    await tick();
    worker.fail('applyOps', 'no vob at indexPath');
    await expect(failing).rejects.toThrow('no vob at indexPath');

    await expect(service.undo()).resolves.toBeNull();
    service.close();
  });

  test('a refused undo leaves the batch where it was, still undoable', async () => {
    // The stacks move only once the worker has confirmed the replay. If they
    // moved first, a refused undo would leave the history one step ahead of
    // the world — the batch gone from the undo stack while still applied, and
    // sitting on the redo stack ready to be applied a second time.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const refused = service.undo();
    await tick();
    worker.fail('applyOps', 'no vob at indexPath');
    await expect(refused).rejects.toThrow('no vob at indexPath');

    const retried = service.undo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(retried).resolves.toEqual([{ ...A, from: A.to, to: A.from }]);
    // ...and it did not also land on the redo stack the first time round.
    const redone = service.redo();
    await tick();
    worker.replyLast('applyOps', null);
    await expect(redone).resolves.toEqual([A]);
    await expect(service.redo()).resolves.toBeNull();
    service.close();
  });

  test('two undos in flight at once do not both take the same batch', async () => {
    // Found by holding Ctrl+Z in the real app: undo is an IPC round trip into
    // the worker, and the stacks are moved only once it answers (the test
    // above). Two overlapping replays therefore both read the same top of the
    // undo stack, both send its inverses, and the VOB is moved back twice —
    // while one entry stays on the stack forever.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);
    await applied(service, worker, [B]);

    const first = service.undo();
    const second = service.undo();

    // Only one request may be out at a time; the second waits its turn.
    await tick();
    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(3);
    worker.replyLast('applyOps', null);
    await first;

    await tick();
    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(4);
    worker.replyLast('applyOps', null);
    await second;

    const replays = worker.sent.filter((m) => m.op === 'applyOps').slice(2);
    expect(replays[0].payload).toEqual({ ops: [{ ...B, from: B.to, to: B.from }] });
    expect(replays[1].payload).toEqual({ ops: [{ ...A, from: A.to, to: A.from }] });
    await expect(service.undo()).resolves.toBeNull();
    service.close();
  });

  test('an edit made while an undo is in flight waits for it', async () => {
    // Same hazard from the other side: the op the user is dragging must not be
    // recorded on top of a batch the undo has not finished taking off.
    const { worker, service } = await openedService();
    await applied(service, worker, [A]);

    const undone = service.undo();
    const edit = service.applyOps([B]);

    await tick();
    expect(worker.sent.filter((m) => m.op === 'applyOps')).toHaveLength(2);
    worker.replyLast('applyOps', null);
    await undone;
    await tick();
    worker.replyLast('applyOps', null);
    await edit;

    // The edit landed after the undo, so redo has nothing left: a new edit
    // drops the redo stack.
    await expect(service.redo()).resolves.toBeNull();
    service.close();
  });

  test('editing before a world is open is refused, not queued', async () => {
    const { service } = makeService();
    await expect(service.applyOps([A])).rejects.toThrow(/no world is open/i);
    service.close();
  });

  test('a save is sent with the target it was given', async () => {
    const { worker, service } = await openedService();

    const saved = service.saveWorld('C:/Gothic/NewWorld.edited.zen');
    await tick();

    expect(worker.sent.filter((m) => m.op === 'save')).toEqual([
      expect.objectContaining({ payload: { targetPath: 'C:/Gothic/NewWorld.edited.zen' } }),
    ]);
    worker.replyLast('save', null);
    await expect(saved).resolves.toBeUndefined();
    service.close();
  });

  test('a save waits for an edit in flight rather than writing mid-batch', async () => {
    // A batch is all-or-nothing only against callers that never read it
    // half-applied. A save that overlapped one would write a world in the
    // middle of a batch that the history describes as a single entry.
    const { worker, service } = await openedService();

    const edit = service.applyOps([A]);
    const saved = service.saveWorld('C:/out.zen');

    await tick();
    expect(worker.sent.map((m) => m.op)).toEqual(['open', 'applyOps']);

    worker.replyLast('applyOps', null);
    await edit;
    await tick();
    expect(worker.sent.map((m) => m.op)).toEqual(['open', 'applyOps', 'save']);

    worker.replyLast('save', null);
    await saved;
    service.close();
  });

  test('a refused save rejects with the binding\'s own message', async () => {
    // "only the binsafe writer path is verified" is the useful sentence, and
    // replacing it with a generic one hides the one thing the user can act on.
    const { worker, service } = await openedService();

    const saved = service.saveWorld('C:/out.zen');
    await tick();
    worker.fail('save', "refusing to save a world loaded from a 'ascii' archive");

    await expect(saved).rejects.toThrow(/binsafe|ascii/i);
    service.close();
  });

  test('save as writes to the new target and the open world becomes that file (#367)', async () => {
    const { worker, service } = await openedService();
    const before = service.openWorldPath();

    const saved = service.saveWorldAs('C:/Gothic/Copy.zen');
    await tick();
    expect(worker.sent.filter((m) => m.op === 'save')).toEqual([
      expect.objectContaining({ payload: { targetPath: 'C:/Gothic/Copy.zen' } }),
    ]);
    // Not yet: a write that has not landed has not made it the open file.
    expect(service.openWorldPath()).toBe(before);

    worker.replyLast('save', null);
    await saved;
    expect(service.openWorldPath()).toBe('C:/Gothic/Copy.zen');
    service.close();
  });

  test('a refused save as leaves the open world where it was (#367)', async () => {
    const { worker, service } = await openedService();
    const before = service.openWorldPath();

    const saved = service.saveWorldAs('C:/Gothic/Copy.zen');
    await tick();
    worker.fail('save', "refusing to save a world loaded from a 'binary' archive");

    await expect(saved).rejects.toThrow(/binary/i);
    expect(service.openWorldPath()).toBe(before);
    service.close();
  });

  // #566. The process-level half — that the write really lands — is in
  // WorldService.process.test.ts; these pin the bookkeeping around it.
  test('close waits for a save in flight instead of terminating under it', async () => {
    const { worker, service } = await openedService();

    const saved = service.saveWorld('C:/Gothic/NewWorld.zen');
    await tick();
    service.close();
    expect(worker.terminated).toBe(false);

    worker.replyLast('save', null);
    await expect(saved).resolves.toBeUndefined();
    expect(worker.terminated).toBe(true);
  });

  test('a save as that lands after close does not reopen the world under its name', async () => {
    const { worker, service } = await openedService();

    const saved = service.saveWorldAs('C:/Gothic/Copy.zen');
    await tick();
    service.close();
    worker.replyLast('save', null);

    await saved;
    expect(() => service.openWorldPath()).toThrow(/no world is open/i);
  });

  test('a worker that dies inside the save it was kept for fails that save', async () => {
    const { worker, service } = await openedService();

    const saved = service.saveWorld('C:/Gothic/NewWorld.zen');
    await tick();
    worker.progress('save', 'save');
    service.close();
    worker.emit('exit', 1);

    await expect(saved).rejects.toMatchObject({ kind: 'world-crashed' });
    await expect(saved).rejects.toThrow('during save for "C:/Gothic/NewWorld.zen" at save');
  });

  // #575: "in flight" used to mean only the oldest request, so a save posted
  // behind a read that had not answered yet was rejected and its worker killed.
  test('close lets a save queued behind a read finish, and still rejects the read', async () => {
    const { worker, service } = await openedService();

    const mesh = service.getWorldMesh();

    void mesh.catch(() => undefined);
    const saved = service.saveWorld(OPEN.worldPath);
    void saved.catch(() => undefined);
    await tick();
    const after = service.getWaynet();
    void after.catch(() => undefined);
    service.close();

    expect(worker.terminated).toBe(false);
    await expect(mesh).rejects.toMatchObject({ kind: 'world-closed' });
    await expect(after).rejects.toMatchObject({ kind: 'world-closed' });

    // The worker still answers the read it was already given; nobody is told.
    worker.reply('worldMesh', { groups: [], bbox: [] });
    expect(worker.terminated).toBe(false);
    worker.replyLast('save', null);
    await expect(saved).resolves.toBeUndefined();
    expect(worker.terminated).toBe(true);
  });

  test('a save kept behind a read that never answers is failed by the read\'s timeout', async () => {
    jest.useFakeTimers();
    try {
      const { worker, service } = await openedService(50);

      const mesh = service.getWorldMesh();

      void mesh.catch(() => undefined);
      const saved = service.saveWorld(OPEN.worldPath);
      void saved.catch(() => undefined);
      await flush();
      jest.advanceTimersByTime(30);
      service.close();
      void mesh.catch(() => undefined);

      // The read had 20 ms left, and that is all the wait it gets.
      jest.advanceTimersByTime(19);
      expect(worker.terminated).toBe(false);
      jest.advanceTimersByTime(2);
      await expect(saved).rejects.toMatchObject({ kind: 'world-timeout' });
      expect(worker.terminated).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a save kept behind a read gets its own full timeout once the read answers', async () => {
    jest.useFakeTimers();
    try {
      const { worker, service } = await openedService(50);

      const mesh = service.getWorldMesh();

      void mesh.catch(() => undefined);
      const saved = service.saveWorld(OPEN.worldPath);
      void saved.catch(() => undefined);
      await flush();
      service.close();
      void mesh.catch(() => undefined);

      jest.advanceTimersByTime(40);
      worker.reply('worldMesh', { groups: [], bbox: [] });
      // 89 ms after it was posted, 49 ms into its own run.
      jest.advanceTimersByTime(49);
      expect(worker.terminated).toBe(false);
      worker.replyLast('save', null);
      await expect(saved).resolves.toBeUndefined();
      expect(worker.terminated).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  // #575: main reads the open path, awaits a path check, then saves. A world
  // opened in between would otherwise be written over the file it named.
  test('a save asked for one world is refused once another has been opened', async () => {
    const { worker, service } = await openedService();
    const world = service.openWorldId();
    const target = service.openWorldPath();

    const reopened = service.openWorld({ ...OPEN, worldPath: 'C:/Gothic/OldWorld.zen' });
    worker.replyLast('open', { ...SUMMARY, worldPath: 'C:/Gothic/OldWorld.zen' });
    await reopened;

    await expect(service.saveWorld(target, world)).rejects.toThrow(/no longer open/i);
    await expect(service.saveWorldAs('C:/Gothic/Copy.zen', world)).rejects.toThrow(/no longer open/i);
    expect(worker.sent.filter((m) => m.op === 'save')).toEqual([]);
    expect(service.openWorldPath()).toBe('C:/Gothic/OldWorld.zen');
    service.close();
  });

  test('a save queued behind a slow one is refused when another world opens meanwhile', async () => {
    const { worker, service } = await openedService();
    const world = service.openWorldId();

    const first = service.saveWorld(OPEN.worldPath, world);
    const second = service.saveWorld(OPEN.worldPath, world);
    void second.catch(() => undefined);
    await tick();
    const reopened = service.openWorld({ ...OPEN, worldPath: 'C:/Gothic/OldWorld.zen' });

    worker.replyLast('save', null);
    await expect(first).resolves.toBeUndefined();
    worker.replyLast('open', { ...SUMMARY, worldPath: 'C:/Gothic/OldWorld.zen' });
    await reopened;

    await expect(second).rejects.toThrow(/no longer open|no world is open/i);
    expect(worker.sent.filter((m) => m.op === 'save')).toHaveLength(1);
    service.close();
  });

  test('saving before a world is open is refused, not queued', async () => {
    const { service } = makeService();
    await expect(service.saveWorld('C:/out.zen')).rejects.toThrow(/no world is open/i);
    service.close();
  });
});
