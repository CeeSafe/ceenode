'use strict';
// Prints internalBinding('symbols'): its keys in order, each symbol's description and attributes, and whether lib/ and
// the runtime's C++ use the same symbols. Compared with Node's output. Run with --expose-internals.
const { internalBinding } = require('internal/test/binding');

const out = (...parts) => console.log(parts.map(String).join(' '));
const flags = (d) => `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;

const symbols = internalBinding('symbols');
out('same object', internalBinding('symbols') === symbols, Object.isExtensible(symbols), Object.isFrozen(symbols));
for (const key of Reflect.ownKeys(symbols)) {
  const d = Object.getOwnPropertyDescriptor(symbols, key);
  out(String(key), typeof d.value, d.value.description, flags(d), Symbol.keyFor(d.value) === undefined);
}
const all = Object.values(symbols);
out('distinct', new Set(all).size === all.length);

// lib/ reads the same symbols.
const asyncHooks = require('internal/async_hooks');
out('async_hooks', asyncHooks.symbols.async_id_symbol === symbols.async_id_symbol,
    asyncHooks.symbols.trigger_async_id_symbol === symbols.trigger_async_id_symbol,
    asyncHooks.symbols.owner_symbol === symbols.owner_symbol);
const util = require('internal/util');
out('util', util.kEmptyObject !== undefined);
const { kTransfer, kClone, kDeserialize, kTransferList } = require('internal/worker/js_transferable');
out('transferable', kTransfer === symbols.messaging_transfer_symbol, kClone === symbols.messaging_clone_symbol,
    kDeserialize === symbols.messaging_deserialize_symbol, kTransferList === symbols.messaging_transfer_list_symbol);

// What the runtime's C++ does with them: a socket's handle names its owner, a timer has its ids, a MessagePort runs
// its oninit hook, a cloned object comes back through the deserialize symbol.
const net = require('net');
const server = net.createServer((socket) => {
  out('server socket owner', socket._handle[symbols.owner_symbol] === socket);
  socket.end();
});
server.listen(0, '127.0.0.1', () => {
  const client = net.connect(server.address().port, '127.0.0.1', () => {
    out('client socket owner', client._handle[symbols.owner_symbol] === client);
  });
  client.on('close', () => {
    server.close();
    const t = setTimeout(() => {}, 1);
    out('timer ids', typeof t[symbols.async_id_symbol], typeof t[symbols.trigger_async_id_symbol]);
    clearTimeout(t);
    const { MessageChannel } = require('worker_threads');
    const { port1, port2 } = new MessageChannel();
    out('port oninit', typeof port1[symbols.oninit], port1[symbols.no_message_symbol] === undefined);
    const { BlockList } = require('net');
    const list = new BlockList();
    list.addAddress('10.0.0.1');
    port2.on('message', (m) => {
      out('cloned BlockList', m instanceof BlockList, m.check('10.0.0.1'), m.check('10.0.0.2'));
      port1.close();
      worker();
    });
    port1.postMessage(list);
  });
});

// A Worker is another isolate: its own symbols, with the same keys and descriptions.
function worker() {
  const { Worker } = require('worker_threads');
  const w = new Worker(`
    const s = require('internal/test/binding').internalBinding('symbols');
    require('worker_threads').parentPort.postMessage(Reflect.ownKeys(s).map((k) => k + '=' + s[k].description).join());
  `, { eval: true });
  w.on('message', (m) => out('worker', m === Reflect.ownKeys(symbols).map((k) => k + '=' + symbols[k].description).join()));
  w.on('exit', (code) => out('worker exit', code));
}
