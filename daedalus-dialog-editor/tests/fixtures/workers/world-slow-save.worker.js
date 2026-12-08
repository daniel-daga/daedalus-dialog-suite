// Stub zenkit worker whose requests can be held mid-run (#566, #575). Like the
// real worker it is synchronous: it reports its phase, blocks inside the
// "native" call, and only then does its work and answers — so a SIGKILL that
// lands mid-save leaves no file, exactly what a killed `saveWorld` loses.
//
// A request blocks while `<world>/<op>.hold` exists, where `<world>` is the
// path the last `open` named; the test removes the file to let it go. A hold
// that is never removed is the wedged native call only the timeout's SIGKILL
// ends. Gating on a file rather than a sleep is what keeps the tests from
// racing a slow machine: the test knows the worker is inside the call (it saw
// the phase) and decides when the call ends.
const fs = require('fs');
const path = require('path');

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
let world = null;

function hold(op) {
  if (world === null) return;
  const gate = path.join(world, `${op}.hold`);
  const until = Date.now() + 60000;
  while (fs.existsSync(gate) && Date.now() < until) pause(5);
}

process.on('message', (msg) => {
  if (msg.op === 'open') {
    world = msg.payload.worldPath;
    process.send({ id: msg.id, ok: true, result: { worldPath: world } });
    return;
  }
  process.send({ id: msg.id, type: 'phase', phase: msg.op });
  hold(msg.op);
  if (msg.op === 'save') fs.writeFileSync(msg.payload.targetPath, 'saved');
  process.send({ id: msg.id, ok: true, result: msg.op === 'save' ? null : { op: msg.op } });
});
