// Everything the `os` binding gives, as JSON, to compare one build of Edge.js with another:
//   edge --expose-internals os-dump.js
// Values that change from moment to moment are given as their type.
'use strict';
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('os');
const { os: constants } = internalBinding('constants');
const shape = (o) => ({ proto: Object.getPrototypeOf(o) === null, frozen: Object.isFrozen(o), entries: Object.entries(o) });
const attempt = (f) => { const ctx = {}; let r; try { r = f(ctx); } catch (e) { r = `threw ${e.name}`; } return { r, ctx }; };
const load = [-1, -1, -1];
const cpus = b.getCPUs();
const out = {
  keys: Object.keys(b),
  functions: Object.keys(b).filter((k) => typeof b[k] === 'function').map((k) => b[k].name),
  isBigEndian: b.isBigEndian,
  hostname: b.getHostname({}), home: b.getHomeDirectory({}), info: b.getOSInformation({}),
  parallelism: b.getAvailableParallelism(), total: b.getTotalMem(),
  free: typeof b.getFreeMem(), uptime: typeof b.getUptime({}),
  load: [b.getLoadAvg(load), load.every((n) => n >= 0)],
  cpus: [Array.isArray(cpus), cpus.length, cpus.map((v, i) => (i % 7 < 1 ? v : typeof v))],
  interfaces: b.getInterfaceAddresses({}),
  user: shape(b.getUserInfo(undefined, {})),
  userBuffer: shape(b.getUserInfo({ encoding: 'buffer' }, {})),
  userOther: shape(b.getUserInfo({ encoding: 'latin1' }, {})),
  userThrows: attempt((ctx) => b.getUserInfo({ get encoding() { throw new RangeError('x'); } }, ctx)),
  priority: attempt((ctx) => b.getPriority(0, ctx)),
  priorityMissing: attempt((ctx) => b.getPriority(2 ** 30, ctx)),
  setPriority: attempt((ctx) => b.setPriority(0, 0, ctx)),
  setPriorityMissing: attempt((ctx) => b.setPriority(2 ** 30, 0, ctx)),
  constants: { ...shape(constants), entries: Object.entries(constants).map(([k, v]) => [k, typeof v === 'object' ? shape(v) : v]) },
};
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
