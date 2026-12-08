/**
 * How a forked worker answers its parent (#576, #583).
 *
 * A reply can fail two different ways, and a bare `process.send(...)` caught
 * only the first: structured clone throws synchronously inside `process.send`
 * for a value it cannot serialise (#571); a send on a channel that has already
 * closed does not throw at all, but — with no callback — emits `'error'` on
 * `process` on the next tick, which with no listener is an uncaught exception
 * that ends the worker. Sending with a callback turns the second into a
 * rejection too, so a caller handles both in one place.
 */

/** `process.send`, bound — what a worker holds when it is forked. */
export type IpcSend = NonNullable<typeof process.send>;

/**
 * Send one message. **Throws synchronously** when structured clone refuses it,
 * and otherwise returns a promise that settles when the channel has taken it
 * and rejects when it cannot — a closed channel.
 *
 * The throw stays synchronous on purpose: `replyOverIpc` answers it with the
 * error reply in the same turn, so that reply leaves before the next request's
 * answer. Caught in a promise instead, the error reply would wait for the
 * microtask queue, and Node delivers queued IPC messages as `nextTick`s, which
 * all run before it — the worker would answer the next request first.
 */
export function sendOverIpc(send: IpcSend, message: unknown): Promise<void> {
  let settle!: (error: Error | null) => void;
  const taken = new Promise<void>((resolve, reject) => {
    settle = (error) => (error ? reject(error) : resolve());
  });
  send(message, undefined, undefined, (error: Error | null) => settle(error));
  return taken;
}

/**
 * Send a request's answer; if that cannot be sent, send `failed(error)` in its
 * place; if that cannot be sent either, log it. Never throws and never
 * rejects: the parent settles a lost reply from the worker's exit or its own
 * timeout, and a rejection here would only turn a lost reply into a crashed
 * worker.
 */
export function replyOverIpc(
  send: IpcSend,
  answer: unknown,
  failed: (error: unknown) => unknown,
): Promise<void> {
  const instead = (error: unknown): Promise<void> => {
    console.error('[Worker] Could not send a reply, answering with the error:', error);
    try {
      return sendOverIpc(send, failed(error));
    } catch (cloneError) {
      return Promise.reject(cloneError);
    }
  };
  let delivered: Promise<void>;
  try {
    delivered = sendOverIpc(send, answer).catch(instead);
  } catch (error) {
    delivered = instead(error);
  }
  return delivered.catch((error: unknown) => {
    console.error('[Worker] Could not send a reply:', error);
  });
}

/**
 * Send a message nobody waits on — a progress report. A failure is dropped:
 * the reply that follows it fails the same way and is handled there.
 */
export function notifyOverIpc(send: IpcSend, message: unknown): void {
  try {
    sendOverIpc(send, message).catch(() => undefined);
  } catch {
    // A phase name always clones; nothing to answer here either way.
  }
}
