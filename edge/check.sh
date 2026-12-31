#!/usr/bin/env bash
# Check Edge.js built with CeeSafe's bindings: each binding's output, misuse and memory, then Node's tests of it.
# `os` is compared with the C++ build; the others with Node itself.
set -uo pipefail
C=/work/edgejs/build-edge/edge; S=/work/edgejs/build-cee/edge; N=/work/node-v24.13.1-linux-x64/bin/node
T=/ceenode/packages/bindings/test; bad=0
export EDGE_BYTECODE_CACHE=0
d=$(mktemp -d)
same() { # name, the binary that is right, script and its arguments
  "$2" --no-warnings --expose-internals "$T/$3" "${@:4}" > "$d/want" && "$S" --no-warnings --expose-internals "$T/$3" "${@:4}" > "$d/got" \
    && [ -s "$d/want" ] && diff "$d/want" "$d/got" && echo "same $1: $(wc -l < "$d/got") lines" || { echo "DIFFERS $1"; bad=1; }
}
same os "$C" os-dump.js
same block_list "$N" block-list-dump.js
same string_decoder "$N" string-decoder-dump.js
same signal_wrap "$N" signal-wrap-dump.js
same credentials "$N" credentials-dump.js
same performance "$N" performance-dump.js
same fs_event_wrap "$N" fs-event-wrap-dump.js
same encoding_binding "$N" encoding-dump.js
same url "$N" url-dump.js
same uv "$N" uv-dump.js
same spawn_sync "$N" spawn-sync-dump.js
same constants "$N" constants-dump.js
same config "$N" config-dump.js
same symbols "$N" symbols-dump.js
same fs_dir "$N" fs-dir-dump.js
same fs "$N" fs-dump.js
same process_wrap "$N" process-wrap-dump.js
same zlib "$N" zlib-dump.js
same icu "$N" icu-dump.js
same http_parser "$N" http-parser-dump.js
same url_pattern "$N" url-pattern-dump.js
same cares_wrap "$N" cares-dump.js
same udp_wrap "$N" udp-dump.js
same blob "$N" blob-dump.js
same buffer "$N" buffer-dump.js
same process_methods "$N" process-methods-dump.js
same tty_wrap "$N" tty-dump.js
same pipe_wrap "$N" pipe-dump.js
same tcp_wrap "$N" tcp-dump.js
same stream_wrap "$N" stream-dump.js
same "a stream's reading" "$N" stream-read-dump.js
same "a handle's life" "$N" handle-life-dump.js
same js_stream "$N" js-stream-dump.js
same stream_pipe "$N" stream-pipe-dump.js
same FileHandle "$N" file-handle-dump.js
same tls_wrap "$N" tls-dump.js
same http2 "$N" http2-dump.js
same messaging "$N" messaging-dump.js
same worker "$N" worker-dump.js
same "crypto's digests and random bytes" "$N" crypto-hash-dump.js fips
same "crypto's keys" "$N" crypto-keys-dump.js
same "crypto's ciphers" "$N" crypto-cipher-dump.js
same "crypto's signatures" "$N" crypto-sig-dump.js
same "crypto's certificates" "$N" crypto-x509-dump.js
same "crypto's secure contexts and root certificates" "$N" crypto-context-dump.js
same "crypto's names and key agreement" "$N" crypto-agree-dump.js
same "crypto's derivation" "$N" crypto-derive-dump.js
same options "$N" options-dump.js
same permission "$N" permission-dump.js
same "diagnostic reports" "$N" report-dump.js
same "trace events" "$N" trace-dump.js
same "V8 and its heap" "$N" v8-dump.js
same "serializers" "$N" serdes-dump.js
same "async_hooks and its stores" "$N" async-wrap-dump.js
same "the objects that are async resources" "$N" async-owners-dump.js
same types "$N" types-dump.js
same timers "$N" timers-dump.js
same task_queue "$N" task-queue-dump.js
same util "$N" util-dump.js
same errors "$N" errors-dump.js
same "vm and its contexts" "$N" contextify-dump.js
same "ES modules and vm's" "$N" module-wrap-dump.js
same "WebAssembly from a stream" "$N" wasm-web-api-dump.js
# Secure mode needs root, to make set-user-id copies: `docker run --user root ...`.
if [ "$(id -u)" = 0 ]; then
  bash $T/credentials-secure.sh "$N" > "$d/want" && bash $T/credentials-secure.sh "$S" > "$d/got" && diff "$d/want" "$d/got" \
    && echo "same credentials in secure mode: $(wc -l < "$d/got") lines" || { echo "DIFFERS credentials in secure mode"; bad=1; }
else echo "credentials in secure mode: not checked, as it needs root"; fi
# A misuse test passes when it ends with 0 and has said so: one whose loop ran out of work before its end says nothing.
misuse() {
  "$S" --no-warnings --expose-internals --expose-gc "$T/$1" > "$d/misuse" 2>&1; r=$?
  cat "$d/misuse"
  [ $r = 0 ] && grep -q ': ok' "$d/misuse" || { echo "FAILED $1 ($r)"; bad=1; }
}
misuse block-list-misuse.js
misuse string-decoder-misuse.js
"$S" --no-warnings --expose-internals --expose-gc $T/os-leak.js || bad=1
misuse signal-wrap-misuse.js
misuse credentials-misuse.js
misuse performance-misuse.js
misuse fs-event-wrap-misuse.js
misuse encoding-misuse.js
misuse url-misuse.js
misuse uv-misuse.js
misuse spawn-sync-misuse.js
misuse constants-misuse.js
misuse config-misuse.js
misuse symbols-misuse.js
misuse fs-dir-misuse.js
misuse fs-misuse.js
misuse pool-end-misuse.js
misuse process-wrap-misuse.js
misuse zlib-misuse.js
misuse icu-misuse.js
misuse http-parser-misuse.js
misuse url-pattern-misuse.js
misuse cares-misuse.js
misuse udp-misuse.js
misuse blob-misuse.js
misuse buffer-misuse.js
misuse process-methods-misuse.js
misuse tty-misuse.js
misuse pipe-misuse.js
misuse tcp-misuse.js
misuse stream-misuse.js
misuse stream-read-misuse.js
misuse handle-life-misuse.js
misuse stream-pipe-misuse.js
misuse file-handle-misuse.js
misuse tls-misuse.js
misuse http2-misuse.js
misuse messaging-misuse.js
misuse worker-misuse.js
misuse crypto-hash-misuse.js
misuse crypto-keys-misuse.js
misuse crypto-cipher-misuse.js
misuse crypto-sig-misuse.js
misuse crypto-x509-misuse.js
misuse crypto-context-misuse.js
misuse crypto-derive-misuse.js
misuse options-misuse.js
misuse builtins-misuse.js
misuse permission-misuse.js
misuse report-misuse.js
misuse trace-misuse.js
misuse v8-misuse.js
misuse async-wrap-misuse.js
misuse task-queue-misuse.js
misuse util-misuse.js
misuse contextify-misuse.js
misuse module-wrap-misuse.js
misuse wasm-web-api-misuse.js
misuse stream-under-misuse.js
# Tests that start with V8's --allow-natives-syntax or --expose-externalize-string (test-os-fast, test-fs-write and others)
# fail on the C++ build, where Edge.js ignores both; the patch passes them on.
# async-hooks/test-signalwrap fails on the C++ build, which makes no async resource of a Signal.
# Of the credentials tests, test-trace-env fails on the C++ build, and
# test-module-loading-globalpaths fails on Node too, in this container.
# Of perf_hooks' tests, test-performance-gc fails on both builds: it needs GC callbacks (N-API has none). The sequential ones time the loop, so they run one at a time.
# fs.watch's sequential and pummel tests run one at a time too, as they share the system's inotify limits.
# The constants binding's are those that read it and those of fs, zlib,
# crypto and tls that use its values; test-trace-events-api fails on the C++ build, which has no trace events, and test-zlib-unused-weak (whose
# V8 flag --no-concurrent-array-buffer-sweeping Edge.js refuses; it passes on both builds without it) on both. The config binding's are those that
# read its flags or the default locale; five of those fail on both builds, for what is not in it: Edge.js's own --help
# text, its want of --icu-data-dir, process.versions' and time zone names from its small ICU.
# The symbols binding's are those that name its symbols and those of MessagePort, structured clone, sockets and async
# ids that use them.
# The fs_dir binding's are those of fs.opendir() and fs.Dir and of what reads directories through them
# or beside them (fs.cp(), readdir, rm, glob). The
# process_wrap binding's are child_process's (above), cluster's, which forks its workers, and those of kill() and of
# the handles a child holds. The zlib binding's are zlib's (with the constants binding's, above), those of the web
# streams that compress and of its async resource, and its web-platform test (below); on both builds
# pummel/test-heapdump-zlib needs a heap snapshot.
# The icu binding's are the encoding tests (above, with the web-platform test, below), those of buffer.transcode and
# Intl (with the config binding's, above), and those of what measures text in columns: console.table, readline, the
# REPL, util.format and util.inspect's; test-repl-underscore fails on both builds, for an error thrown in setImmediate that
# the REPL does not print, and test-util-inspect on the C++ build, for a type check of its types binding.
# The http_parser binding's are http's and https's (not http2's, which has a parser of its own), with the async hooks
# of the parser; three fail on both builds, waiting to see an object collected:
# the two test-http(s)-server-connections-checking-leak see it only on a later turn of the loop than Node's, after
# they end, and test-http-client-leaky-with-double-response never does.
# The cares_wrap binding's are dns's, c-ares's and those of what looks names up through it (net, dgram, http, tls,
# workers), with the async hooks of its requests; the four test-snapshot-dns ones, which fail on both builds and on Node
# too in this container, are not among them.
# The udp_wrap binding's are dgram's, cluster's over dgram, those that pass a UDP socket to a child, the async hooks
# of its handles and requests, and AsyncLocalStorage's store in its callbacks.
# The blob binding's are Blob's, File's, fs.openAsBlob()'s, blob URLs' and the others that make or read blobs (of URL,
# zlib, streams, workers, QUIC and the permission model), with the large slice of pummel and the web-platform tests
# (below).
# The messaging binding's are those of MessagePort and structured clone (above), workers', BroadcastChannel's, those of the
# web streams that are transferred and of process.env, which a message can carry.
# The worker binding's are workers' again, with those of reports. Of them test-worker-error-stack-getter-throws fails on both
# builds, for how Edge.js's C++ calls Error.prepareStackTrace; and test-worker-stack-overflow-stack-size
# compares how deep two workers get, which V8's compilers change as they go when the machine is busy (worker-dump.js has
# stack sizes too).
# The buffer binding's are Buffer's, atob()'s and btoa()'s, and the string encodings', with the large buffers of pummel
# and test-crypto-cipheriv-decipheriv, whose update() of 2 GiB is refused.
# test-buffer-constructor-node-modules-paths
# fails on the C++ build, whose child dies as a vm context is torn down (see the web-platform tests below).
# The process_methods binding's are process's, with the usage of memory and of the processor, the files of variables
# and the tests that abort. Of them, test-process-finalization fails when V8 collects its worker's object before the
# worker ends, which hangs on how much has been allocated by then, on any build;
# and test-process-versions lists what Node is built of, and fails on both builds.
# The tty_wrap binding's are tty's, those of test/pseudo-tty, which the runner gives a pseudo-terminal each, the
# process's own streams', the console's and readline's, those of writes and ends over Edge.js's stream base, which a
# TTY shares with pipes and sockets, and the async hooks of handles and their requests. Of them three of pseudo-tty
# fail on both builds (test-fatal-error by a line of the stack, test-start-trace-sigint and test-trace-sigint for want
# of Node's --trace-sigint), and test-stdin-pause-resume and test-stdio-pipe-redirect die in Edge.js's C++ on both,
# where the input is no terminal.
# The pipe_wrap binding's are net's, the pipes' and child processes', with the handles sent to a child and the
# process's streams on pipes and files, and the async hooks of pipes, their connections and their requests. Of them
# test-child-process-ipc-next-tick fails on the C++ build most of the time and passes here: what a message's listener
# threw was left pending over a step of Edge.js's loop, and the next read ended with it, which the patch mends.
# test-http2-pipe-named-pipe is HTTP/2 over a pipe.
# The tcp_wrap binding's are net's again, and what runs over its sockets: http and https, which are above, tls and
# http2, with the async hooks of the handles, their connections and their requests. Of them one fails on both builds at
# times, test-tls-connect-abort-controller; test-tls-cnnic-whitelist fails on the C++ build.
# Those of tls_wrap are tls's, https's and http2's again. The http2 binding's are http2's, in both folders, with a
# file's as a response and its entries in perf_hooks; four of them fail on the C++ build at times or always, and pass here:
# test-http2-client-destroy, test-http2-createwritereq, test-http2-perf_hooks and test-http2-pipe.
# The stream_wrap binding's, with the writing of the handles, are those of writes, ends and shutdowns over net, tls,
# http and http2, which are above, of streams wrapped in JavaScript, and the async hooks of the two requests. Those
# of the handles' reading are the same tests: every one that reads a socket, a pipe or a terminal, net's and tls's
# onread option with a buffer of the caller's among them, and the child processes that are sent handles. Those of a
# handle's life (its closing, its async resource, its place among the active handles) are the same again, with the
# async hooks' tests of handles, which are in the lists above, and AsyncWrap's own.
# The fs binding's are all of test-fs-* in the three folders, those of require() and of ES modules that find files, and
# the async hooks of its requests and of StatWatcher;
# test-module-version fails on both builds, and test-module-print-timing on the C++ build, which has no trace events.
# The report and trace_events bindings' are test/report, but for those that fill the heap, and test-trace-events-*, most of
# which fail on the C++ build.
# The crypto binding's are all of crypto's and Web Crypto's, with the async hooks of its jobs and the web-platform tests
# (below), and test-util-types, which has a secure context's _external. async-hooks/test-crypto-pbkdf2, test-crypto-x509
# and test-util-types fail on the C++ build.
# The async_wrap and types bindings' are all of test/async-hooks, those of async_hooks, AsyncLocalStorage, promises'
# hooks, domains and microtasks in the two folders, and test-util-*. Some twenty fail on the C++ build. One fails on both:
# test-promise-swallowed-event, as Edge.js's V8 is newer than Node's and no longer tells of a promise that is settled twice.
# The timers and task_queue bindings' are those of timers, immediates, ticks, microtasks, rejections, uncaught errors and
# the process's exit, with the sequential ones.
# The util and errors bindings' are those of errors, assert, the call sites and source maps, and the fixtures whose output is compared.
# Two fail on both builds: test-node-output-sourcemaps, for code made with eval(), and test-node-output-v8-warning, which wants
# asm.js. test-node-output-vm and test-throw-*-traced fail on the C++ build, whose vm throws anew what its code threw.
# The contextify binding's are vm's (test-vm-*, in four folders), and those of the REPL's contexts, compiling and import() in scripts;
# some thirty fail on the C++ build. The module_wrap binding's are all of test/es-module and test/module-hooks; some twenty fail on the
# C++ build, and so does the wasm_web_api binding's own, test-wasm-web-api.
# The options and permission bindings' are those of the command line, NODE_OPTIONS, files of variables and of options, the
# compile cache and --permission, which the C++ build ignores. Of them test-process-env-allowed-flags-are-documented and
# test-cli-node-print-help want a build without an inspector to refuse --cpu-prof, --inspect and their kin, which are
# taken here, and do nothing; two of WASI need its binding; test-force-repl wants Node's greeting, and Edge.js has its
# own; and test-max-old-space-size-percentage fails on a machine of more than 4 GB, the most that Edge.js's V8 takes.
cd /work/node-src-24.13.1 && { ls test/parallel | sed -nE 's/^(test-(os|.*blocklist|socketaddress|string-decoder|stringbytes|buffer-tostring|signal|process-remove-all-signal-listeners|process-(uid-gid|euid-egid|getgroups|setgroups|initgroups|env)|safe-get-env|module-globalpaths-nodepath|child-process-uid-gid|worker-process-env).*)\.js$/parallel\/\1/p'
  echo async-hooks/test-signalwrap; echo async-hooks/test-graph.signal; echo async-hooks/test-fseventwrap
  ls test/parallel | sed -nE 's/^(test-fs-(promises-)?watch.*)\.js$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(whatwg-encoding|global-encoder|url-domain-ascii-unicode|whatwg-webstreams-encoding|webstream-encoding-inspect|punycode).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(url|whatwg-url|fs-whatwg-url|module-.*url|file-url|esm-.*url|node-url|inspector-url|fileurltopath|pathtofileurl).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/es-module | sed -nE 's/^(test-esm-(import-meta|loader-resolve|resolve|symlink|main|cjs-main|url).*)\.(js|mjs)$/es-module\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(perf|performance|histogram|eventloop|.*perf_hooks|.*timerify).*)\.js$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(uv-|err-name-deprecation|errors-systemerror|util-getsystemerror|process-binding-util).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(child-process|.*spawnsync|.*execsync|.*execfilesync|.*spawn-sync).*)\.(js|mjs)$/parallel\/\1/Ip'
  ls test/parallel | sed -nE 's/^(test-(binding-constants|constants|fs-utils-get-dirents|process-binding-internalbinding-allowlist|trace-events|zlib|fs-(copyfile|access|open|readdir-types)|crypto-(constants|rsa|ecdh|padding|dh|publicDecrypt|secure)|tls-(secure-context|options|min-max|set-ciphers|cipher|securepair|getprotocol|ecdh|honorcipherorder|cli-min|cli-max|client-getephemeral)|https-agent-secure|dlopen|process-dlopen).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(navigator|process-features|inspector-has-inspector-false|intl|icu-|process-config|bootstrap-modules|repl-preview-without-inspector|coverage-with-inspector-disabled|tz-version).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(http-client-immediate-error|async-hooks-http-agent|worker-message-port|worker-message-channel|messagechannel|messageport|message-channel|worker-messaging|structuredClone|worker-onmessage|net-socket-destroy|net-server-close|net-connect-handle|stream-wrap|handle-wrap).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(worker|broadcastchannel|whatwg-webstreams-transfer|process-env|messaging)[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(http-agent-handle-reuse|graph|messageport|enable-disable|nexttick|net-get-connections|pipewrap|tcpwrap|timers).*)\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(cluster-|process-kill|process-getactiveresources).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(compression-decompression-stream|global-webstreams|whatwg-webstreams-compression|repl-tab).*)\.(js|mjs)$/parallel\/\1/p'
  echo async-hooks/test-zlib.zlib-binding.deflate
  ls test/parallel | sed -nE 's/^(test-(icu-|buffer-transcode|console-table|readline|repl-|util-format|util-inspect).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-https?-.*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(httpparser|graph\.http|http-).*)\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(c-ares|dns|destroy-socket-in-lookup|dgram-bind-socket-close-before-lookup|dgram-custom-lookup|http-dns-error|net-.*lookup|net-dns|net-server-close-before-calling-lookup-callback|tls-0-dns-altname|worker-dns).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(getaddrinforeqwrap|getnameinforeqwrap|querywrap))\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(dgram|cluster-dgram|cluster-.*udp|child-process-.*dgram|socket-address|net-.*udp).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(udpwrap|udpsendwrap|async-local-storage-dgram))\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(blob|file|url-revokeobjecturl|url-createobjecturl|buffer-resolveobjecturl).*)\.(js|mjs)$/parallel\/\1/p'
  grep -rlE "new (Blob|File)\(|\.blob\(\)|openAsBlob|resolveObjectURL|createObjectURL" test/parallel test/es-module test/async-hooks \
    | sed -nE 's#^test/([a-z-]+)/(test-[^/]*)\.(js|mjs)$#\1/\2#p'
  ls test/parallel | sed -nE 's/^(test-(buffer|btoa-atob|stringbytes|crypto-cipheriv-decipheriv).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(process-|memory-usage|resource-usage|worker-cpu-usage|worker-process|dotenv|util-parse-env|next-tick|exit|uncaught|unhandled).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/abort | sed -nE 's/^(test-.*)\.js$/abort\/\1/p'
  ls test/pseudo-tty | sed -nE 's/^(.*)\.(js|mjs)$/pseudo-tty\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(tty|ttywrap|stdout-|stdin-|stderr-|stdio-|readline|console-(log|methods|sync|tty|clear|group|table|stdio)|process-(stdin|stdout|stderr|raw)|stream-base|net-(write|end|socket-write|socket-end|pipe|persistent|after-close|bytes|connect-buffer|buffersize|zero-write|sync-cork)|pipe-(writev|unref|ref|stream|head|file)|http-(write-empty|zero-length|chunked|flush|pipeline)|child-process-(stdio|stdin|stdout|pipe)|worker-(stdio|stdin|stdout|stderr)).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(tty|pipe|tcp|shutdown|write|stream).*)\.(js|mjs)$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(pipe|net|child-process|listen-fd|socket|stdio|stdin|stdout|stderr|process-send|http-unix-socket|https-unix-socket|http-client-pipe|http-pipe|tls-connect-pipe|tls-net|worker-stdio|stream-pipe|fs-readfile-pipe|fs-read-stream-fd|process-getactive|http2-pipe-named)[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/sequential | sed -nE 's/^(test-(net|pipe).*)\.js$/sequential\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-net.*)\.(js|mjs)$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(tls|http2|tcp-wrap|handle-wrap)[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(tls|graph\.tls).*)\.(js|mjs)$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(stream-wrap|stream-base|stream-pipe|js-stream|wrap-js-stream|net-(write|end|socket-write|bytes|buffersize|connect-buffer)|http-(write|outgoing-(end|write|finish))).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(writewrap|shutdownwrap|graph\.shutdown|graph\.tls-write).*)\.(js|mjs)$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-async-wrap[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(filehandle|fs-filehandle|fs-promises-file-handle|fs-read-stream-file-handle|http2-respond-file|worker-message-port-transfer-filehandle|fs-promises)[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-fs-(opendir|cp|promises-cp|readdir|internal-assertencoding|promises-file-handle-dispose|read|dir|rm|promises-readdir|promises-rm|glob|promises-glob|mkdtemp|symlink-dir).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(fs|require|module|find-package|tmpdir|stream-(readable|writable)-.*fs|file-read|file-write|file-validate).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-(fsreqcallback|statwatcher|graph\.fsreq|graph\.statwatcher).*)\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(crypto|webcrypto|openssl-ca-options|util-types)[-.].*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-crypto.*)\.js$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(permission|cli-|options-binding|disable-proto|compile-cache|trace-env|preload|v8-flag|no-addons|repl-cli|force-repl|eval-disallow|node-run|max-old-space|pending-deprecation|set-http-max|tls-cli).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/async-hooks | sed -nE 's/^(test-.*)\.(js|mjs)$/async-hooks\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(async-|asynclocal|domain|.*microtask|promise|util-|v8-promise|.*async-(local|context|hooks|wrap)).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(timers?|set(immediate|interval|timeout)|immediate|clear|next-?tick|process-(next-tick|beforeexit|exit|emitwarning|exception|uncaught)|.*unhandled|.*uncaught|.*rejection|exception-handler|event-loop|beforeexit|unref|ref-|stream-.*tick).*)\.(js|mjs)$/parallel\/\1/Ip'
  ls test/parallel | sed -nE 's/^(test-(errors?|assert|callsite|source-map|node-output|throw|fatal|global|console|stack|internal-errors|internal-util).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/parallel | sed -nE 's/^(test-(vm-|repl-(context|require-context)|domain-vm|async-hooks-vm|worker-vm|trace-events-vm|event-emitter-emit-context|compile-|intl).*)\.(js|mjs)$/parallel\/\1/p'
  ls test/es-module | sed -nE 's/^(test-.*)\.(js|mjs)$/es-module\/\1/p'
  ls test/module-hooks | sed -nE 's/^(test-.*)\.(js|mjs)$/module-hooks\/\1/p'
  echo parallel/test-internal-module-wrap
  ls test/sequential | sed -nE 's/^(test-vm-.*)\.js$/sequential\/\1/p'
  ls test/known_issues | sed -nE 's/^(test-(vm-|repl-require).*)\.js$/known_issues\/\1/p'
  echo es-module/test-cjs-legacyMainResolve-permission
  ls test/report | grep -v oomerror | sed -nE 's/^(test-.*)\.js$/report\/\1/p'
  ls test/module-hooks | sed -nE 's/^(test-.*permission.*)\.mjs$/module-hooks\/\1/p'
  } | grep -vE 'test-performance-gc$|test-process-env-allowed-flags-are-documented$|test-cli-node-print-help$' \
  | grep -vE 'test-permission-(allow-wasi-cli|wasi)$|test-force-repl$|test-max-old-space-size-percentage$' \
  | grep -vE 'test-repl-underscore$' \
  | grep -vE 'test-zlib-unused-weak$' \
  | grep -vE 'es-module/test-wasm-memory-out-of-bound$' \
  | grep -vE 'test-promise-swallowed-event$' \
  | grep -vE 'test-node-output-(sourcemaps|v8-warning)$' \
  | grep -vE 'test-icu-data-dir$' \
  | grep -vE 'test-worker-stack-overflow-stack-size$' \
  | grep -vE 'test-module-(version|print-timing)$' \
  | grep -vE 'test-process-(finalization|versions)$' \
  | grep -vE 'pseudo-tty/test-(fatal-error|start-trace-sigint|trace-sigint)$|test-stdin-pause-resume$|test-stdio-pipe-redirect$' \
  | grep -vE 'test-tls-connect-abort-controller$' \
  | grep -vE 'test-https?-server-connections-checking-leak$|test-http-client-leaky-with-double-response$' \
  | sort -u \
  | xargs python3 tools/test.py --shell "$S" -p dots -j 4 || bad=1
{ ls test/sequential | sed -nE 's/^(test-(perf|performance|fs-|child-process|zlib|https?-|dgram|buffer|tls|http2|crypto|async-|without-async|timers|set-|next-tick).*)\.m?js$/sequential\/\1/p'
  ls test/pummel | sed -nE 's/^(test-(fs-|blob|buffer|string-decoder).*)\.js$/pummel\/\1/p'
} | xargs python3 tools/test.py --shell "$S" -p dots -j 1 || bad=1
# The encoding, URL, compression, URLPattern, Blob, File and Web Crypto web-platform tests run each file in a vm context in a
# Worker. They run on their own: a failure counts, and only a death by a signal is tried again, up to six times in
# all. On the C++ build test-url died so in about half its runs, as a Worker's contexts were torn down; none has here.
for t in wpt/test-encoding wpt/test-url wpt/test-compression wpt/test-urlpattern wpt/test-blob wpt/test-file wpt/test-webcrypto; do
  for try in 1 2 3 4 5 6; do
    "$S" "test/$t.js" > /tmp/wpt.txt 2>&1; r=$?
    [ $r -lt 128 ] && break
    echo "$t: killed by signal $((r - 128)) in try $try"
  done
  [ $r = 0 ] && echo "$t: ok" || { tail -20 /tmp/wpt.txt; echo "$t: failed ($r)"; bad=1; }
done
[ $bad = 0 ] && echo "ALL OK" || echo "FAILED"
exit $bad
