/* ICU's headers as Edge.js builds its ICU: without the version suffix on every name (ucnv_open, not ucnv_open_78),
   and static. A V8 library may carry an ICU of its own with the suffixed names, which this keeps clear of. */
#ifndef CEENODE_ICU_UNRENAMED_H
#define CEENODE_ICU_UNRENAMED_H
#define U_DISABLE_RENAMING 1
#define U_STATIC_IMPLEMENTATION 1
#include <unicode/utypes.h>
#include <unicode/uchar.h>
#include <unicode/ucnv.h>
#include <unicode/ucnv_err.h>
#endif
