# Third-party licenses

ceenode builds on these projects, all under the MIT license that follows.

- **Edge.js** (https://github.com/wasmerio/edgejs): the patch in `edge/`, the test lists in `baseline/module-categories/`, and
  the behaviour that `packages/bindings` keeps. Copyright (c) 2026-present Wasmer, Inc. and its affiliates.
- **Node.js** (https://github.com/nodejs/node): the declarations generated from its N-API headers in `packages/napi/src/`, and
  `node_sockaddr.cc` and `string_decoder.cc`, which `block_list.cee` and `string_decoder.cee` follow. Copyright Node.js contributors. Copyright Joyent, Inc. and other
  Node contributors.
- **libuv** (https://github.com/libuv/libuv): the declarations generated from its headers in `packages/bindings/src/uv.cee`.
  Copyright (c) 2015-present libuv project contributors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
