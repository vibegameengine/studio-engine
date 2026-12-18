#!/usr/bin/env bash
set -euo pipefail

UPSTREAM_ROOT="${1:?usage: link_headless_release.sh <heyputer-blender-wasm-dir> <out-dir>}"
OUT="${2:?usage: link_headless_release.sh <heyputer-blender-wasm-dir> <out-dir>}"
BUILD="$UPSTREAM_ROOT/build-studio-bpy"
SYSROOT="$UPSTREAM_ROOT/wasm-sysroot"
STAGE="$UPSTREAM_ROOT/.stage-studio-bpy"
WASMFS_INC="$UPSTREAM_ROOT/emsdk/upstream/emscripten/system/lib/wasmfs"
export PATH="$UPSTREAM_ROOT/emsdk/upstream/emscripten:$PATH"

mkdir -p "$OUT"
rm -rf "$STAGE"
mkdir -p "$STAGE/5.3/datafiles" "$STAGE/lib"

cp -r "$UPSTREAM_ROOT/blender/scripts" "$STAGE/5.3/scripts"
find "$STAGE/5.3/scripts" -name '__pycache__' -type d -prune -exec rm -rf {} +

cp -r "$SYSROOT/lib/python3.13" "$STAGE/lib/python3.13"
(
  cd "$STAGE/lib/python3.13"
  rm -rf test tests idlelib lib2to3 turtledemo tkinter \
    config-3.13-wasm32-emscripten ensurepip
  find . -name '__pycache__' -type d -prune -exec rm -rf {} +
)

( cd "$STAGE" && tar -cf "$OUT/assets.tar" 5.3 lib )
zstd -f --ultra -21 -T0 "$OUT/assets.tar" -o "$OUT/assets.tar.zst"
rm -f "$OUT/assets.tar"

raw=$(ninja -C "$BUILD" -t commands blender | grep -- "-o bin/blender.js" | tail -1)
cmd=${raw#*&& }
cmd=${cmd%% && cd *}
cmd=${cmd/-o bin\/blender.js/-o $OUT/studio-bpy.js}
cmd=${cmd//-sNODERAWFS=1/}

if [ ! -f "$UPSTREAM_ROOT/cmake/stubs/extra_stubs.o" ]; then
  em++ -O2 -pthread -msimd128 -fexceptions -c "$UPSTREAM_ROOT/cmake/stubs/extra_stubs.cc" -o "$UPSTREAM_ROOT/cmake/stubs/extra_stubs.o"
fi

WEB_FLAGS="-pthread \
  -sEXIT_RUNTIME=0 \
  -O2 -Wl,--gc-sections \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=268435456 -sMAXIMUM_MEMORY=4294967296 \
  -sSTACK_SIZE=16777216 -sDEFAULT_PTHREAD_STACK_SIZE=4194304 \
  -sPTHREAD_POOL_SIZE=8 -sPTHREAD_POOL_SIZE_STRICT=0 \
  -sPROXY_TO_PTHREAD=1 \
  -sWASM_BIGINT=1 \
  -sWASMFS -sFORCE_FILESYSTEM=1 \
  -sMODULARIZE=1 -sEXPORT_NAME=createStudioBpyModule \
  -std=c++17 -I$WASMFS_INC $UPSTREAM_ROOT/demo/localdir_backend.cpp $UPSTREAM_ROOT/demo/provider_backend.cpp \
  --js-library $UPSTREAM_ROOT/demo/localdir_lib.js \
  --js-library $UPSTREAM_ROOT/demo/provider-fs.js \
  -sEXPORTED_FUNCTIONS=_main,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain,ccall,cwrap,ENV,HEAPU8,HEAPU16,HEAPU32,HEAPF32 \
  -sENVIRONMENT=web,worker,node -sERROR_ON_UNDEFINED_SYMBOLS=0 \
  --use-port=sqlite3 --use-port=bzip2 -Wl,--allow-multiple-definition \
  $SYSROOT/lib/libbrotlidec.a $SYSROOT/lib/libbrotlicommon.a \
  $UPSTREAM_ROOT/cmake/stubs/extra_stubs.o"

if [ -f "$SYSROOT/lib/numpy_inittab.o" ]; then
  WEB_FLAGS="$WEB_FLAGS $SYSROOT/lib/numpy_inittab.o $SYSROOT/lib/libnumpy.a"
fi

( cd "$BUILD" && eval "$cmd $WEB_FLAGS" )

zstd -f --ultra -21 -T0 "$OUT/studio-bpy.wasm" -o "$OUT/studio-bpy.wasm.zst"
rm -f "$OUT/studio-bpy.wasm"

python3 - "$OUT" <<'PYEOF'
import json
import os
import subprocess
import sys

out = sys.argv[1]
manifest = {"files": {}}
for name in ("studio-bpy.wasm.zst", "assets.tar.zst"):
    path = os.path.join(out, name)
    if not os.path.exists(path):
        continue
    compressed = os.path.getsize(path)
    decompressed = 0
    r = subprocess.run(["zstd", "-lv", path], capture_output=True, text=True, check=True)
    for line in r.stdout.splitlines():
        if "Decompressed Size" in line:
            decompressed = int(line.split("(")[1].split()[0].replace(",", ""))
    manifest["files"][name] = {
        "compressedBytes": compressed,
        "decompressedBytes": decompressed,
    }
with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)
print(json.dumps(manifest, indent=2))
PYEOF

ls -lh "$OUT"
