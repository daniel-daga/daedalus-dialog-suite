/**
 * The metadata and zenkit workers' replies through a real forked channel
 * (#583) — the same two failures `parserWorkerSend.fork.test.ts` pins for the
 * parser worker (#576): structured clone refusing a result, which throws inside
 * `process.send`, and a send on a channel that has closed, which does not throw
 * but emits `'error'` on `process` — uncaught, with no listener.
 *
 * Each worker is forked through `tsx` with `serialization: 'advanced'`, behind
 * a harness that adds one seam and, for zenkit, stands in for the addon.
 *
 * @jest-environment node
 */
import { fork, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type Exit = { code: number | null; signal: NodeJS.Signals | null };

let child: ChildProcess | undefined;
let dir: string;

function forkHarness(name: string): { worker: ChildProcess; exited: Promise<Exit>; stderr: () => string; started: Promise<void> } {
  let stderr = '';
  const worker = fork(path.join(__dirname, 'fixtures', 'workers', name), [], {
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  worker.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const started = new Promise<void>((resolve) => {
    worker.stdout!.on('data', (chunk: Buffer) => { if (chunk.toString().includes('started')) resolve(); });
  });
  const exited = new Promise<Exit>((resolve) => { worker.on('exit', (code, signal) => resolve({ code, signal })); });
  child = worker;
  return { worker, exited, stderr: () => stderr, started };
}

/** The next reply that is not a phase report. */
const nextReply = (worker: ChildProcess) => new Promise<Record<string, unknown>>((resolve) => {
  const onMessage = (message: Record<string, unknown>) => {
    if (message.type === 'phase') return;
    worker.off('message', onMessage);
    resolve(message);
  };
  worker.on('message', onMessage);
});

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-replies-')); });
afterEach(() => {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  child = undefined;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('metadata worker replies through a real fork (#583)', () => {
  const script = (name: string) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'const int X = 1;\n');
    return file;
  };

  it('answers an unclonable result with an error, and keeps serving', async () => {
    const { worker } = forkHarness('metadata-worker-harness.js');

    let reply = nextReply(worker);
    worker.send({ id: 'u1', filePath: script('unclonable.d') });
    await expect(reply).resolves.toMatchObject({ id: 'u1', error: expect.stringMatching(/clone/i) });

    reply = nextReply(worker);
    worker.send({ id: 'm1', filePath: script('plain.d') });
    await expect(reply).resolves.toMatchObject({ id: 'm1', mtimeMs: expect.any(Number) });
  }, 30_000);

  it('does not die of an uncaught error when its reply finds the channel closed', async () => {
    const { worker, exited, stderr, started } = forkHarness('metadata-worker-harness.js');
    const file = script('hold.d');

    worker.send({ id: 'c1', filePath: file });
    await started;
    worker.disconnect();
    fs.writeFileSync(`${file}.go`, '');

    await expect(exited).resolves.toEqual({ code: 0, signal: null });
    expect(stderr()).toMatch(/could not send a reply/i);
  }, 30_000);
});

describe('zenkit worker replies through a real fork (#583)', () => {
  it('answers an unclonable result with an error, and keeps serving', async () => {
    const { worker } = forkHarness('zenkit-worker-harness.js');

    let reply = nextReply(worker);
    worker.send({ id: 'm1', op: 'mountAssets', payload: { assetSources: ['C:/Gothic/Data'] } });
    await expect(reply).resolves.toMatchObject({ id: 'm1', ok: true });

    reply = nextReply(worker);
    worker.send({ id: 'u1', op: 'assets', payload: { path: 'unclonable' } });
    await expect(reply).resolves.toMatchObject({ id: 'u1', ok: false, error: expect.stringMatching(/clone/i) });

    reply = nextReply(worker);
    worker.send({ id: 'a1', op: 'assets', payload: { path: '/' } });
    await expect(reply).resolves.toEqual({ id: 'a1', ok: true, result: [] });
  }, 30_000);

  it('does not die of an uncaught error when its reply finds the channel closed', async () => {
    const { worker, exited, stderr, started } = forkHarness('zenkit-worker-harness.js');
    const gate = path.join(dir, 'go');

    worker.send({ id: 'c1', op: 'mountAssets', payload: { assetSources: [`hold:${gate}`] } });
    await started;
    worker.disconnect();
    fs.writeFileSync(gate, '');

    await expect(exited).resolves.toEqual({ code: 0, signal: null });
    expect(stderr()).toMatch(/could not send a reply/i);
  }, 30_000);
});
