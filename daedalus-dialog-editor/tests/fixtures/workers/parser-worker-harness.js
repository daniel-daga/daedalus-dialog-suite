// The real `parser.worker.ts`, forked the way `ForkedWorker` forks it, with one
// seam: a `generate` request whose model carries `__harness` is answered by
// this file instead of the code generator (#576). The worker's own message
// listener, its reply chain and Node's `serialization: 'advanced'` channel are
// all real — that is what the stubbed `process.send` tests cannot reach.
//
//   unclonable  answers with a function, which structured clone refuses.
//   hold        prints `started`, then blocks until the file named by
//               `model.gate` exists — so the test can close the channel while
//               the worker is still inside the request.
require('tsx/cjs');
const fs = require('fs');
const { CodeGeneratorService } = require('../../../src/main/services/CodeGeneratorService');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const generate = CodeGeneratorService.prototype.generateCode;

CodeGeneratorService.prototype.generateCode = function (model, ...rest) {
  const harness = model && model.__harness;
  if (harness === 'unclonable') return () => 'a function cannot be cloned';
  if (harness === 'hold') {
    process.stdout.write('started\n');
    const until = Date.now() + 30000;
    while (!fs.existsSync(model.gate) && Date.now() < until) pause(5);
    return 'answered after the channel closed';
  }
  return generate.call(this, model, ...rest);
};

require('../../../src/main/workers/parser.worker');
