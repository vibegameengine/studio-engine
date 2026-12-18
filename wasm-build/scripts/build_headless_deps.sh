#!/usr/bin/env bash
set -euo pipefail

UPSTREAM_ROOT="${1:?usage: build_headless_deps.sh <heyputer-blender-wasm-dir>}"
cd "$UPSTREAM_ROOT"
SC="${SC:-/tmp/studio-bpy-deplogs}"
mkdir -p "$SC"

wave() {
  local name="$1"
  shift
  echo "==== wave: $name ===="
  local pids=() s
  for s in "$@"; do
    ( bash "scripts/build_$s.sh" >"$SC/$s.log" 2>&1; echo "$?" >"$SC/$s.status" ) &
    pids+=($!)
  done
  wait "${pids[@]}" || true
  local fail=0 failed=()
  for s in "$@"; do
    local rc
    rc=$(cat "$SC/$s.status" 2>/dev/null || echo 1)
    if [ "$rc" = 0 ]; then
      echo "  ok   $s"
    else
      echo "  FAIL $s (rc=$rc, log: $SC/$s.log)"
      fail=1
      failed+=("$s")
    fi
  done
  if [ "$fail" != 0 ]; then
    for s in "${failed[@]}"; do
      echo "======== last 80 lines of $s.log ========"
      tail -n 80 "$SC/$s.log" 2>/dev/null || true
    done
    exit 1
  fi
}

wave foundational zlib fmt imath zstd jpeg libdeflate robinmap tbb eigen pugixml brotli
wave mid png openjph
wave text freetype
wave openexr openexr
sed -i 's/-DUSE_TBB=OFF/-DUSE_TBB=OFF -DUSE_OPENCOLORIO=OFF/' scripts/build_oiio.sh
wave oiio oiio
wave python python
wave numpy numpy

ls -la wasm-sysroot/lib/*.a
