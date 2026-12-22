#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

LEAN_PREFIX="$(lean --print-prefix)"
LEAN_LIBDIR="$(lean --print-libdir)"
LEAN_INCDIR="$LEAN_PREFIX/include"
IR_DIR="$REPO_ROOT/.lake/build/ir"
OUT_DIR="$REPO_ROOT/.lake/build/lib"
OUT_SO="$OUT_DIR/libequanimity.so"
SHIM_C="$REPO_ROOT/c_shim/equanimity_ffi.c"
SHIM_O="$OUT_DIR/equanimity_ffi.o"

lake build Equanimity.Wire.Dispatch Equanimity.Wire.WorldDispatch EquanimityShell.Ffi Equanimity.Wire.Dispatch:c.o Equanimity.Wire.WorldDispatch:c.o EquanimityShell.Ffi:c.o

mapfile -t LEAN_C_FILES < <(
  find "$IR_DIR" -type f -name '*.c' ! -name 'Main.c' | sort
)

if [[ ${#LEAN_C_FILES[@]} -eq 0 ]]; then
  echo "error: no generated Lean C files found under $IR_DIR" >&2
  exit 1
fi

CC_BIN="${CC:-cc}"
mkdir -p "$OUT_DIR"

OBJ_FILES=()
for c_file in "${LEAN_C_FILES[@]}"; do
  obj_file="${c_file}.o"
  if [[ ! -f "$obj_file" || "$c_file" -nt "$obj_file" ]]; then
    "$CC_BIN" -fPIC -O2 -I"$LEAN_INCDIR" -c "$c_file" -o "$obj_file"
  fi
  OBJ_FILES+=("$obj_file")
done

"$CC_BIN" -fPIC -O2 -Wall -Wextra -Werror -I"$LEAN_INCDIR" -c "$SHIM_C" -o "$SHIM_O"
OBJ_FILES+=("$SHIM_O")

"$CC_BIN" -shared -o "$OUT_SO" "${OBJ_FILES[@]}" \
  -L"$LEAN_LIBDIR" -Wl,-rpath,"$LEAN_LIBDIR" \
  -lleanshared -lpthread -ldl -lm

echo "built $OUT_SO"
