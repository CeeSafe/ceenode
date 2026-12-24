#!/usr/bin/env bash
# What the napi package is meant to prevent must not compile, each for the reason expected.
set -uo pipefail
export NAPI_INCLUDE=/work/edgejs/napi/include NODE_API_INCLUDE=/work/edgejs/include
T=$(mktemp -d); cp -r /ceenode/packages "$T/"; cd "$T/packages/napi-test"; bad=0
try() { # name, the error's code (none when it must compile), code
  printf 'import napi;\n%s\n' "$3" > src/misuse.cee
  got=$(ceesafec check 2>&1); status=$?
  if [ "$2" = none ]; then [ $status = 0 ]; else [ $status != 0 ] && grep -q "misuse.cee.*error\[$2\]" <<< "$got"; fi \
    && echo "ok   $1" || { echo "FAIL $1"; head -5 <<< "$got"; bad=1; }
}
finish='fn finish<region s>(this, env: Env<s>) -> Result<Value<s>, Failure> => env.undefined();'
go='fn go(call: Call) -> Result<Value, Failure>'
try "correct use compiles" none "$go => Ok(call.argument(0));"
try "a value kept in a struct" N0270 'struct Keep { v: Value; }'
try "a value kept in a cell" N0351 'struct K { c: RefCell<Value?>; }'
try "work that holds a value" N0334 "struct W<region r> { v: Value<r>; } impl<region r> Work for W<r> { fn run(borrow mut this) {} $finish }
$go => start(call.env(), \"w\", W { v: call.argument(0) });"
try "work that holds a reference" N0334 "struct W { r: Reference; } impl Work for W { fn run(borrow mut this) {} $finish }
$go => start(call.env(), \"w\", W { r: Reference.of(call.argument(0))? });"
try "native state that holds a value" N0268 "struct S<region r> { v: Value<r>; }
$go { Native.attach(call.receiver(), S { v: call.argument(0) })?; return call.env().undefined(); }"
try "a forged value" N0312 "$go => Ok(Value { scope: call.scope, raw: 0 as *mut void });"
try "a buffer's own memory without unsafe" N0280 "$go { let m = call.argument(0).memory()?; return call.env().undefined(); }"
exit $bad
