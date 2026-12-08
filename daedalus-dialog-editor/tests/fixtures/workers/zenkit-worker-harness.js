// The real `zenkit.worker.ts`, forked the way `WorldService` forks it (#583),
// with the native addon replaced before the worker loads it — this test is
// about the reply channel, and must not need a built `zenkit-node`.
//
//   mountAssets of `hold:<gate>`  prints `started`, then blocks inside
//                                 `openVfs` until `<gate>` exists.
//   assets at `unclonable`        lists a function, which structured clone
//                                 refuses.
require('tsx/cjs');
const fs = require('fs');
const path = require('path');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const workerDir = path.join(__dirname, '../../../src/main/workers');
const addon = require.resolve('zenkit-node', { paths: [workerDir] });

require.cache[addon] = {
  id: addon,
  filename: addon,
  loaded: true,
  exports: {
    openVfs(sources) {
      const source = sources[0] || '';
      if (source.startsWith('hold:')) {
        process.stdout.write('started\n');
        const until = Date.now() + 30000;
        while (!fs.existsSync(source.slice('hold:'.length)) && Date.now() < until) pause(5);
      }
      return {};
    },
    closeVfs() {},
    vfsList(_vfs, where) {
      return where === 'unclonable' ? [() => 'a function cannot be cloned'] : [];
    },
  },
};

require(path.join(workerDir, 'zenkit.worker'));
