# ceenode

A full Node.js replacement with its native layer in CeeSafe. Node's own JavaScript library and V8 stay as they are;
the C++ between them is replaced one binding at a time over N-API, starting from
[Edge.js](https://github.com/wasmerio/edgejs). Node's own tests decide whether a swap is correct.

## In CeeSafe so far

| Binding | Replaces | Judged against |
|---|---|---|
| `os` | `edge_os.cc` | the C++ build: the same output |
| `block_list` (`net.BlockList`, `net.SocketAddress`) | `binding_block_list.cc` | Node 24.13.1: the same output, where the C++ differs |
| `string_decoder` | `edge_string_decoder.cc` | Node 24.13.1: the same output |
| `signal_wrap` (`process.on('SIGINT')` and the other signals) | `edge_signal_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `credentials` (`process.getuid()`, `setuid()`, `getgroups()`, `os.tmpdir()`, HOME and NODE_PATH for modules) | `binding_credentials.cc` | Node 24.13.1: the same output, as root and not, and in secure mode, where the C++ differs |
| `performance` (`perf_hooks`: histograms, `monitorEventLoopDelay`, `performance.now()` and `timeOrigin`, `nodeTiming`, `eventLoopUtilization`) | `binding_performance.cc` | Node 24.13.1: the same output, where the C++ differs |
| `fs_event_wrap` (`fs.watch()`, `fs.promises.watch()`) | `binding_fs_event_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `encoding_binding` (`TextEncoder`, `TextDecoder` for UTF-8, `url.domainToASCII()` and `domainToUnicode()`) | `edge_encoding.cc` | Node 24.13.1: the same output, where the C++ differs |
| `url` (`URL`, its setters, `URL.canParse()`, `url.format()` of a URL, `url.pathToFileURL()`, `url.domainToASCII()`) | `edge_url.cc` | Node 24.13.1: the same output, where the C++ differs |
| `spawn_sync` (`child_process.spawnSync()`, `execSync()`, `execFileSync()`) | `edge_spawn_sync.cc` | Node 24.13.1: the same output, where the C++ differs |
| `uv` (`util.getSystemErrorName()`, `getSystemErrorMap()` and `getSystemErrorMessage()`, the message of every system error) | the uv binding in `edge_module_loader.cc` | Node 24.13.1: the same output, where the C++ differs |
| `fs_dir` (`fs.opendir()`, `fs.opendirSync()`, `fs.Dir`, and what reads directories through them, as `fs.cp()`) | `binding_fs_dir.cc` | Node 24.13.1: the same output, where the C++ differs |
| `symbols` (the symbols lib/ and the runtime's C++ share: a handle's owner, async ids, MessagePort's hooks, transfer) | `binding_symbols.cc` | Node 24.13.1: the same output, where the C++ differs |
| `config` (`navigator.language`, `process.features`, what lib/ knows of the build) | `binding_config.cc` | Node 24.13.1: the same output, where the C++ differs |
| `process_wrap` (`child_process.spawn()`, `exec()`, `execFile()`, `fork()`, and `cluster`'s workers) | `edge_process_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `zlib` (`zlib`'s streams and sync and callback functions for deflate, gzip, Brotli and Zstandard, `zlib.crc32()`, `CompressionStream` and `DecompressionStream`) | `binding_zlib.cc` | Node 24.13.1: the same output, where the C++ differs |
| `icu` (`TextDecoder`, `buffer.transcode()`, the column widths of `util.inspect()`, `console.table()` and `readline`) | `binding_icu.cc` | Node 24.13.1: the same output, where the C++ differs |
| `http_parser` (`http` and `https`: the HTTP/1 parser of requests and responses, and the server's list of connections for its timeouts) | `edge_http_parser.cc` | Node 24.13.1: the same output, where the C++ differs |
| `url_pattern` (`URLPattern`) | `edge_url_pattern.cc` | Node 24.13.1: the same output, where the C++ differs |
| `cares_wrap` (`dns`: `lookup()` and `lookupService()`, and the c-ares queries behind `dns.Resolver`, `resolve*()` and `reverse()`, callbacks and promises) | `edge_cares_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `udp_wrap` (`dgram`: UDP sockets, their sends and messages, multicast and buffer sizes, and `cluster`'s over them) | `edge_udp_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `blob` (`Blob`, `File`, `fs.openAsBlob()`, `URL.createObjectURL()` and `revokeObjectURL()`, `buffer.resolveObjectURL()`) | `binding_blob.cc` | Node 24.13.1: the same output, where the C++ differs |
| `buffer` (`Buffer`'s strings, searches, comparisons, fills, copies and swaps, `atob()`, `btoa()`, `isUtf8()`, `isAscii()`) | `edge_buffer.cc` | Node 24.13.1: the same output, where the C++ differs |
| `process_methods` (`process.cwd()`, `chdir()`, `umask()`, `hrtime()`, `uptime()`, `kill()`, `abort()`, `execve()`, `cpuUsage()`, `memoryUsage()`, `resourceUsage()`, `loadEnvFile()`) | most of the binding in `edge_process.cc` | Node 24.13.1: the same output, where the C++ differs |
| `tty_wrap` (`tty.ReadStream`, `tty.WriteStream`, `tty.isatty()`, and `process.stdin`, `stdout` and `stderr` on a terminal) | `edge_tty_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `pipe_wrap` (`net`'s sockets and servers on a path, a child process's `stdio` pipes and its IPC channel with the handles sent over it, and `process.stdin`, `stdout` and `stderr` on a pipe) | `edge_pipe_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `tcp_wrap` (`net`'s sockets and servers on an address and a port, under `http`, `https`, `http2`, `tls` and `cluster`) | `edge_tcp_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `stream_wrap` (the requests of a write and a shutdown, and the writing, the reading and the life of every socket, pipe and terminal: `socket.write()`, `end()`, `cork()`, `'data'`, `pause()`, the `onread` option's buffer, `destroy()` and `'close'`, `ref()` and `unref()`, what `async_hooks` and `process.getActiveResourcesInfo()` say of them, the handles a child process is sent, and what `http`, `tls` and `http2` write and read under them) | `edge_stream_wrap.cc`, `edge_stream_listener.cc`, and the writes, shutdowns, reads, closes and async resources of `edge_stream_base.cc` | Node 24.13.1: the same output, where the C++ differs |
| `js_stream` (a stream written in JavaScript under a native consumer: `tls.connect({ socket })` and `http2` over any `Duplex`) | `edge_js_stream.cc` | Node 24.13.1: the same output, where the C++ differs |
| `stream_pipe` (one native stream piped into another, as `http2`'s `respondWithFile()` and `respondWithFD()` do) | `binding_stream_pipe.cc` | Node 24.13.1: the same output, where the C++ differs |
| `fs`'s `FileHandle` (what `fs.promises.open()` gives: its reading as a stream under `readableWebStream()` and `http2`'s `respondWithFile()`, `close()`, and the warning of one that is collected while open) | the class in `binding_fs.cc` | Node 24.13.1: the same output, where the C++ differs |
| `fs` (`node:fs`: every operation, at once, with a callback or with a promise, on files, directories, links, modes, owners and times; `fs.readFileSync()` and `writeFileSync()` of text, `fs.cpSync()` and `fs.rmSync()`, `fs.watchFile()`, and how the module loader finds and reads files) | `binding_fs.cc`, `edge_fs.cc` | Node 24.13.1: the same output, where the C++ differs |
| `tls_wrap` (`tls`, and so `https` and `http2` over it: handshakes, sessions and tickets, ALPN, SNI, OCSP, pre-shared keys, client certificates, what `getPeerCertificate()`, `getCipher()` and the like say, and TLS over any stream, TLS among them) | `edge_tls_wrap.cc` | Node 24.13.1: the same output, where the C++ differs |
| `http2` (`http2`: sessions and streams of clients and servers over any stream, headers, trailers, server push, flow control, padding, priorities, pings, settings, ALTSVC, ORIGIN and GOAWAY, and its entries in `perf_hooks`) | `binding_http2.cc` | Node 24.13.1: the same output, where the C++ differs |
| `messaging` (`MessagePort`, `MessageChannel`, `BroadcastChannel`, `structuredClone()`, and what is sent to a worker and from one: ports, files, blobs, block lists, socket addresses, histograms, keys and certificates among them) | `binding_messaging.cc` | Node 24.13.1: the same output, where the C++ differs |
| `worker` (`new Worker()`: its thread, limits, arguments and environment, `terminate()`, and what it is asked for: `cpuUsage()`, `getHeapStatistics()`, `getHeapSnapshot()`, `startCpuProfile()`, `startHeapProfile()`, and its part of a report) | `binding_worker.cc` | Node 24.13.1: the same output, where the C++ differs |
| `options` (every option of the command line, `NODE_OPTIONS`, `--env-file` and `--experimental-config-file`, for the process and for each worker, and what `lib/` asks of them) | `binding_options.cc` and the reading of options in `edge_cli.cc` | Node 24.13.1: the same output, where the C++ differs |
| `permission` (`--permission`: `process.permission.has()`, and the checks before files, processes, workers, addons and the inspector are used) | `binding_permission.cc` | Node 24.13.1: the same output, where the C++ differs |
| `report` (`process.report`, and the reports of a signal, an uncaught error and a fatal one) | the reports in `edge_process.cc` | Node 24.13.1: the same output, where the C++ differs |
| `trace_events` (`--trace-event-categories`, `trace_events.createTracing()`, and the events of the runtime, of V8 and of these bindings) | the stub in `edge_module_loader.cc`, which traced nothing | Node 24.13.1: the same events, where the C++ differs |
| `v8` and `internal_only_v8` (`v8`'s heap statistics, those of the C++ heap, `setFlagsFromString()`, `startCpuProfile()`, `GCProfiler`, `queryObjects()`, `setHeapSnapshotNearHeapLimit()` and `--heapsnapshot-near-heap-limit`) | `binding_v8.cc` and `binding_internal_only_v8.cc`, mostly stubs | Node 24.13.1: the same output, where the C++ differs |
| `heap_utils` (`v8.writeHeapSnapshot()`, `v8.getHeapSnapshot()`, `--heapsnapshot-signal`) | the stubs in `binding_heap_utils.cc` | Node 24.13.1: the same output, where the C++ differs |
| `serdes` (`v8.serialize()`, `v8.deserialize()`, `v8.Serializer`, `v8.Deserializer`) | `binding_serdes.cc` and the V8 provider's | Node 24.13.1: the same output |
| `async_wrap` and `async_context_frame` (`async_hooks`: `createHook()`, `AsyncResource`, `AsyncLocalStorage`, `executionAsyncId()` and its kin; `v8.promiseHooks`; and the async id, the hooks and the store of every callback of the runtime's) | `edge_async_wrap.cc`, `binding_async_wrap.cc`, `binding_async_context_frame.cc` | Node 24.13.1: the same output, where the C++ differs |
| `timers` (`setTimeout()`, `setInterval()`, `setImmediate()`, and the event loop's own call of them) | `edge_timers_host.cc` and the timers of `edge_environment.cc` | Node 24.13.1: the same output |
| `task_queue` (`process.nextTick()`, `queueMicrotask()`, `'unhandledRejection'` and its kin, and the end of every callback of the runtime's, where the two queues run) | `edge_task_queue.cc` | Node 24.13.1: the same output, where the C++ differs |
| `util` (`util.getCallSites()`, `util.parseEnv()`, what `util.inspect()` asks of promises, proxies, maps and class names, and what lib/ asks of the engine besides) | `edge_util.cc`, `binding_util.cc` | Node 24.13.1: the same output, where the C++ differs |
| `errors` (what becomes of an error that nobody caught: what is printed, asked of `lib/` and reported, and the exit code) | `edge_errors_binding.cc`, and what `edge_runtime.cc` had of the same | Node 24.13.1: the same output, where the C++ differs |
| `contextify` (`vm`: contexts over an object and without one, scripts, `compileFunction()`, time limits, `breakOnSigint`, code caches and `measureMemory()`; and how CommonJS modules are compiled and ES modules told from them) | the binding in `edge_module_loader.cc` and the V8 provider's | Node 24.13.1: the same output, where the C++ differs |
| `module_wrap` (ES modules: linking, instantiating and evaluating them, `import()`, `import.meta`, `require()` of one; and `vm.SourceTextModule` and `vm.SyntheticModule`) | `binding_module_wrap.cc` and the V8 provider's | Node 24.13.1: the same output, where the C++ differs |
| `wasm_web_api` (`WebAssembly.compileStreaming()` and `instantiateStreaming()`) | `binding_wasm_web_api.cc`, which kept `lib/`'s function and never called it | Node 24.13.1: the same output; the C++ build has neither function |
| `types` (`util.types`, and `lib/`'s checks of what it is given) | the binding in `edge_util.cc` | Node 24.13.1: the same output, where the C++ differs |
| `crypto`: digests, HMAC, random bytes, primes and the switches (`createHash()`, `hash()`, `createHmac()`, `randomBytes()` and its kin, `generatePrime()`, `checkPrime()`, `timingSafeEqual()`, `setFips()`, `setEngine()`, `secureHeapUsed()`); keys, their making and their forms (`KeyObject`, `createPrivateKey()` and its kin, `generateKeyPair()`, `generateKey()`, JWKs, keys in messages); ciphers (`createCipheriv()`, `createDecipheriv()`, `publicEncrypt()` and its kin, `getCiphers()`, `getCipherInfo()`); signatures (`createSign()`, `createVerify()`, `sign()`, `verify()`); key agreement (`createDiffieHellman()`, `getDiffieHellman()`, `createECDH()`, `diffieHellman()`, `encapsulate()`, `decapsulate()`) and derivation (`hkdf()`, `pbkdf2()`, `scrypt()`, `argon2()`); what `subtle` does with all of these; and certificates (`X509Certificate`, `Certificate`'s signed public keys), secure contexts (`tls.createSecureContext()`) and root certificates (`tls.getCACertificates()`, `tls.setDefaultCACertificates()`, `NODE_EXTRA_CA_CERTS`, `--use-system-ca`) | `binding_crypto.cc`, `edge_crypto_binding.cc`, `edge_crypto_bio.cc`, `edge_crypto.cc` | Node 24.13.1: the same output, where the C++ differs |
| `constants` (`os.constants`, `fs.constants`, `crypto.constants`, `zlib.constants`, `require('constants')`) | `binding_constants.cc` | Node 24.13.1: the same output, where the C++ differs |

- `packages/napi`: N-API made safe. A value cannot outlive its call, and native state is given back only as its own type.
  Callbacks from the event loop enter through `Host`, in an `AsyncContext` that `async_hooks` sees, as Node's own do.
- `packages/bindings`: the bindings, built as one static library that Edge.js links.
- `packages/napi-test`: an addon that tests the first (`run.sh`, `SAN=1` for sanitizers), and what must not compile (`misuse.sh`).
- `edge`: the patch to Edge.js (written by `make-patch.py`), `build.sh`, `check.sh` (minutes) and `suite.sh` (Node's whole suite).

With these bindings Node's suite gives the C++ build's totals (332 fail, 321 skip) less the tests these pass and it fails:
`async-hooks/test-signalwrap`, seven of perf_hooks' (`test-perf-hooks-timerify-histogram-async` and `-sync`,
`test-perf-hooks-worker-timeorigin`, `test-performance-nodetiming` and `-uvmetricsinfo`, `sequential/test-perf-hooks`,
`sequential/test-performance-eventloopdelay`), uv's two (`test-uv-binding-constant`, `test-err-name-deprecation`) and
`test-binding-constants`, two of async_hooks' promises (`test-async-hooks-promise` and `-promise-triggerid`), and four
of TextDecoder's (`test-whatwg-encoding-custom-textdecoder`, `-textdecoder-fatal`, `-fatal-streaming` and
`-textdecoder-utf16-surrogates`), two of the HTTP parser's async hooks (`async-hooks/test-httpparser.request` and
`.response`), two of blobs (`test-blob-createobjecturl`, `test-worker-message-mark-as-uncloneable`), and
`test-dotenv`, and `test-accessor-properties` (the getters of a TTY's prototypes), and three of http2's
(`test-http2-client-destroy`, `test-http2-createwritereq` and `test-http2-perf_hooks`), and six of fs's
(`test-fs-error-messages`, `test-fs-filehandle`, `test-fs-promises-file-handle-close`, `test-fs-readdir-ucs2`,
`test-fs-realpath-pipe` and `async-hooks/test-statwatcher`), eight of messaging's (`test-messageport-hasref`,
`test-structuredClone-domexception` and `-global`, `test-worker-message-port-jstransferable-nested-untransferable` and
`-transfer-native`, `test-blob-file-backed`, `test-perf-hooks-histogram` and `test-whatwg-webstreams-transfer`), some
forty of the options' and the permission model's (`test-permission-*`, `test-cli-permission-*`, `test-cli-node-options`,
`test-cli-eval`, `test-dotenv-*`, `test-trace-env*`, `test-disable-proto-*` and others), all of the trace events'
(`test-trace-events-*`, with `test-module-print-timing`), most of the reports' (`test-error-reporting` and
`report/test-report-fatalerror-oomerror-*`), those of the heap's tools (`test-v8-collect-gc-profile*`,
`test-v8-cpu-profile`, `test-v8-query-objects`, `test-v8-version-tag`, `test-cppheap-stats`, `test-performance-gc`,
`test-heapsnapshot-near-heap-limit-*`, `sequential/test-heapdump*` and four more of heap snapshots), those of
`async_wrap`'s (`test-promise-hook-*`, six of `async-hooks/`, `test-async-hooks-recursive-stack-runInAsyncScope`,
`test-domain-async-id-map-leak`, `test-queue-microtask-uncaught-asynchooks`, `sequential/test-async-wrap-getasyncid` and
`sequential/test-without-async-context-frame`), `test-util-inspect`,
twenty-odd of `vm`'s, twenty-one of ES modules' and of `vm`'s modules (`test-vm-module-*`, `es-module/test-esm-detect-ambiguous`,
`module-hooks/test-async-loader-hooks-*never-settling*` and others), `es-module/test-wasm-web-api`, and
others that the patch's changes to the runtime mend: 63 fail in the last run, and a few more or fewer as races are lost
or won. Two of them pass on the C++ build:
`test-process-env-allowed-flags-are-documented`, as the inspector's options are taken here though Edge.js has no
inspector; and, in some runs, `test-process-finalization`, whose object V8's scavenger takes when it runs just before the worker's exit, on either
build, where that of Node's older V8 leaves it. `test-worker-stack-overflow-stack-size`, which crashes on the C++ build,
fails here on a busy machine, as V8 compiles its function later in one worker than in another. The others that differ
from run to run are races that the C++ build has as well: `test-worker-terminate-microtask-loop`, `test-worker-nexttick-terminate`,
`test-worker-fshandles-*`, `test-tls-connect-abort-controller`,
`sequential/test-watch-mode`, `test-run-watch-*` and `es-module/test-wasm-memory-out-of-bound` (when the out-of-memory
fixtures below fill the cap),
`test-eventtarget-memoryleakwarning`, `abort/test-abort-fatal-error` and `report/test-report-fatalerror-oomerror-not-set`.

Known gaps:
- `signal_wrap` is a full async resource, as in Node, so `async-hooks/test-signalwrap` passes, where the C++ build fails
  it. N-API cannot reach Edge.js's list of active handles, so a ref'd `Signal` is missing from
  `process._getActiveHandles()`; `process.on` unrefs every one it makes, so this shows only through `--expose-internals`.
  Where Node stops the process on misuse (a second `start`, `start` on a closing handle) it throws or returns `UV_EINVAL`.
- `credentials` follows Node where Edge.js's C++ does not: a string id is a name, so `process.setuid('0')` looks up a
  user named "0" and fails, where the C++ build runs as root; `getgroups()` includes the effective group; errors are
  Node's (`EPERM`, with `errno` and `syscall`); and a set-user-id or file-capabilities program does not read HOME,
  NODE_PATH or TMPDIR (Node's secure mode), which the C++ build does. Node leaves the setters out of a worker's binding,
  which N-API cannot tell (lib/ replaces the public ones there anyway), and a worker that replaces `process.env` is read
  from the new object, where Node reads the old store. `check.sh` run with `--user root` also checks secure mode.
- `performance` has Node's HDR histograms (a port of the HdrHistogram_c that Node ships, so every count, percentile
  and mean is the same) and Node's milestones, where Edge.js's C++ records nothing and stamps every milestone with the
  binding's creation. The milestones come from the runtime: the patch has Edge.js's `main()`, its V8 start, each env's
  attach and its event loop call `EdgePerformanceMark`, which the C++ binding ignores. The time origin is the process's
  start as Edge.js's first static sees it, so `nodeStart` is the time to `main()`. The `gc` entries come from
  V8's own word of each collection (`v8`, below).
- `fs_event_wrap` has Node's prototypes (`FSEvent.prototype` with `start` and `initialized`, under HandleWrap's) and
  is an async resource from `new`, as in Node. Where Node stops the process (a second `start`, too few arguments, a path that is neither
  a string nor a Buffer, `initialized` after the close callback) it throws or returns undefined, and a `start` on a
  closing handle returns `UV_EINVAL`, where Node's reuses the handle and libuv aborts. A ref'd watcher is missing from
  `process._getActiveHandles()`, as with `signal_wrap`.
- `hasRef()` on a closing handle gives libuv's ref, as Node's does, in every handle here.
- `encoding_binding` decodes UTF-8 as the Encoding Standard does, one U+FFFD for each bad sequence as far as it is a
  valid start, where Edge.js's C++ gives one for each byte of a sequence cut short; and it encodes a lone surrogate as
  U+FFFD, where the C++ returns undefined (so `new TextEncoder().encode('\ud800')` is undefined there). IDNA is ada's,
  through its C API, as Node's is ada's C++. Where Node stops the process (`decodeUTF8()` with no arguments, an
  `encodeInto` destination that is not a Uint8Array) it throws. A SharedArrayBuffer is told apart as V8 would, by its
  `byteLength` getter, as N-API has no test for one. Decoding a megabyte takes up to a quarter longer than Node's
  simdutf; encoding one is faster than Node. Of Node's encoding tests, four fail on both builds, in Edge.js's C++ `icu`
  binding (UTF-16 and Shift_JIS); the web-platform tests for encoding and URLs can die on the C++ build as a Worker's vm
  contexts are torn down, so `check.sh` runs them on their own.
- `url` parses with ada through its C API, as Node's parses with ada's C++. `format` takes the parts out of the href by
  ada's offsets and puts the host through ada's `to_unicode`, which is what Node's `ada::url` serializes, as the C API
  has only the other URL type; a flag is true only if it is `true`, where Edge.js's C++ takes `1` or `'true'` for the
  default. `getOrigin`'s error has no `input`, as Node's has none. Where Node stops the process (an argument of the
  wrong kind, a `format` or `update` of an href that does not parse, an `update` action past 9, an empty path, a Windows
  hostname the URL refuses) it throws. If code run with `--expose-internals` detaches `urlComponents`' buffer, the
  components are no longer written, where Node writes into the memory it keeps. `canParse` has no V8 fast path, which N-API cannot make. The module loader's
  `pathToFileURL`, which is C++ in Node too, stays C++: the patch moves it out of `edge_url.cc` into a file of its own.
- `uv` takes libuv's names and messages from libuv, and its list from libuv's `UV_ERRNO_MAP`, as Node does. Its
  constants are read-only and fixed, and `process.binding('uv').errname()` warns under `--pending-deprecation` once in
  each env, as Node's do and the C++'s do not; it finds `process` on the global, where Node keeps its own. `getErrorMap` makes its Map with lib/'s primordials, so code that
  replaces `Map` or `Map.prototype.set` does not change it. A code is read as Node reads it on x86-64: a number cut to
  an integer, with NaN, `undefined` and a number out of int32's range as -2147483648. Where Node stops the process (a
  code that is not negative, or an argument that is neither a number nor `undefined`) it throws.
- `spawn_sync` runs the child on a loop of its own, as Node does, and reads the options in Node's order, with its checks
  and its errors (Edge.js's C++ returns EINVAL where Node throws a TypeError, takes strings and ArrayBuffers as input,
  refuses a function as the options, runs a child for stdio that Node refuses, and gives three outputs for one fd). Output is read in Node's 64 KiB chunks. Where Node
  stops the process (an empty stdio list, a stdio type it does not know, such as `overlapped`, a pipe neither readable
  nor writable) it throws, or, for the empty list, runs the child. A pipe's input is copied before the child starts,
  where Node reads it in place. A stdio list is read one entry at
  a time, so one that only claims a huge length is refused at its first entry. `--trace-sync-io` gives no warning,
  as Edge.js does not have it. How far past `maxBuffer` a
  child gets before it is stopped depends on the kernel's timing, as on Node: it is stopped at the first read past it.
- `fs_dir` runs each request's `oncomplete` in the request's async context, before and after hooks and all, and makes
  a DirHandle an async resource of its own (`DIRHANDLE`), as Node does: Edge.js's C++ called back outside any context.
  Its errors are Node's: an `opendirSync()` error does not name the path, an `opendir()` one does, and a close gives
  `null`. A handle dropped open is closed on garbage collection with Node's warning. Its requests are the `fs`
  binding's `FSReqCallback`s. Where Node stops the process or works on freed memory (too few
  arguments, a request that is not an `FSReqCallback`, a `bufferSize` that is not a number, a read or close after the
  close or while a request on the handle runs) it throws. Not here:
  a promise for `kUsePromises` (lib/ never asks this binding for one).
- `process_wrap` makes a Process an async resource from `new` (`PROCESSWRAP`), with HandleWrap's prototype (close,
  hasRef, ref, unref) under its own (spawn, kill), and runs `onexit` and the close callback in it, as Node does.
  Edge.js's C++ had one prototype with AsyncWrap's methods on it and called `onexit` after it had dropped the handle's
  ref. Its spawn() reads the options in Node's order, with Node's errors: Edge.js's C++ read fewer, returned EINVAL
  where Node throws a TypeError, and took a numeric string as kill()'s signal as EINVAL, where Node converts it. Where
  Node stops the process (an option of the wrong type, a stdio entry that is not an object or whose handle is not a
  stream, a second spawn, among them one from an option's getter) it throws, and a closed stream is refused. kill()
  before a spawn returns ESRCH. Two changes outside the binding go with it, as every CeeSafe handle's async context
  needs them: the patch gives `napi_async_init` Node's trigger id (the default trigger while one is set, else the
  execution id) where Edge.js's took the execution id alone, and runs the main script at execution id 1, as Node's
  StartExecution does, where Edge.js's ran it at 0, so that `executionAsyncId()` there is 1. Not here:
  the list `process._getActiveHandles()` reads.
- `zlib` follows Node's node_zlib.cc over the same zlib, Brotli and Zstandard that Edge.js builds. A handle is an
  async resource from `new` (`ZLIB`), and Node's prototype order, errors (`onerror(message, errno, code)`), lazy start of
  zlib, gzip-member and dictionary handling are all kept. The libraries' memory is reported to the engine, as Node's
  allocators do, so unused handles are collected (`test-zlib-unused-weak` passes when run without the V8 flag Edge.js
  refuses). A write on libuv's thread pool works on copies of its input and output, and the output is copied into the
  buffer when the write is done; an output buffer detached or shrunk during the write is reported through `onerror`
  (`ERR_INVALID_STATE`). A sync write works in place. Where Node stops the process (arguments of the wrong kind or out of range, a
  flush it does not know, a handle used before `init`, after `close` or while a write runs, a parameter it CHECKs) it
  throws. An env torn down while a write runs waits for the write to leave the pool, as Node's cleanup waits for its
  requests: Edge.js's C++ did not, and its build crashes when a Worker is terminated while Brotli compresses. zstd's
  pledged size is set through a small C++ function in the patch, as its `unsigned long long` has no CeeSafe type. Not
  here: V8's fast path for `crc32` (the function is still named `""`, as Node's is), and
  `--trace-sync-io`, which Edge.js does not have.
- `icu` follows Node's node_i18n.cc over Edge.js's ICU. `getConverter` gives an instance of Node's `Converter` class,
  kept for each env as Node keeps its template, whose ICU converter is closed when it is collected; a fatal converter
  stops at what it cannot decode, others write U+FFFD, and the converter's own flags (a BOM seen, Unicode) are kept as
  Node keeps them, even when the caller sets them. `decode` reads an ArrayBuffer, a SharedArrayBuffer or any view, and
  throws Node's `TypeError`s. `transcode` converts UTF-8 and UTF-16 strictly, as Node's simdutf does (an empty result
  is a failure there too), Latin-1 to UTF-16 directly, and everything else through ICU with Node's limits and
  substitute characters. Where Node stops the process (arguments of the wrong kind, or missing) it throws. With these,
  four of Node's TextDecoder tests that the C++ build fails pass. Not here: a `decode` whose input JavaScript
  detaches or shrinks while the flags are read sees the input as it is after.
- `http_parser` follows Node's node_http_parser.cc over llhttp, which Edge.js builds: the callbacks with Node's
  arguments, each in the parser's async context and with Node's task queues (run after kOnHeaders, kOnBody and
  kOnExecute, skipped after the others), what a callback throws thrown at the end of `execute` or, for a socket's
  reads, reported as uncaught, Node's errors and `bytesParsed`, and `ConnectionsList` in Node's order, with its
  timeouts. `consume()`
  takes a socket's reads in C, through a small listener in the patch, as Node's parser does. A parser parses its own
  copy of what `execute` gets, so JavaScript that detaches or changes the input in a callback changes nothing; a
  callback may execute, pause, close or free the parser, and `close()` marks it closed, so the rest of an execute
  under way calls nothing. Lists hold their parsers weakly. Where Node stops the process (arguments of the wrong
  kind, a second `consume()`) it throws, but `consume()` of what is not a stream handle stops it here too, as
  `abort/test-http-parser-consume` expects. The patch also has Node's `kSkipTaskQueues` for a callback scope, and a
  change to Edge.js's `napi_fatal_exception`: an `uncaughtException` listener that calls `process.exit()` exited
  with 7 there, as if it had thrown, and now exits as asked, as in Node; three of Node's http tests pass with it.
  Two async-hooks tests of the parser that the C++ build fails pass. The parser keeps
  the object that `initialize()` was given as its resource, which nothing else may keep.
- `url_pattern` is a port of ada's URLPattern, which Node's is glue over: its tokenizer, its parsers of patterns and
  of constructor strings, its canonicalizers and its matching, with URLs parsed by ada through its C API and the name
  tables generated from Node's ada (`gen-id-tables.py`). The regular expressions are JavaScript's, as Node's provider
  makes them (flags `v` and `s`, and `i` for `ignoreCase`), run as V8's `RegExp::Exec` runs them, through the
  regular expression's `exec`. A match's groups come in Node's order, which is that of the libstdc++
  `unordered_map` ada keeps them in: its hash and its bucket counts are emulated. A string with no base URL is
  resolved against an empty URL, as ada resolves it, so a relative one matches. Edge.js's C++ ran its patterns with
  `std::regex`, which drops the groups that do not take part in a match, and failed 466 of the web-platform test's
  cases; all pass here, as on Node. Where Node stops the process (arguments it does not expect)
  it throws, and the few patterns that ada does not define follow the URLPattern Standard. The getters have no
  names, as Node's have none; `exec` and `test` are plain functions (below).
- `cares_wrap` follows Node's cares_wrap.cc over c-ares, which Edge.js builds: a channel is an async resource from `new`
  (`DNSCHANNEL`), whose sockets libuv polls, with Node's timer and its fallback to the system's servers again after a
  refused query; a query is one too (`QUERYWRAP`), answered in the check phase as Node's native immediates are, and
  parsed as Node parses each type, the records' fields defined in Node's order, names as Latin-1 and TTLs, holes and
  ANY's hand-read SOA included. `getaddrinfo` and `getnameinfo` are libuv's requests (`GETADDRINFOREQWRAP`,
  `GETNAMEINFOREQWRAP`), with names made ASCII by ada's IDNA and addresses in the order asked for, and
  `process.getActiveResourcesInfo()` lists them until their `oncomplete` is done, as Node lists its requests; Edge.js's
  C++ listed queries there as well, and made no async resource of a channel. Where Node stops the process on misuse
  (arguments of the wrong kinds, counts or values) it throws.
- `udp_wrap` follows Node's udp_wrap.cc and handle_wrap.cc: a `UDP` is a libuv handle and an async resource
  (`UDPWRAP`) from `new` to its close, held until then as Node holds a handle, under `HandleWrap`'s and `AsyncWrap`'s
  prototypes, as in Node (`getAsyncId`, `asyncReset` and `getProviderType` among them, through two small C functions
  the patch adds: a context's async id, and the default trigger id). `process.getActiveResourcesInfo()` lists it as a
  `UDPWrap` while it keeps the loop alive, and `process._getActiveHandles()` gives its `dgram.Socket`, through Edge.js's
  list. `onmessage` gets each datagram in a Buffer of its own, with Node's address object; `send()` returns the length
  plus one when the datagram goes at once, and otherwise makes its `SendWrap` a request (`UDPSENDWRAP`, its trigger the
  socket's), listed as a `SendWrap` until `oncomplete` is done; `--test-udp-no-try-send` makes every send wait. The
  bytes of a send that waits are copied, where Node sends from the buffers in place. Edge.js's pipes get a socket's handle,
  and make a `UDP` for one another process sends, from the binding by C names. The part of
  `sequential/test-async-wrap-getasyncid` that is this binding's passes, where the C++ build fails it (the test fails
  on both builds, at bindings before this one). Where Node stops the process on misuse (arguments of the wrong kinds,
  counts or values) it throws; on a handle that is closing, the calls that would use its socket return `UV_EBADF`.
  `asyncReset`'s second argument, an async id to take, is not used, as N-API makes its own. Not here: the close
  callback as a property under a symbol (it is kept natively).
- `blob` follows Node's node_blob.cc and its DataQueue: a blob is a list of parts that blobs and their slices share,
  bytes, a blob within it, or a range of a file, read when the blob is and only while the file has the size and
  modification time it had (`EINVAL` once it changed). A `BlobReader` is an async resource (`BLOBREADER`) that holds
  its blob, and each `pull` gives what Node's does: a part's bytes in a new `ArrayBuffer` at once, a step with nothing
  between parts, or a read of a file of at most 64 KiB from the loop. Edge.js's C++ gave no step between parts, and its
  `lib/internal/blob.js` stopped a stream at an empty queue to suit; the patch gives Node's line back, which
  the CeeSafe build needs, as a stream then waits for the step with nothing. The bytes `createBlob` is given are
  copied, and their `ArrayBuffer` detached as Node detaches it (through `ArrayBuffer.prototype.transfer`, which leaves
  one that cannot be, as a WebAssembly memory's); Node keeps the buffer's memory instead. Blob URLs are kept by id, per
  env. A blob that is posted or cloned shares its data with the one that is made of it, in any thread, as Node's does.
  Where Node stops the process on misuse (arguments of the wrong kinds,
  counts or values, a callback that is a constructor, a second `pull` while a read waits) it throws. Not here: the
  `FILEHANDLE` and `FILEHANDLEREADWRAP` async resources of Node's file reads.
- `buffer` follows Node's node_buffer.cc and string_bytes.cc, and the libraries under them (nbytes for hex, base64
  and searches, simdutf for `atob()`'s rules and UTF-8's): Node's functions in Node's order, the seven that V8 calls by
  a fast path nameless as Node's are, and none of Edge.js's own. A string is read as its UTF-16 units: Latin-1 and
  ASCII keep each unit's low byte, UTF-8 writes whole characters only and a lone surrogate as U+FFFD, hex stops at the
  first pair that is not hex, and base64 takes both alphabets and passes over what is in neither, as far as the first
  `=`. The numbers of the encodings are node.h's now, in `string_decoder`'s `encodings` too, which lib gives both
  bindings; Edge.js's C++ had its own. Every index is checked against the memory as it is when it is used, after the
  last argument that can run JavaScript is read, and bytes that share memory with their target are moved as `memmove`
  moves them. `createUnsafeArrayBuffer` gives zeroed memory, where Node's leaves it as it was, and a size that cannot
  be had is a `RangeError`. A buffer of 2 GiB can be made, as in Node, which Edge.js's C++ could not: three of pummel's
  large-buffer tests pass that it fails, and `test-fs-write-buffer-large` runs where it is skipped. Where Node stops
  the process on misuse (arguments of the wrong kinds, counts or values) it throws. Not here: V8's fast calls.
- `tty_wrap` follows Node's tty_wrap.cc, stream_wrap.cc, stream_base.cc and handle_wrap.cc for what a TTY is to
  JavaScript: `TTY.prototype` has `getWindowSize` and `setRawMode`, over `LibuvStreamWrap.prototype` with a stream's
  methods and getters (`writeQueueSize` enumerable; `fd`, `bytesRead`, `bytesWritten`, `_externalStream` and `onread`
  not), over `HandleWrap.prototype` (`close`, `hasRef`, `ref`, `unref`), over `AsyncWrap.prototype`. Edge.js's C++ had
  one flat prototype, and properties on each handle; of the test's 180 lines of output it differs from Node on 77. The
  class and the libuv handle are CeeSafe's, and the writing, the reading, the closing and the async resource are
  `stream_wrap`'s, below. The patch gives Edge.js's stream base, in C++, a small C interface, where a stream holds the
  base, by which a consumer knows a stream, and the handle's memory.
  `fd` is libuv's own descriptor, not the one given. Raw mode is libuv's `UV_TTY_MODE_RAW_VT`, as Node's, and
  `setRawMode` and `setBlocking` take `true` and nothing else for yes. A handle answers by its state as Node's does:
  while it closes, with libuv's errors; in its close callback, with `UV_EINVAL` or libuv's; after it, with nothing,
  -1 for its async id and `UV_EBADF` for the window's size. A descriptor that is no terminal makes an object whose
  error is on the context (`errno`, `code`, `message`, `syscall`), which the async hooks are told of and whose methods
  answer `UV_EINVAL`. `asyncReset(resource)` keeps the resource on the handle under `resource_symbol` and tells the
  hooks of it, and `close(callback)` keeps the callback under `handle_onclose`. One of the base's answers is made
  Node's in the patch: a TTY is `TTYWrap` among the active resources. Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws. Not Node's: a handle has
  Edge.js's two async id symbols as properties of its own; the three prototypes under `TTY.prototype` are shared
  with `Pipe` and `TCP`; and Edge.js leaves the process's own three streams out
  of `process.getActiveResourcesInfo()`. The tests run themselves again in a pseudo-terminal, which `script` makes.
- `pipe_wrap` follows Node's pipe_wrap.cc and connection_wrap.cc: `Pipe.prototype` has `bind`, `listen`, `connect`,
  `open` and `fchmod`, over the same `LibuvStreamWrap.prototype`, `HandleWrap.prototype` and `AsyncWrap.prototype`
  objects that `TTY.prototype` is over, which are made once for an env, whichever of the bindings is loaded first;
  `PipeConnectWrap.prototype` is over that `AsyncWrap.prototype`, and `constants` cannot be written. Edge.js's C++
  had one flat prototype, with which the test cannot run to its end. A `PipeConnectWrap` is an async resource
  (`PIPECONNECTWRAP`, a `ConnectWrap` among the active requests) from `connect()` until its `oncomplete` has run with
  the status, the handle, itself, and whether the pipe can be read and written; before and after it has no async id
  and no provider. A server's `onconnection` gets a new `Pipe` that has accepted the connection, which the server's
  async resource triggers, and nothing when the connection cannot be accepted. A pipe made for IPC sends a handle
  with a write (a pipe, a TCP or a UDP handle; `UV_EINVAL` for an object that is no open handle) and keeps it on the
  request as `handle`; what it is sent arrives as `pendingHandle`, accepted into an object of the
  handle's class (see `stream_wrap`, below). A pipe answers by its state as Node's does: closing, `UV_EINVAL` for `bind` and `listen` and
  `UV_EBADF` for `fchmod`; after its close callback, nothing. Three things are made Node's in Edge.js's stream base,
  for every stream: a pipe that is a server is `PipeWrap` among the active resources; `onread` is the object's own,
  under a private symbol, there before the handle is made and after it has gone; and a handle that is closed lets go
  of the caller's buffer that it read into, as Node's wrap is gone by then.
  Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it
  throws; `connect` on a server and a second `connect` while one waits, which libuv has no place for, answer
  `UV_EINVAL` and `UV_EALREADY`. Not Node's: Edge.js's two async id symbols on a handle and a request, and the
  process's own streams left out of the active resources, as for a TTY.
- `tcp_wrap` follows Node's tcp_wrap.cc and connection_wrap.cc: `TCP.prototype` has `open`, `bind`, `listen`,
  `connect`, `bind6`, `connect6`, `getsockname`, `getpeername`, `setNoDelay`, `setKeepAlive` and `reset`, over the
  three prototypes that `TTY.prototype` and `Pipe.prototype` are over; `TCPConnectWrap.prototype` is over that
  `AsyncWrap.prototype`, and `constants` cannot be written. A handle has `reading` (false), `onconnection` (null) and
  the owner symbol (null) from the start, as Node's template gives them. Edge.js's C++ had one flat prototype, with
  which the test cannot run to its end; it set `reading` itself, and answered a second `readStart()` with 0, where
  Node's handle and this one answer `UV_EALREADY` and leave `reading` to net. A `TCPConnectWrap` is an async resource (`TCPCONNECTWRAP`, a
  `ConnectWrap` among the active requests) that its handle triggers, from `connect()` until its `oncomplete` has
  run; an address that is none of the family's is `UV_EINVAL` with no request made, and a second request while one
  waits is libuv's `UV_EALREADY`, which the hooks see made and destroyed, as on Node. The address is read as Node
  reads it: `String(value)` up to its first zero byte, the port's low 16 bits, the flags when they are a uint32 and
  `UV_TCP_IPV6ONLY` for IPv6 alone. A handle answers by its state as Node's does: closing and in its close callback,
  `UV_EINVAL` for `bind`, `listen` and `connect`, `UV_EBADF` for `open` and the names, libuv's 0 for the options and
  0 for `reset`; after it, `UV_EBADF` for everything. A handle made where no async resource runs is triggered by 0,
  as Node's, where Edge.js's stream base said 1; and a close callback stays on the object under `handle_onclose`
  once it has run. Where Node stops the process on
  misuse (arguments of the wrong kinds, counts or values) it throws. Not Node's: a `reset()` that libuv refuses, of a
  handle with no socket or one that is shutting down, answers libuv's error as Node's does and then closes the
  handle, with no callback; `connect` on a handle that
  is closing answers `UV_EINVAL` without asking libuv; and Edge.js's two async id symbols are on a handle and a
  request, as for a pipe.
- `stream_wrap` follows Node's stream_wrap.cc, stream_base.cc and stream_base-inl.h for the binding and for the
  writing of the handles that are libuv streams. The binding has `ShutdownWrap`, `WriteWrap`, the four indexes and
  `streamBaseState` in Node's order; the two classes are over the env's one `AsyncWrap.prototype`, and a
  `ShutdownWrap` has `oncomplete`, `callback` and `handle` (null) from the start. A `WriteWrap` or a `ShutdownWrap` is
  an async resource (`WRITEWRAP`, `SHUTDOWNWRAP`, triggered by its handle, among the active requests) only while a
  request runs: from the write that must wait, or the shutdown, until its `oncomplete(status, handle, error)` has
  run in the request's own async context; before and after, it has no async id and no provider, and can be a
  request again. A write goes to libuv at once, as far as it goes without waiting (`uv_try_write`), and only what is
  left becomes a request, so a write that is done at once leaves its request object untouched, whatever object that
  is. `streamBaseState` says how many bytes the write was given and whether libuv has some still to write, and
  `bytesWritten` counts as Node counts: a string short enough for Node to try first (16384 bytes of room, at three a
  unit for UTF-8 and two for UTF-16) is counted only when libuv has not refused it, everything else before it is
  tried. Strings are encoded here, as Node's StringBytes does it, with no JavaScript: a lone surrogate is U+FFFD in
  UTF-8, Latin-1 and ASCII are each unit's low byte, and `writev`'s chunks are views or values written as
  `String(chunk)` in the encoding that follows each (Latin-1 for what names none, as Node's default there). Edge.js's
  C++ called JavaScript's `Buffer.from` by name for every string and every chunk. Everything of a `writev` that can
  run JavaScript, an element's getter or a chunk's `toString`, runs before an address is taken, and a handle it
  closed answers as a closed one. What libuv has still to write is kept until it is done: bytes encoded from a
  string are the request's own, and a buffer's memory is held (below). When libuv is done, the stream's listeners are told,
  TLS and HTTP/2 among them. The array's address is asked of V8 each time it is written, and never kept. Where Node stops the process
  on misuse (arguments of the wrong kinds, counts or values) it throws, and a `writev` of no chunks writes nothing
  and answers 0; a request object is refused (a `TypeError`) only when a request is needed:
  what is no `WriteWrap` or `ShutdownWrap`, and one that has not finished, its own `oncomplete` included. On a pipe
  made for IPC anything that is an object or a function, and no open handle, is `UV_EINVAL` as the handle to send.
  As Node's, a failed request has no `error` property unless there is a message for it, where Edge.js's C++ made one
  `undefined`. One thing is mended in Edge.js's loop, in the
  patch: what a tick threw after an immediate was left pending over the loop's next step, where the first callback,
  a read's, ended with it and what was read was lost; a write that libuv takes at once puts several messages into
  one read, which is how `test-child-process-ipc-next-tick` found it (it fails on the C++ build most of the time).
  The reading of those handles is Node's LibuvStreamWrap's and its three listeners'. `readStart()` and `readStop()`
  are libuv's, a second start `UV_EALREADY`, and `bytesRead` counts what libuv read. A read is given room as large
  as libuv suggests, and `onread` is called in the handle's async context with an `ArrayBuffer` of exactly the bytes
  read, the count in `streamBaseState` and an offset of 0; the end and an error come as the count alone, and a read
  of nothing is not told. After `useUserBuffer(view)` what is read goes into the view instead, `onread` is told the
  count, and a view it answers with takes the next read. Any view will do, as for Node. The view is kept on the
  handle's object, and its address and length are asked of V8 for each read, so a view that has been detached,
  resized or emptied since is read into as it is then, or not at all (`UV_ENOBUFS`, as libuv says where there is no
  room). `onread` is the object's own, under a private
  symbol, and what it answers that is no view is left aside. A handle that comes with a read on a pipe made for IPC
  is accepted into a new `TCP`, `Pipe` or `UDP` that the pipe's async resource triggers, and is the pipe's
  `pendingHandle` while `onread` runs, only for a read that has bytes, as Node's. A request that is over has its
  `oncomplete(status, handle, undefined)` called when that is a function, and nothing otherwise.
  The life of those handles is Node's HandleWrap's and AsyncWrap's. A handle is an async resource from before libuv
  makes it (`TCPWRAP`, `TCPSERVERWRAP`, `PIPEWRAP`, `PIPESERVERWRAP`, `TTYWRAP`), so one that libuv would not make
  still has an async id; its callbacks run in its context, triggered by what made it, an accepted connection by its
  server. While it is open it is among the active handles, which is what keeps its object: one that is dropped
  open stays open, and is found there. `close(callback)` stops the reading, keeps a function under
  `handle_onclose` (an object that takes no new property keeps none, and closes all the same) and closes; when
  libuv is done, what is under the symbol then is called in the handle's context, with the async id, the provider
  and `hasRef()` still answered, and only after it are they -1, 0 and `undefined`, and async_hooks' destroy told.
  `asyncReset(resource)` ends the resource and begins another, which is `resource` to the hooks and under
  `resource_symbol` on the handle. A handle has its id before the hooks are told of it, and a reset that a hook
  makes then is the one that stays, as Node's.
  The state is a box of the stream's own that libuv's handle points to: the object's collection and libuv's close
  callback come in either order, and the second of them frees it. When an env ends with handles open, a worker's
  or the process's, each is closed without JavaScript. What libuv's pool still has then, of a file, a watcher of stats
  or a lookup, can end after the env has: it lets go of all that is the env's at the teardown
  (`pool-end-misuse.js` ends workers so). A handle's callbacks are called through N-API's callback
  scope, where Edge.js leaves what `process.nextTick`'s queue threw as the scope closed pending, and the next
  handle's callback was lost to it; the N-API package gives it to `uncaughtException` there and runs what is left
  of the queue, as Node does, for every binding's callbacks. The
  list of a stream's listeners is Node's StreamResource's, in `stream_listener.cee`, for every stream of Edge.js's:
  TLS, HTTP/2, stream pipes and the HTTP parser's `consume()` put theirs before the stream's own, one that does not
  hear of something leaves it to the one before it, and all are told when the stream closes or its object goes, but
  not when the env ends, as some of them are gone by then. The stream
  notes which listener gave the room for a read, and when the read can be told to none of them (the env has stopped
  between libuv's two calls, as in a worker that is terminated) the room goes back to the one that gave it. Where
  Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws, and a read that
  arrives while there is no `onread` is counted and dropped. One more thing is mended in Edge.js, in the patch: an
  exception that a native callback threw and `uncaughtException` handled was still prepared for printing, which
  inspects the error and asks `process.stderr` for its colors, and so made that stream; Node prepares only an
  exception that ends the process, and so does this now.
- `js_stream` follows Node's js_stream.cc, on the same stream state as a handle's, with no handle: `JSStream.prototype`
  has `finishWrite`, `finishShutdown`, `readBuffer` and `emitEOF` before a stream's methods, and the reading, the
  writing and the shutting are the object's own functions (`onreadstart`, `onreadstop`, `onwrite`, `onshutdown`), called in the
  stream's context. What one answers is taken as an int32, and one that throws answers `UV_EPROTO`, its exception
  going to the process; what `onread` or an `oncomplete` throws goes to the JavaScript that called the stream, as
  Node's does. A request's end is told by the stream it was given to, whichever stream it is finished on.
  Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws.
- What native code reads or writes after the call that was given a buffer (a write that waits, what an HTTP/2 stream has
  still to send, a file's read into a buffer of the user's) has a share in the buffer's memory (`memory.cee`): the object
  does not keep it once JavaScript transfers it to another thread, and N-API can keep no more than the object. The share is
  a small extension of the N-API provider's for V8 (`ceesafe/napi_memory_v8.cc`, which the patch makes, beside `src/`, where
  Edge.js lets nothing know the engine). With another engine, and for a buffer that JavaScript can shrink, a write copies.
- What is over a stream (TLS, an HTTP/2 session, a pipe, the HTTP parser) asks the list whether the stream is there still:
  a stream that goes in a worker that is being terminated tells nobody.
- `FileHandle` follows Node's node_file.cc, on the same stream state too: `close()` gives one promise however often it is
  called, settled in an async resource of its own (`FILEHANDLECLOSEREQ`); a read is a request of at most 64 KiB, from
  the offset and to the length that the handle was made with, each with an async resource (`FSREQCALLBACK`) that the
  handle triggers, and the next follows until it is told to stop; a shutdown closes the file, and a write is refused.
  An env keeps up to 100 requests of reads for the next ones, which `process.getActiveResourcesInfo()` shows, as in
  Node. A handle that is collected while its file is open closes it, with Node's warning and its deprecation, or with
  an error for the process when it does not close. While libuv reads, the handle and the user's buffer are held.
  What `onread` throws goes to the process, or to the JavaScript whose call was answered at once.
  Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws.
- `fs` follows Node's node_file.cc and node_stat_watcher.cc. With a callback or a promise an operation runs in libuv's
  pool, with an async resource of its own (`FSREQCALLBACK`, `FSREQPROMISE`), where Edge.js's C++ did some at once. The
  memory of a read or a write is held until libuv is done, whatever JavaScript does with its ArrayBuffer meanwhile; what
  can shrink is read by way of a copy. A file that is opened for a worker that has ended is closed. `rmSync()` removes a
  tree through the descriptors of its directories, so a directory swapped for a link meanwhile does not lead out of it.
  `cpSync()` and `rmSync()` give the errors of Node's, which has them from C++'s `std::filesystem`; where one that Node
  does not expect stops the process there, it is thrown here. A StatWatcher is a handle and an async resource
  (`STATWATCHER`) from `new`. An `FSReqCallback` is in `process.getActiveResourcesInfo()` from when its operation begins,
  where Node lists it from `new`; lib/ does both at once.
  Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws. Not here:
  `--trace-sync-io`, which Edge.js does not have.
- `stream_pipe` follows Node's stream_pipe.cc: a pipe is an async resource (`STREAMPIPE`) and a listener of both its
  streams. It asks the sink how much it wants where the sink says so, as HTTP/2 does, reads that much, writes it, and
  goes on when that is written; at the source's end it shuts the sink, and `onunpipe` is called in the check phase.
  A stream that closes under a pipe ends the pipe, and `start()` on one that has ended throws.
- `tls_wrap` follows Node's crypto_tls.cc, over the OpenSSL that Edge.js builds: a `TLSWrap` is one more stream on the
  same state as a socket's, with no handle, and a listener of the stream under it, which is any of these: a socket, a
  pipe, a stream in JavaScript or another `TLSWrap`. The memory BIOs between OpenSSL and that stream, the parser of a
  ClientHello and the callbacks OpenSSL makes (sessions, certificates, SNI, ALPN, OCSP, pre-shared keys, key logs) are
  CeeSafe's, and so are the secure contexts and certificates, which are the crypto binding's. A callback may do
  anything to the connection, destroying it included: OpenSSL's part is freed only when no call to it is under way.
  What a callback throws goes to the JavaScript that called, once the work is done, or to the process when the event
  loop did. Where Node stops the process on misuse (arguments of the wrong kinds, counts or values, a connection that
  is destroyed) this throws.
- `http2` follows Node's node_http2.cc, over the nghttp2 that Edge.js builds: a session is a listener of the stream under
  it, which is any of these, and each of its streams is one more stream on the same state as a socket's. What the peer
  sends goes to nghttp2, whose callbacks become lib/'s; a stream's data are parts of the one ArrayBuffer that the
  socket's read filled, as in Node. What nghttp2 has to send, with the streams' data, goes in one write, and a stream's
  write is over when that is. nghttp2 is not given more within its own callbacks, nor made to send there what could
  close the stream it is at, which it goes on with after: a GOAWAY, or that stream's reset, goes once it has done with
  what was read, where Node's goes at once. A callback may destroy the session: nghttp2's part is
  freed only when no call to it is under way. A session's memory is counted by an allocator of its own, against
  `maxSessionMemory`. The constants (`http2_constants.cee`) are written by `gen-http2.py` from Node's own binding. Where
  Node stops the process on misuse (arguments of the wrong kinds, counts or values, a stream that is destroyed) this
  throws or does nothing.
- Edge.js ran `process.nextTick`'s queue and the microtasks after the callback scope that ends with them had closed, so
  a native callback made from within a tick was an outermost one, and ran the queue again in the middle of that tick.
  The patch keeps the scope open meanwhile, as Node does. TLS over a stream in JavaScript, made from within a tick, failed
  by it, on the C++ build too.
- `process_methods` follows Node's node_process_methods.cc, and node_dotenv.cc for `loadEnvFile`: Node's functions
  under Node's names in Node's order, each with a `length` of 0 and none a constructor. Seven are still Edge.js's C++,
  taken from the object it builds: `_getActiveRequests`, `_getActiveHandles` and `getActiveResourcesInfo` (its lists
  of handles and requests), `dlopen`, `reallyExit`, `patchProcessObject` and `setEmitWarningSync`. The errors are
  Node's: `chdir`'s names the directory it was in, quoted, and the one it was sent to; `_debugProcess`'s is
  `ESRCH, No such process` with errno 3; `loadEnvFile` reports a file it cannot open as `ENOENT` whatever the reason,
  and one it cannot read (a directory) as `ERR_INVALID_ARG_TYPE`. `_kill` reads its arguments as Node does (one not
  given is 0, one that cannot be a number throws) and gives libuv's result, and runs the exit hooks first when the
  signal is for this process and nothing listens for it, which `signal_wrap` counts. The usage functions fill a
  `Float64Array` of their own length from the start of its buffer, as Node's do, wherever in the buffer the array
  begins. `execve` turns each argument and variable into a string as Node does (one whose `toString` throws, or a
  symbol, is empty), and when the system refuses it prints Node's line and the stack and aborts. `loadEnvFile` is
  Node's parser, step for step, over the file's bytes: quotes of three kinds, `\n` in double quotes, comments,
  `export`, and keys in byte order; it takes a path as a string or as bytes, and `.env` for anything but one argument,
  and sets what the environment lacks, through Edge.js's store, so a worker with its own environment gets its own.
  `umask` is taken under a lock, as reading it sets it for a moment. `_debugEnd` does nothing, as Edge.js has no
  inspector. Where Node stops the process on misuse (arguments of the wrong kinds, counts or values) it throws. Edge.js's
  C++ had two more parsers of such files, for
  `--env-file` as the process starts and for `util.parseEnv()`; the patch gives both this one, by a C name, so
  `test-dotenv` passes, which the C++ build fails (its `--env-file` kept `a#b` whole, where Node cuts it at the `#`).
  What `--env-file` says of a file that is missing is still Edge.js's own.
- Edge.js's N-API ran a context's callbacks in the caller's async context frame. The patch runs them, as Node's
  `napi_make_callback` and async work do, in the frame of the time `napi_async_init` made the context, so
  `AsyncLocalStorage`'s store reaches a callback from the event loop (`async-hooks/test-async-local-storage-dgram`
  passes). `napi_open_callback_scope` does the same, as CeeSafe's bindings call back through it; Node's runs with no
  store.
- `messaging` follows Node's node_messaging.cc. V8's serializer writes a message and reads it, through an extension of
  the V8 provider's in C++ (`edge/napi_message_v8.cc`, which the patch adds), as N-API has none; what V8 does not
  know, it asks CeeSafe about: which objects can go, what a message has of each, and the errors. The rest is CeeSafe:
  the ports, their queues and groups, which any thread posts to, and the objects that a message makes again. A
  `BlockList`, a histogram and a blob are shared with the one that arrives, as Node's are; a `FileHandle` moves, and
  its descriptor is closed if its message is never received. Edge.js's C++ wrote each value over as a tree of marked
  objects first, and lost what it had no mark for. A port that is moved to a vm context has that context's own
  `MessagePort`, errors and events, from Node's per-context scripts, which the patch runs there. To tell the runtime's
  native objects, which cannot be cloned, from an addon's, which Node clones as plain ones, the patch has Edge.js's
  C++ mark those that it wraps. It makes `process.env` as Node does, too: an object with interceptors where Edge.js
  had a `Proxy`, which cannot be sent. A key and a certificate give a message their part in CeeSafe. The QuickJS
  provider has no serializer here, so nothing can be sent with it. Where Node stops the process on misuse (arguments
  of the wrong kinds, a port used at the wrong time) it throws or does nothing.
- `worker` follows Node's node_worker.cc. A worker's thread is CeeSafe's from its start to its end; making an env,
  running Node's bootstrap in it and taking it down are Edge.js's, behind a small C++ file (`edge/worker_env.cc`, which
  the patch adds). What two threads share is under one lock: the worker's env, only while others may stop it or
  interrupt it, how it ends, and what it is asked for. An answer comes to the parent's loop by one handle, which keeps
  the loop alive while a worker runs that is not unref'd. When the parent ends, its workers are stopped and waited for
  first. A worker's `execArgv` and `NODE_OPTIONS` are read as the process's own are (`options`, below). A worker's environment is a store of its own that its own workers can share,
  where the C++ gave these the process's. A heap snapshot is a stream like any other. Where Node stops the process on
  misuse (limits, flags or ids of the wrong kinds, a snapshot that is written to) it throws. The patch has a worker's
  `stackSizeMb` count, which it did not, and has the process's environment changed under a lock, as Node's is, and never
  freed while it may be read: threads that shared it could crash. The engine is another version of V8 than Node's, which
  gives a heap twice Node's room on a machine of 8 to 15 GB when nothing is said of it, half as much of it young, and
  has more in a snapshot. A worker whose heap is full ends with `ERR_WORKER_OUT_OF_MEMORY`, unless it is in a loop whose
  optimised code never looks whether it is to stop: 64 MB later the process ends with a fatal error.
- `options` follows Node's node_options.cc, node_options-inl.h, node_dotenv.cc, node_config_file.cc and the start in
  node.cc. One reader, over a table of Node's options that `gen-options.py` writes by asking Node, takes the command
  line, `NODE_OPTIONS`, the files of variables, the file of options and a worker's `execArgv`, so what Node refuses is
  refused with its words and its exit code; an option that Edge.js does not have is taken, and does nothing. Only
  `--strip-types` starts off, as in a Node built without what strips types. `--disable-proto`, which Edge.js ignored,
  works in every context. Before, some
  options were read by Edge.js's command line, some by its bindings, each by rules of its own, and lib/ was told what
  the arguments seemed to say. V8 is given what is V8's, and says itself what it does not know; as it is another version
  than Node's, a few of its flags and messages differ. Each env has a copy of the values, which nothing in JavaScript can
  change. `--trace-env` and its kin tell of every variable that is read, by JavaScript, CeeSafe or Edge.js's C++; the
  C++ tells of those that Node's would. The start raises the process's limit of open files to the most it may have, as
  Node's does and Edge.js's did not. An env's time starts with the env, where it started with the first who asked, whose
  0 lib/ took for no time at all.
- `permission` follows Node's src/permission. The allowed paths are a tree, and a path is allowed when one of them
  covers it, and not otherwise. Each binding asks before it acts, with the error that Node gives, thrown, called back or
  rejected as Node does it: `fs` and its kin, `process_wrap`, `spawn_sync`, `worker`, `process_methods`, `blob`
  and `heap_utils` in CeeSafe, and modules, the compile cache and addons in Edge.js's C++, by way of one function.
  A path is copied before it is checked, so that what is checked is what is opened.
- `report` follows Node's node_report.cc. One writer serves `process.report`, a signal, an uncaught error, and a fatal
  error or a full heap, when no JavaScript can run; it has a worker's part too, and its text is Node's to the space.
  What an env's reports need is kept where it can be read without the engine. The patch tells it of V8's fatal errors.
- `trace_events` follows Node's src/tracing. V8's tracing controller, on which `trace()` and V8's own events depend, puts
  each event in a store of two halves (`edge/napi_trace_v8.cc`, which the patch adds); a CeeSafe thread writes one half
  as the other fills, in V8's form and with Node's metadata after each. The events of `fs`, `fs_dir`, `net`, `dns`, the
  pool, the loop, `vm`, promises, async resources, environments and milestones have Node's names, phases and arguments.
  A file that cannot be opened or takes no more is said or left, and the process goes on; a name is escaped, unless lib/
  has done it, so that the file is always JSON. Each thread of V8's
  pool is named in the metadata, and Edge.js has another number of them.
- `v8`, `heap_utils`, `internal_only_v8` and `serdes` follow Node's node_v8.cc, heap_utils.cc, internal_only_v8.cc and
  node_serdes.cc. What N-API has no call for is one request of V8's each, in a small C++ file (`edge/napi_heap_v8.cc`,
  which the patch adds); what is made of the answers is CeeSafe's. A heap that is almost full writes its snapshot in the
  middle of V8's collection, and has its old limit again after. A serializer's memory goes in the collection that takes
  it, as Node's does, though N-API's finalizers wait for the loop; a deserializer reads the memory it was given, held,
  or a copy where JavaScript could shrink it. V8 is another version than Node's, so that the names of the heap's spaces,
  the version in a serialized value's first bytes and the parts of a snapshot differ. Not here: Node's graph of its own
  native objects, so that a snapshot has none of their names, and `buildEmbedderGraph()` gives an empty array. Where
  Node stops the process on misuse it throws.
- `async_wrap` and `async_context_frame` follow Node's async_wrap.cc, env.cc and async_context_frame.cc. The arrays that
  lib/ reads and writes, the stack of ids and the queue of those to be told of as destroyed are CeeSafe's, and N-API's
  async contexts, on which all these bindings' callbacks run, go through them. What N-API has no call for is in a small
  C++ file (`edge/napi_async_v8.cc`, which the patch adds): microtasks of the runtime's, word of an object from the very
  collection that takes it, so that `destroy` comes no later than in Node, and the errors that nobody catches in a
  microtask, a promise hook or a `FinalizationRegistry`'s callback, which now reach `'uncaughtException'`. A stack of ids
  that does not match ends the process with Node's words. Every object of these bindings that is an async resource
  (handles, requests, parsers, compressors, directories, DNS channels) has AsyncWrap's `getAsyncId()`, `asyncReset()` and
  `getProviderType()`, and has its new id before the `init` hook hears of it. V8's own promise hooks in JavaScript are
  not in Edge.js's V8, so that a hook costs a call through C++, and hooks nest less deep before the stack is full; the
  error for that is, as in Node, for the code that made the promise to catch when no room is left to tell of it. V8 15 no longer
  compiles asm.js, so that it has no warning of it to give.
- `timers` and `task_queue` follow Node's timers.cc, node_task_queue.cc and the event loop's part of its env.cc. An env
  has one timer, one check handle and one idle handle of libuv's, made before anything else is on its loop, and the
  three arrays that lib/ shares; the native immediates of these bindings run in the same check phase, before
  `setImmediate()`'s. A call from the loop is one callback, at whose end the queues run once, within it. An error goes to
  `'uncaughtException'` where it is thrown, and the timers and immediates after it run in the same turn; the ticks that it
  left wait for the next callback, and the microtasks for them. No tick runs after `process.exit()`, where Edge.js ran
  those that waited. A rejection is told of in the async context of its promise. An error of a callback, a microtask or a
  hook that ends the process is printed with its line of source, and so is one that an `'uncaughtException'` listener throws.
  Not here: `'multipleResolves'`, as Edge.js's V8 is newer than Node's and no longer tells of a promise settled twice.
  Where Node stops the process on misuse (an argument that is no function, a time that is no number) this throws.
- `errors` and `util` follow Node's node_errors.cc and node_util.cc, with a small C++ file for what N-API has no call for
  (`edge/napi_errors_v8.cc`, which the patch adds). Edge.js had three versions of what to do with an error that nobody
  caught, one for each way that it can come, with text of its own around them; this is Node's one. The line that threw
  is read as the error arrives, before anything reads its stack, so that a rejection's is its own and not one of
  `lib/`'s. What is thrown can be anything: a primitive, a frozen object, one whose `stack` throws, one from another
  context. `--trace-uncaught`, `--no-extra-info-on-fatal-exception`, source maps, reports, domains and
  workers have their say in Node's order, and so do a `process._fatalException` that a program has changed and an error
  thrown while another is told of. A module's syntax error has Node's stack, without the first line of the
  module above it. `util`'s functions have Node's names, none besides, and
  look at a proxy without a call of its traps. The global object no longer has `internalBinding()`, which was there for
  `-e`, stdin and workers, nor `getInternalBinding()` and `getLinkedBinding()`, which were always there; and the runtime's C++
  does not look there for them, where a program could put its own. Not here: the source maps of code made with `eval()`,
  of which the V8 provider does not tell. Where Node stops the process on misuse this throws.
- `contextify` follows Node's node_contextify.cc and node_watchdog.cc. The global object of a context looks everything up
  in its sandbox as it is asked, with V8's interceptors, where Edge.js's C++ copied the properties before a script and
  back after it: so accessors, symbols, indices, deletions, functions that outlive their script and what is changed
  meanwhile are as in Node, as are an exception's line, the errors of a script that is stopped, `createContext()` of an
  object without a prototype, and `DONT_CONTEXTIFY`. The V8 part is a shim, `napi_contextify_v8.cc`; the arguments, the
  watches of time and of SIGINT, the code caches and the telling of an ES module from its errors are CeeSafe's. A context
  and a script are held by the object that stands for them, in a way that V8's collector sees, so that a sandbox that
  has its own global object, or a script that has its own function, goes when nobody else has it. This V8 is newer than
  Node's and asks whether a name is there before a strict-mode `x = 5`, and that shows in two places: a sandbox that is
  a proxy says which names it has, where in Node `'x' in globalThis`, `Object.keys(globalThis)` and `delete x` miss them; and
  a strict `x = 5` for a name that the sandbox only inherits is a ReferenceError (`globalThis.x = 5` is not). A
  parameter's name that is none is a SyntaxError, where Node stops the process. A measurement of memory that is to be done
  at once is done before the process ends, as in Node. Not here: `breakOnFirstLine`, as there is no inspector.
- `module_wrap` follows Node's module_wrap.cc. The V8 part is a shim, `napi_module_v8.cc`; the arguments, the linking, the
  watches of time and of SIGINT, the errors and the code caches are CeeSafe's. An object that stands for a module holds
  it, and what it was linked with, in a way that V8's collector sees, so that modules that import one another go when
  nobody else has them, where Edge.js's C++ let none go. A module of a context with microtasks of its own has them run
  before its time is up; `getNamespace()`, `getError()`, a request that is linked to two modules, and one that is not
  linked, have Node's errors, with the line of the source that they are of; and `import()` and `import.meta` ask lib/
  directly, without a function on `process`. An `import()` that does not settle no longer keeps the process going: it ends
  with 13, as in Node. A program for `-e` that is an ES module no longer finds `require()`, `__filename` and `__dirname` on
  the global object, so that one that has both `require()` and a top-level `await` is told so. This V8 is newer than
  Node's, and ends the process when a module is instantiated or evaluated that imports one whose evaluation is
  under way (`import()` waits for that, and lib/ refuses such a `require()`); so `vm`'s classes throw
  `ERR_VM_MODULE_STATUS` for it, where Node lets a source text module do it. The promise of `evaluate()` in a context
  with microtasks of its own settles a microtask sooner. Where Node stops the process on misuse this throws.
- `wasm_web_api` follows Node's node_wasm_web_api.cc. The V8 part is a shim, `napi_wasm_v8.cc`. V8 gives a context the two
  functions as it is made, if its host has said by then that it reads sources; the provider makes the main context as soon
  as it has an isolate, so the linker leads its call of `v8::Isolate::Initialize()` through the shim. A stream that has
  ended takes no more: `ERR_INVALID_STATE`, where Node stops the process.
- A program ends when it has nothing left to do, but Edge.js did not count what V8's worker threads had yet to finish: one
  that only waited for `WebAssembly.compile()` or `instantiate()` ended before they did, with 0 and without a word. V8's
  platform is now one that counts, in `napi_platform_v8.cc`, what V8 marks as user-blocking, and the loop waits for that
  where it would end, as Node's does; each worker waits for its own.
- `types` asks V8 for the kind of a value, as Node's node_types.cc does, where the C++ called the prototypes' methods to
  see whether they threw: an async generator is an async function, a prototype that was changed changes nothing, and
  `isRegExp()` of an object takes 0.1 µs, not 10.
- `crypto` follows Node's crypto_hash.cc, crypto_hmac.cc, crypto_random.cc, crypto_timing.cc, crypto_util.cc,
  crypto_keys.cc, crypto_keygen.cc and those of each kind of key, crypto_cipher.cc, crypto_aes.cc,
  crypto_chacha20_poly1305.cc, crypto_sig.cc, crypto_dh.cc, crypto_ec.cc, crypto_hkdf.cc, crypto_pbkdf2.cc,
  crypto_scrypt.cc, crypto_argon2.cc, crypto_kem.cc, crypto_kmac.cc, crypto_x509.cc, crypto_spkac.cc and
  crypto_context.cc, over the OpenSSL that Edge.js builds, whose own C++ for it is no longer in the build. The binding
  has Node's names in Node's order, and none besides, where the C++ had some fifty of its own. A job (`HashJob`,
  `RandomPrimeJob`, `RsaKeyPairGenJob`, `AESCipherJob`, `SignJob` and the others) is one CeeSafe type with the work in
  it, which runs at once or in libuv's pool, and an async resource either way; Edge.js's C++ ran most of those that
  should be in the pool on JavaScript's own thread. What a job is given it copies, and wipes when it is done; random
  bytes go straight into the caller's memory, which is held, or by way of a copy where JavaScript could shrink it
  meanwhile. A prime, or a key that takes a search, is given up when its thread ends. An env keeps each digest that it
  has fetched from OpenSSL, under the numbers that lib/ asks for it by, as Node's does. A key is held once, by all its
  handles, jobs and messages, in any thread, and a secret one's bytes are wiped with the last of them. Node
  derives an Argon2 secret twice, first on JavaScript's thread, to see whether the numbers are right: this only checks
  the numbers there, so that `argon2()` does not hold the loop up. A passphrase that is not given
  is an error, never a question on the terminal. A cipher or a digest is its object's until `final()` or `sign()`, and
  gone from there on. OpenSSL's errors are cleared before each call, so that each tells its own. The root certificates
  are read once in a process, in a thread of their own that starts as TLS is loaded, and an env's contexts share one
  store of them until one adds to it. What a context's session tickets are sealed with lives as long as OpenSSL's part
  of it does, which its connections hold, though the object is closed or gone. Where Node stops the process on misuse
  (arguments of the wrong kinds, counts or values, a job run twice, a handle without a key, a context that is closed)
  it throws. Not here: V8's fast calls. The patch has `--enable-fips` and `--force-fips` turn FIPS on or keep the
  process from starting, where Edge.js only said that it was on, reads `--secure-heap` and `--secure-heap-min` by
  Node's rules, and has `NODE_USE_SYSTEM_CA` seen as the option it stands for.
- What the bindings use of the language itself (`Object.defineProperty()`, `Map` and others) they take as an env begins,
  before a program can put something else in its place, as Node's `lib/` does with its primordials.
- Beneath all bindings, the patch mends some things of Edge.js's runtime. `'exit'` was emitted twice after an uncaught
  exception, and what its listener threw was lost, with an exit code of 0; so the web-platform tests' runner and those
  of Node's tests that check at `'exit'`, which report by throwing there, could not fail. Seven of Node's tests that
  had seemed to pass showed so that they did not. Six pass now: the async hooks' `destroy` that still wait are called
  before `'beforeExit'`, as Node does, and none after `'exit'`; `--allow-natives-syntax` and
  `--expose-externalize-string` reach V8, for which a dozen tests more pass; and
  `v8.setFlagsFromString('--abort-on-uncaught-exception')` spares an exception that is handled. The seventh,
  `test-vm-cross-context`, passes with `contextify`. Taking back a cleanup hook went through all of the env's, one for each open handle and each request
  in the pool. The global object's lazy classes were getters where Node has plain values. And
  `v8.setFlagsFromString()` did nothing. A script ran in another folder than the one it was started in when
  `NODE_TEST_DIR` was set, or for some paths.
- `symbols` hands out the runtime's per-isolate symbols, which Edge.js's runtime makes as it starts (as Node's
  IsolateData does), under their descriptions in Node's order. Some of Edge.js's C++ (streams) reads them
  from this binding's object rather than from the runtime, so a program run with `--expose-internals` that replaces one
  there before that C++ first reads it can change what it uses, where Node's C++ keeps its own.
- `config` has Node's flags in Node's order, read-only, for Edge.js as it is built: a small ICU (so `hasSmallICU`, which
  Node's official build lacks) and no inspector (`hasInspector` false). `getDefaultLocale` gives V8's default locale, as
  Node's does, from Edge.js's own ICU as the process starts: `navigator.language` is `de-DE` for `LANG=de_DE.UTF-8` and
  `en-US` for the C locale, where Edge.js's C++ gave the variable as it was (`de_DE.UTF-8`, `C`), and read it again
  on each call, after a program had changed it.
- `constants` has Node's names, in Node's order, read-only as Node's are, on objects with no prototype.
  `gen-constants.py` writes it from Node's own binding, and the C compiler checks each value against the header that
  defines it (libc's, libuv's, zlib's, Brotli's, Zstandard's and OpenSSL's, as Edge.js builds them), so the table is
  Linux's: another system would need its own. Edge.js's C++ had other values in other places: no SSL_OP_, ENGINE_ or
  DH_ constants and 2 of the 26 trace phases, and in their place the crypto binding's own enums, with prototypes and
  writable values. Edge.js's Worker loads `crypto` before the program runs, on both builds, so in a Worker
  `crypto.constants` already has `defaultCipherList`.
- N-API's functions are plain functions, with a `prototype`, where Node's methods have none, and its classes lack
  `arguments` and `caller`.
- Node makes every binding's object from a V8 template, with an unnamed `constructor` on its prototype; these are plain
  objects. Only `internalBinding` shows it.
- `--abort-on-uncaught-exception` ends the process with an abort (134) and the runtime's own words, where Node's V8 traps
  (133) with its own.

To add a binding: write it in `packages/bindings/src` with an `@export`, take its C++ file out in `make-patch.py`,
regenerate the patch, and add its checks to `check.sh`.

    docker run --rm --init -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/edge/build.sh
    docker run --rm --init -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/edge/check.sh
    docker run --rm --init --memory=6g -e TEST_JOBS=4 --shm-size=1g -v ceenode-work:/work -v "$PWD:/ceenode:ro" -v "$PWD/baseline/results:/results" ceenode-tools bash /ceenode/edge/suite.sh

The cap and the four jobs keep the suite from running the machine out of memory: `report/test-report-fatalerror-oomerror-*`
run a fixture with `--max-heap-size=20`, which Node stops at 18 MB and Edge.js lets grow to gigabytes, on both builds.
Tests that differ from the C++ build are run again one at a time either way. These need the image, the sources and the C++ build, which are made as under "Running it again"; `suite.sh` compares with
the logs that `baseline.sh` leaves.

## Baseline (2026-12-24, Linux x64 in Docker)

Edge.js 0.2.5 at `5957e7b`, against Node 24.13.1's unmodified test suite, with no skip list. Edge.js reports itself as
24.13.2, which was never released; its `lib/` is 24.13.1 with three files changed, so 24.13.1 is the control.

| | tests | pass | fail | skip |
|---|---|---|---|---|
| Node 24.13.1 (control) | 4743 | 4669 | 1 | 73 |
| Edge.js | 4743 | 4090 | 332 | 321 |

Of the 4669 tests Node passes here, Edge.js passes 4087 (**87.5%**), fails 330 and skips 252. All 332 failures failed
again when rerun one at a time. Edge.js's own `make test-only` gives 1745 of 1749 (99.8%), but it covers 22 module
categories, leaves out `fs`, `net`, `module`, `vm`, `worker_threads` and others, and skips 30 or so known failures.

Not covered: compiled addons (`addons`, `node-api`, `js-native-api`), `wpt`, `wasi`, `internet`, `pummel`; speed;
Windows and macOS.

Full tables: `baseline/results/summary.txt`. Every gap by name: `baseline/results/edge-gaps.txt`.

## Running it again

    docker build -t ceenode-tools .
    docker volume create ceenode-work
    docker run --rm -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/baseline/fetch.sh
    docker run --rm -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/baseline/build.sh
    docker run --rm --init --shm-size=1g -v ceenode-work:/work -v "$PWD:/ceenode:ro" -v "$PWD/baseline/results:/results" ceenode-tools bash /ceenode/baseline/baseline.sh
    python baseline/summarize.py baseline/results baseline/module-categories
    python baseline/causes.py baseline/results/edge/results.tap

From Git Bash on Windows, set `MSYS_NO_PATHCONV=1` and give the folder as `D:/path/to/ceenode` in place of `$PWD`. Sources and the build live in the `ceenode-work` volume (4.7 GB).
`baseline/module-categories` is copied from the test suite Edge.js uses.

## License

MIT, in `LICENSE`.

## From others

The patch, the N-API and libuv declarations and the test lists come from Edge.js, Node.js and libuv, and the bindings follow
Edge.js's and Node's own: see `THIRD_PARTY_LICENSES.md`.
