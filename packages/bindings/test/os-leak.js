// Calls each function of the `os` binding many times: memory must not grow. Prints the time of a call as well.
//   edge --expose-internals --expose-gc os-leak.js
'use strict';
const b = require('internal/test/binding').internalBinding('os');
const calls = {
  getAvailableParallelism: [], getCPUs: [], getFreeMem: [], getHomeDirectory: [{}], getHostname: [{}],
  getInterfaceAddresses: [{}], getLoadAvg: [[]], getOSInformation: [{}], getPriority: [0, {}], getTotalMem: [],
  getUptime: [{}], getUserInfo: [{ encoding: 'buffer' }, {}], setPriority: [0, 0, {}],
};
let failed = false;
for (const [name, args] of Object.entries(calls)) {
  const run = (n) => { for (let i = 0; i < n; i++) b[name](...args); };
  const settled = () => { global.gc(); global.gc(); return process.memoryUsage.rss(); };
  // getCPUs is slow, and at a thousand calls a few pages of the heap's own coming and going read as a leak.
  const n = name === 'getCPUs' ? 4000 : 10000;
  run(n);
  const before = settled(), start = process.hrtime.bigint();
  run(n);
  const ns = Number(process.hrtime.bigint() - start) / n;
  run(n * 2);
  const grown = (settled() - before) / (n * 3);
  const leaks = grown > 32; // the smallest block malloc gives, on every call
  failed ||= leaks;
  console.log(`${leaks ? 'LEAK' : 'ok  '} ${name.padEnd(24)} ${ns.toFixed(0).padStart(8)} ns  ${grown.toFixed(1).padStart(7)} bytes kept per call`);
}
process.exit(failed ? 1 : 0);
