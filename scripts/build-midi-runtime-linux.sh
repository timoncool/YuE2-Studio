#!/bin/bash
# Linux counterpart of the Windows music-midi.exe and ace-caption.exe: builds
# HOT-Step's `ace-midi` (MuScriptor audio-to-MIDI) and `ace-caption` (MOSS-Music,
# Style by ear) at the pinned commit with a build of ggml-cpu for every processor
# generation, each loaded as a library, and copies them as `music-midi` and
# `music-caption`, with their libraries, into OUTPUT_DIRECTORY. The studio runs it on
# the processor here: its Vulkan path writes wrong notes. The libraries are found
# beside the binary ($ORIGIN), wherever the package puts them.
set -euo pipefail

if [[ -v YUE_BUILD_JOBS && ! $YUE_BUILD_JOBS =~ ^[1-9][0-9]*$ ]]; then
    echo 'YUE_BUILD_JOBS must be a positive integer' >&2
    exit 2
fi

output="${1:?usage: build-midi-runtime-linux.sh OUTPUT_DIRECTORY}"
root="$(cd "$(dirname "$0")/.." && pwd)"
source_file="$root/engines/music-midi-source.json"
repository="$(sed -n 's/.*"repository": "\(.*\)".*/\1/p' "$source_file")"
commit="$(sed -n 's/.*"commit": "\(.*\)".*/\1/p' "$source_file")"
worktree="${YUE_ENGINE_BUILD_ROOT:-${TMPDIR:-/tmp}}/hot-step-engine"

if [ ! -d "$worktree/.git" ]; then
    git clone "$repository" "$worktree"
fi
git -C "$worktree" fetch --quiet origin "$commit" || git -C "$worktree" fetch --quiet origin
git -C "$worktree" checkout --quiet "$commit"
# ggml whole; of the VST3 SDK only what the engine's hosting library compiles -
# its documentation and examples are submodules that do not always resolve
git -C "$worktree" submodule update --init --recursive engine/ggml
patch="$root/scripts/hotstep-ggml-xcr0.patch"
if ! git -C "$worktree/engine/ggml" apply --reverse --check "$patch" 2>/dev/null; then
    git -C "$worktree/engine/ggml" apply "$patch"
fi
git -C "$worktree" submodule update --init engine/vendor/vst3sdk
git -C "$worktree/engine/vendor/vst3sdk" submodule update --init base pluginterfaces public.sdk

if command -v ccache >/dev/null 2>&1; then
    export CCACHE_DIR="${CCACHE_DIR:-${YUE_ENGINE_BUILD_ROOT:-${TMPDIR:-/tmp}}/hotstep-ccache}"
    export CMAKE_C_COMPILER_LAUNCHER="${CMAKE_C_COMPILER_LAUNCHER-ccache}"
    export CMAKE_CXX_COMPILER_LAUNCHER="${CMAKE_CXX_COMPILER_LAUNCHER-ccache}"
fi
build="$worktree/engine/build-linux"
cmake -S "$worktree/engine" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_LLAMAFILE=ON -DHOT_STEP_ORT_PATHS=OFF \
    -DCMAKE_DISABLE_FIND_PACKAGE_CUDAToolkit=ON
# the backends are modules nothing links against, so each is a target of its own
variants="$(sed -n 's/^build \(ggml-cpu-[a-z0-9_]*\): phony.*/\1/p' "$build/build.ninja" | sort -u | tr '\n' ' ')"
[ -n "$variants" ] || { echo "[ERROR] the configured build has no processor variants of ggml-cpu" >&2; exit 1; }
cmake --build "$build" --config Release --target ace-midi ace-caption $variants -j "${YUE_BUILD_JOBS-$(getconf _NPROCESSORS_ONLN)}"

mkdir -p "$output"
cp "$build/ace-midi" "$output/music-midi"
cp "$build/ace-caption" "$output/music-caption"
# -a keeps the version symlinks; the binary finds them through $ORIGIN.
find "$build" -maxdepth 2 -name 'lib*.so*' -exec cp -a {} "$output/" \;
printf '%s:%s\n' "$commit" "$(sha256sum "$patch" | cut -d' ' -f1)" > "$output/runtime.commit"
for binary in music-midi music-caption; do
    # every entry of the path, not the line: CMake appends the toolkit's folder after $ORIGIN
    if readelf -d "$output/$binary" | grep -iE 'runpath|rpath' | grep -qE '(\[|:)/'; then
        echo "[ERROR] $binary keeps a build-machine library path:" >&2
        readelf -d "$output/$binary" | grep -iE 'runpath|rpath' >&2
        exit 1
    fi
done
echo "music-midi and music-caption ($commit) built into $output"
