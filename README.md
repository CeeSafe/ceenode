# ceenode

A full Node.js replacement with its native layer in CeeSafe. Node's own JavaScript library and V8 stay as they are;
the C++ between them is replaced one binding at a time over N-API, starting from
[Edge.js](https://github.com/wasmerio/edgejs). Node's own tests decide whether a swap is correct.

## In CeeSafe so far

| Binding | Replaces | Judged against |
|---|---|---|
| `os`, and the `os` constants | `edge_os.cc` | the C++ build: the same output |
| `block_list` (`net.BlockList`, `net.SocketAddress`) | `binding_block_list.cc` | Node 24.13.1: the same output, where the C++ differs |
| `string_decoder` | `edge_string_decoder.cc` | Node 24.13.1: the same output |

- `packages/napi`: N-API made safe. A value cannot outlive its call, and native state is given back only as its own type.
- `packages/bindings`: the bindings, built as one static library that Edge.js links.
- `packages/napi-test`: an addon that tests the first (`run.sh`, `SAN=1` for sanitizers), and what must not compile (`misuse.sh`).
- `edge`: the patch to Edge.js (written by `make-patch.py`), `build.sh`, `check.sh` (minutes) and `suite.sh` (Node's whole suite).

With these bindings Node's suite gives the same totals as the C++ build: 332 fail, 321 skip. The tests that differ from
run to run are races that the C++ build has as well: `test-http2-pipe`, `test-worker-terminate-microtask-loop`,
`test-worker-fshandles-*`, `test-tls-connect-abort-controller`, `test-run-watch-run-duration` and
`test-eventtarget-memoryleakwarning`.

Known gap, in the C++ `messaging` binding: a `BlockList` or `SocketAddress` posted to a worker does not arrive.

To add a binding: write it in `packages/bindings/src` with an `@export`, take its C++ file out in `make-patch.py`,
regenerate the patch, and add its checks to `check.sh`.

    docker run --rm --init -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/edge/build.sh
    docker run --rm --init -v ceenode-work:/work -v "$PWD:/ceenode:ro" ceenode-tools bash /ceenode/edge/check.sh
    docker run --rm --init --shm-size=1g -v ceenode-work:/work -v "$PWD:/ceenode:ro" -v "$PWD/baseline/results:/results" ceenode-tools bash /ceenode/edge/suite.sh

These need the image, the sources and the C++ build, which are made as under "Running it again"; `suite.sh` compares with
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
