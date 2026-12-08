// The real `metadata.worker.ts`, forked the way the pool forks it (#583), with
// one seam: `fs.promises.stat`, which the worker reads before the file.
//
//   a path containing `unclonable`  stats with an `mtimeMs` that is a
//                                   function, which structured clone refuses.
//   a path containing `hold`        prints `started`, then blocks until
//                                   `<path>.go` exists — so the test can close
//                                   the channel while the request is running.
require('tsx/cjs');
const fs = require('fs');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const stat = fs.promises.stat;

fs.promises.stat = async (filePath, ...rest) => {
  const real = await stat(filePath, ...rest);
  if (String(filePath).includes('unclonable')) return { mtimeMs: () => real.mtimeMs };
  if (String(filePath).includes('hold')) {
    process.stdout.write('started\n');
    const until = Date.now() + 30000;
    while (!fs.existsSync(`${filePath}.go`) && Date.now() < until) pause(5);
  }
  return real;
};

require('../../../src/main/workers/metadata.worker');
