/**
 * `replyOverIpc`'s two failure paths (#583), against a stubbed send. The real
 * channel is driven in the `*.fork.test.ts` suites; this pins the order.
 *
 * @jest-environment node
 */
import { replyOverIpc, type IpcSend } from '../src/main/workers/ipcReply';

type Callback = (error: Error | null) => void;

beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { jest.restoreAllMocks(); });

const failed = (error: unknown) => ({ id: 'r', error: (error as Error).message });

it('sends the error reply in the same turn when the answer will not clone', () => {
  const sent: unknown[] = [];
  let calls = 0;
  const send = ((message: unknown, _h: unknown, _o: unknown, callback: Callback) => {
    if (calls++ === 0) throw new Error('could not be cloned');
    sent.push(message);
    callback(null);
    return true;
  }) as unknown as IpcSend;

  void replyOverIpc(send, { id: 'r', result: 'x' }, failed);

  // Synchronously, before anything else the worker would do next.
  expect(sent).toEqual([{ id: 'r', error: 'could not be cloned' }]);
});

it('settles, without throwing, when the channel is closed', async () => {
  const attempts: unknown[] = [];
  const send = ((message: unknown, _h: unknown, _o: unknown, callback: Callback) => {
    attempts.push(message);
    process.nextTick(callback, new Error('Channel closed'));
    return false;
  }) as unknown as IpcSend;

  await expect(replyOverIpc(send, { id: 'r', result: 'x' }, failed)).resolves.toBeUndefined();
  expect(attempts).toEqual([{ id: 'r', result: 'x' }, { id: 'r', error: 'Channel closed' }]);
});
