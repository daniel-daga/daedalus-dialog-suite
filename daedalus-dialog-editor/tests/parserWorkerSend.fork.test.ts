/**
 * The parser worker's replies through a real forked channel (#576).
 *
 * `parserWorkerSend.test.ts` stubs `process.send`, so it cannot see what Node
 * itself does with a reply: structured clone on the `serialization: 'advanced'`
 * channel `ForkedWorker` opens, and a send on a channel that has closed — which
 * does not throw, but emits `'error'` on `process`, an uncaught exception with
 * no listener. These fork the real worker (through `tsx`, with the harness's
 * one seam) and watch the process.
 *
 * @jest-environment node
 */
import { fork, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const harness = path.join(__dirname, 'fixtures', 'workers', 'parser-worker-harness.js');
type Reply = { id: string; result?: unknown; error?: string };

let child: ChildProcess | undefined;
let dir: string;

/** The options `ForkedWorker` forks with, minus the heap cap; stdout piped so
 *  the harness can say when it is inside a request. */
function forkWorker(): { child: ChildProcess; exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>; stderr: () => string } {
  let stderr = '';
  const forked = fork(harness, [], {
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  forked.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  child = forked;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    forked.on('exit', (code, signal) => resolve({ code, signal }));
  });
  return { child: forked, exited, stderr: () => stderr };
}

/**
 * Close the channel from this side, and resolve once it is really closed.
 * `disconnect()` only marks it: Node closes the pipe on a later tick (or after
 * a message being read), and emits `'disconnect'` right after. A request
 * released before then can send its reply into the still-open pipe, where it
 * is delivered rather than refused, and the closed-channel path never runs.
 */
const closeChannel = (worker: ChildProcess) => new Promise<void>((resolve) => {
  worker.once('disconnect', () => resolve());
  worker.disconnect();
});

const generate = (id: string, model: Record<string, unknown>) => ({ id, op: 'generate', model, settings: {} });

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-send-')); });
afterEach(() => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  child = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('parser worker replies through a real fork (#576)', () => {
  it('answers an unclonable result with an error, and keeps serving', async () => {
    const { child: worker } = forkWorker();
    const replies: Reply[] = [];
    const next = () => new Promise<Reply>((resolve) => { worker.once('message', (reply: Reply) => { replies.push(reply); resolve(reply); }); });

    let reply = next();
    worker.send(generate('u1', { __harness: 'unclonable' }));
    await expect(reply).resolves.toMatchObject({ id: 'u1', error: expect.stringMatching(/clone/i) });

    // Still alive, and the next request is answered as usual.
    reply = next();
    worker.send({ id: 'p1', sourceCode: 'const int X = 1;' });
    await expect(reply).resolves.toMatchObject({ id: 'p1', result: expect.anything() });
    expect(worker.exitCode).toBeNull();
  }, 30_000);

  it('does not die of an uncaught error when its reply finds the channel closed', async () => {
    const { child: worker, exited, stderr } = forkWorker();
    const gate = path.join(dir, 'go');
    const started = new Promise<void>((resolve) => {
      worker.stdout!.on('data', (chunk: Buffer) => { if (chunk.toString().includes('started')) resolve(); });
    });

    worker.send(generate('c1', { __harness: 'hold', gate }));
    await started;
    await closeChannel(worker);
    fs.writeFileSync(gate, '');

    // With nothing left to do the worker ends on its own — cleanly. An
    // `'error'` on `process` with no listener would exit it with code 1.
    await expect(exited).resolves.toEqual({ code: 0, signal: null });
    expect(stderr()).not.toMatch(/ERR_IPC_CHANNEL_CLOSED[\s\S]*at /);
    expect(stderr()).toMatch(/could not send a reply/i);
  }, 30_000);
});
