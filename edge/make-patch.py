#!/usr/bin/env python3
"""Edits an Edge.js checkout so that EDGE_CEESAFE_BINDINGS links CeeSafe's bindings. Run once to make the patch."""
import pathlib, sys
root = pathlib.Path(sys.argv[1])
def sub(name, old, new):
    p = root / name; s = p.read_text(encoding="utf8")
    assert s.count(old) == 1, (name, s.count(old))
    p.write_text(s.replace(old, new), encoding="utf8")
sub("src/edge_os.h", "napi_value EdgeInstallOsBinding(napi_env env);\nnapi_value EdgeGetOsConstants(napi_env env);\n",
    '// C names: edge_os.cc defines these, or CeeSafe does (EDGE_CEESAFE_BINDINGS).\nextern "C" {\n'
    "napi_value EdgeInstallOsBinding(napi_env env);\nnapi_value EdgeGetOsConstants(napi_env env);\n}\n")
sub("src/edge_string_decoder.h", "napi_value EdgeInstallStringDecoderBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallStringDecoderBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/edge_signal_wrap.h", "napi_value EdgeInstallSignalWrapBinding(napi_env env);\n",
    'extern "C" napi_value EdgeInstallSignalWrapBinding(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitBlockList(napi_env env);\n",
    'extern "C" napi_value InitBlockList(napi_env env);  // or CeeSafe\'s\n')
sub("src/internal_binding/binding_initializers.h", "napi_value InitCredentials(napi_env env);\n",
    'extern "C" napi_value InitCredentials(napi_env env);  // or CeeSafe\'s\n')
p = root / "src/bindings/CMakeLists.txt"
p.write_text(p.read_text(encoding="utf8").rstrip("\n") + '''

# The bindings that CeeSafe has: their C++ is left out of the build.
if(EDGE_CEESAFE_BINDINGS)
  list(REMOVE_ITEM EDGE_NATIVE_BINDING_SOURCES
    "${EDGE_ROOT}/src/edge_os.cc"
    "${EDGE_ROOT}/src/edge_string_decoder.cc"
    "${EDGE_ROOT}/src/edge_signal_wrap.cc"
  )
  list(REMOVE_ITEM EDGE_INTERNAL_BINDING_SOURCES
    "${EDGE_ROOT}/src/internal_binding/binding_block_list.cc"
    "${EDGE_ROOT}/src/internal_binding/binding_credentials.cc"
  )
endif()
''', encoding="utf8")
sub("CMakeLists.txt", '''  target_link_libraries(edge_runtime PUBLIC napi_quickjs)
endif()
''', '''  target_link_libraries(edge_runtime PUBLIC napi_quickjs)
endif()
if(EDGE_CEESAFE_BINDINGS)
  # A static library made by `ceesafec build --emit lib`, calling back into N-API and libuv.
  add_library(ceesafe_bindings STATIC IMPORTED GLOBAL)
  set_target_properties(ceesafe_bindings PROPERTIES IMPORTED_LOCATION "${EDGE_CEESAFE_BINDINGS}")
  if(EDGE_NAPI_PROVIDER STREQUAL "bundled-v8")
    target_link_libraries(ceesafe_bindings INTERFACE napi_v8 uv_a)
  else()
    target_link_libraries(ceesafe_bindings INTERFACE napi_quickjs uv_a)
  endif()
  target_link_libraries(edge_runtime PUBLIC ceesafe_bindings)
endif()
''')
