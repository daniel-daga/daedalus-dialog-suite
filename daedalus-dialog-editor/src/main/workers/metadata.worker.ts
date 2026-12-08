import { promises as fs } from 'fs';
import { extractFileMetadataFromSource } from '../utils/semanticMetadataUtils';
import { decodeBuffer } from '../utils/encodingUtils';
import { replyOverIpc } from './ipcReply';

// A forked child process rather than a worker thread — see `ForkedWorker`.
const send = process.send?.bind(process);

if (send) {
  process.on('message', async (message: { id: string; filePath: string }) => {
    const { id, filePath } = message;
    // Through `replyOverIpc`, never a bare `send` (#583): a result that will
    // not clone is answered with the error, and a closed channel is logged
    // rather than left to end the worker as an uncaught `'error'`.
    const failed = (error: unknown) => ({
      id,
      error: error instanceof Error ? error.message : String(error),
    });

    let answer: unknown;
    try {
      // Stat BEFORE reading: any write racing the read makes the on-disk mtime
      // diverge from the recorded one, so the stale primed model is rejected.
      const stat = await fs.stat(filePath);
      const buffer = await fs.readFile(filePath);
      const { content } = decodeBuffer(buffer);
      const { dialogs, instances, prototypes, isQuestFile, routines, functions, voiceIds, semanticModel, parseErrors } =
        extractFileMetadataFromSource(content, filePath);

      answer = {
        id,
        dialogs,
        instances,
        prototypes,
        isQuestFile,
        routines,
        functions,
        voiceIds,
        // The worker's IPC uses the V8 structured-clone serializer, which
        // ignores `toJSON`; plain JSON is what keeps a dialog's body to its one
        // owner, the function dictionary (#443).
        semanticModel: semanticModel && JSON.parse(JSON.stringify(semanticModel)),
        parseErrors,
        mtimeMs: stat.mtimeMs
      };
    } catch (error) {
      answer = failed(error);
    }
    await replyOverIpc(send, answer, failed);
  });
}
