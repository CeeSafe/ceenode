// What the `block_list` binding does, as JSON, to compare builds of Edge.js, and Node, with each other:
//   node --expose-internals block-list-dump.js
'use strict';
const { internalBinding } = require('internal/test/binding');
const b = internalBinding('block_list');
const { AF_INET: V4, AF_INET6: V6, SocketAddress, BlockList } = b;
const attempt = (f) => { try { const r = f(); return r === undefined ? 'undefined' : r; } catch (e) { return `threw ${e.name} ${e.code}: ${e.message}`; } };
const at = (text, port = 0, flow = 0) => new SocketAddress(text, port, text.includes(':') ? V6 : V4, flow);
const describe = (C) => ({ name: C.name, methods: Object.getOwnPropertyNames(C.prototype).sort()
  .filter((m) => m !== 'legacyDetail') }); // only Node's QUIC calls that one
const out = { keys: Object.keys(b).sort(), V4, V6, classes: [describe(SocketAddress), describe(BlockList)] };

// Addresses: how each is read and written.
const texts = ['1.2.3.4', '0.0.0.0', '255.255.255.255', '::', '::1', '1::', '2001:DB8::1', '::ffff:1.2.3.4', '::1.2.3.4',
  'fe80:0:0:0:1:0:0:1', '1:2:3:4:5:6:7:8', '0:0:1:0:0:0:1:0'];
out.addresses = texts.map((t) => attempt(() => at(t, 65535, 0xfffff).detail({ kept: 1 })));
const wrong = [['', V4], ['1.2.3', V4], ['1.2.3.256', V4], ['1.2.3.4 ', V4], ['01.2.3.4', V4], ['::1', V4], ['1.2.3.4', V6],
  [':::', V6], ['1:2:3:4:5:6:7:8:9', V6], ['g::', V6], ['1.2.3.4\0x', V4], ['x'.repeat(5000), V6], ['::1%lo', V6]];
out.wrong = wrong.map(([t, f]) => attempt(() => new SocketAddress(t, 0, f, 0).detail({})));
out.flow = attempt(() => at('::1', 0, 0x12345).flowlabel());

// Rules, against a brute force of addresses near their edges.
const near = ['0.0.0.0', '1.1.1.0', '1.1.1.1', '1.1.1.2', '1.1.1.9', '1.1.1.10', '1.1.1.11', '1.1.2.0', '10.0.0.0', '10.255.255.255', '11.0.0.0',
  '127.255.255.255', '128.0.0.0', '255.255.255.255'];
const probes = [...near, ...near.map((t) => `::ffff:${t}`), '::', '::1', '::1.1.1.1', '2001:db8::', '2001:db8::1', '2001:db8::ff', '2001:db8::100',
  '2001:db8:0:1::', '2001:db7:ffff:ffff:ffff:ffff:ffff:ffff', '2001:db9::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '::fffe:1.1.1.1', '7fff::', '8000::'];
const rules = {};
const rule = (name, add) => {
  const list = new BlockList();
  const added = attempt(() => add(list));
  rules[name] = { added, rules: list.getRules(), blocked: probes.filter((p) => list.check(at(p))) };
};
for (const t of ['1.1.1.1', '::ffff:1.1.1.1', '2001:db8::1', '::']) rule(`address ${t}`, (l) => l.addAddress(at(t)));
for (const [s, e] of [['1.1.1.1', '1.1.1.10'], ['1.1.1.1', '1.1.1.1'], ['1.1.1.10', '1.1.1.1'], ['2001:db8::1', '2001:db8::ff'],
  ['::ffff:1.1.1.1', '::ffff:1.1.1.10'], ['1.1.1.1', '::ffff:1.1.1.10'], ['::ffff:1.1.1.1', '1.1.1.10'], ['1.1.1.1', '2001:db8::1'],
  ['::1', '1.1.1.1'], ['::', 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'], ['0.0.0.0', '255.255.255.255']]) {
  rule(`range ${s} ${e}`, (l) => l.addRange(at(s), at(e)));
}
for (const [t, prefixes] of [['1.1.1.1', [0, 1, 7, 8, 9, 24, 28, 31, 32]], ['128.0.0.0', [0, 1]],
  ['2001:db8::1', [0, 1, 31, 32, 48, 64, 120, 127, 128]], ['::ffff:1.1.1.1', [0, 80, 95, 96, 104, 120, 128]]]) {
  for (const p of prefixes) rule(`subnet ${t}/${p}`, (l) => l.addSubnet(at(t), p));
}
out.rules = rules;
const many = new BlockList();
many.addAddress(at('1.1.1.1')); many.addRange(at('2.0.0.0'), at('2.0.0.9')); many.addSubnet(at('2001:db8::'), 32);
out.order = [many.getRules(), ['1.1.1.1', '2.0.0.5', '2001:db8::7', '3.0.0.0'].map((t) => many.check(at(t))), new BlockList().getRules()];
process.stdout.write(JSON.stringify(out, null, 1) + '\n');
