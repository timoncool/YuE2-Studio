#!/bin/bash
set -euo pipefail

if (( $# < 1 || $# > 3 )) || [[ -z "$1" ]]; then
    echo 'usage: build-hotstep-tools-linux.sh OUTPUT_DIRECTORY [cuda13|cuda12 [SOURCE_COMMIT]]' >&2
    exit 1
fi
sha_pattern='^[0123456789abcdef]{40}$'
if (( $# == 3 )) && ! [[ "$3" =~ $sha_pattern ]]; then
    echo '[ERROR] SOURCE_COMMIT must be exactly 40 lowercase hex digits' >&2
    exit 2
fi
if [[ -v YUE_BUILD_JOBS && ! $YUE_BUILD_JOBS =~ ^[1-9][0-9]*$ ]]; then
    echo '[ERROR] YUE_BUILD_JOBS must be a positive integer' >&2
    exit 2
fi
output=$(realpath -m "$1")
profile=${2:-cuda13}
root=$(cd "$(dirname "$0")/.." && pwd)
source_file="$root/engines/music-train-source.json"
midi_file="$root/engines/music-midi-source.json"
repository=$(jq -er '.repository' "$source_file")
commit=$(jq -er '.commit' "$source_file")
source_dir=$(jq -er '.source_dir' "$source_file")
target=$(jq -er '.target' "$source_file")

case "$profile" in
    cuda13)
        toolkit=${CUDA13_ROOT:-}
        architectures=$(jq -er '.cuda_architectures' "$source_file")
        asset=$(jq -er '.linux_asset' "$source_file")
        cuda_flags=()
        ;;
    cuda12)
        toolkit=${CUDA12_ROOT:-}
        architectures=$(jq -er -s '.[0].cuda12_architectures // .[1].cuda12_architectures' \
            "$source_file" "$midi_file")
        asset=$(jq -er '.linux_cuda12_asset' "$source_file")
        cuda_flags=(-DCMAKE_CUDA_FLAGS=-Wno-deprecated-gpu-targets)
        ;;
    *) echo '[ERROR] the trainer build must be cuda13 or cuda12' >&2; exit 1 ;;
esac
if [[ ! "$asset" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]; then
    echo '[ERROR] the Linux asset must be a basename' >&2
    exit 1
fi
if (( $# == 3 )); then
    midi_commit=$(jq -er '.commit' "$midi_file")
    if [[ "$commit" != "$midi_commit" ]]; then
        echo '[ERROR] trainer and MIDI source commits differ' >&2
        exit 1
    fi
    pinned=${commit:0:8}
    if [[ ! "$commit" =~ $sha_pattern || "$asset" != *-"$pinned"-* ]]; then
        echo '[ERROR] the Linux asset lacks the pinned commit token' >&2
        exit 1
    fi
    commit=$3
    asset=${asset/-"$pinned"-/-${commit:0:8}-}
fi
if [[ $(uname -sm) != 'Linux x86_64' || $(getconf GNU_LIBC_VERSION) != 'glibc 2.35' ]]; then
    echo '[ERROR] build the trainer on Ubuntu 22.04 x86_64 (glibc 2.35)' >&2
    exit 1
fi
if ! [[ "$architectures" =~ ^[0-9]+[a-z]?-real(\;[0-9]+[a-z]?-real)*$ ]]; then
    echo '[ERROR] trainer architectures must select machine code only (-real, no PTX)' >&2
    exit 1
fi
if [[ -n "$toolkit" ]]; then
    nvcc="$toolkit/bin/nvcc"
else
    nvcc=$(command -v nvcc) || { echo '[ERROR] the trainer needs nvcc on PATH or its CUDA toolkit root' >&2; exit 1; }
fi
nvcc=$(realpath -e "$nvcc")
toolkit=$(dirname "$(dirname "$nvcc")")
nvcc_version=$("$nvcc" --version)
major=${profile#cuda}
if [[ "$nvcc_version" != *"release $major."* ]]; then
    echo "[ERROR] $profile needs CUDA $major; selected toolkit: $toolkit" >&2
    exit 1
fi

mkdir -p "$output"
if command -v ccache >/dev/null 2>&1; then
    export CCACHE_DIR="${CCACHE_DIR:-${YUE_ENGINE_BUILD_ROOT:-${TMPDIR:-/tmp}}/hotstep-tools-ccache}"
    export CMAKE_C_COMPILER_LAUNCHER="${CMAKE_C_COMPILER_LAUNCHER-ccache}"
    export CMAKE_CXX_COMPILER_LAUNCHER="${CMAKE_CXX_COMPILER_LAUNCHER-ccache}"
    export CMAKE_CUDA_COMPILER_LAUNCHER="${CMAKE_CUDA_COMPILER_LAUNCHER-ccache}"
fi
work=$(mktemp -d "$output/.hotstep-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
checkout="$work/source"
ggml="$checkout/engine/ggml"
build="$work/build"
package="$work/package"

git init --quiet "$checkout" >&2
git -C "$checkout" remote add origin "$repository"
git -C "$checkout" fetch --quiet --depth=1 origin "$commit" >&2
git -C "$checkout" checkout --quiet --detach "$commit"
git -C "$checkout" submodule update --init --recursive engine/ggml >&2
git -C "$checkout" submodule update --init engine/vendor/vst3sdk >&2
git -C "$checkout/engine/vendor/vst3sdk" submodule update --init base pluginterfaces public.sdk >&2
git -C "$ggml" apply "$root/scripts/hotstep-ggml-xcr0.patch"

cmake -S "$checkout/$source_dir" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DGGML_NATIVE=OFF -DGGML_BACKEND_DL=ON -DGGML_CPU_ALL_VARIANTS=ON \
    -DGGML_VULKAN=OFF -DGGML_CCACHE=OFF -DGGML_LLAMAFILE=ON -DHOT_STEP_ORT_PATHS=OFF \
    -DGGML_CUDA=ON -DGGML_CUDA_NCCL=OFF -DGGML_CUDA_GRAPHS=ON \
    "-DCUDAToolkit_ROOT=$toolkit" "-DCMAKE_CUDA_COMPILER=$nvcc" \
    "-DCMAKE_CUDA_ARCHITECTURES=$architectures" "${cuda_flags[@]}" \
    '-DCMAKE_INSTALL_RPATH=$ORIGIN' -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON >&2
variants=$(sed -n 's/^build \(ggml-cpu-[a-z0-9_]*\): phony.*/\1/p' "$build/build.ninja" | sort -u)
if [[ -z "$variants" ]]; then
    echo '[ERROR] the configured build has no processor variants of ggml-cpu' >&2
    exit 1
fi
mapfile -t cpu_targets <<< "$variants"
tools=("$target")
if [[ -f "$checkout/$source_dir/tools/flash-corpus.cpp" ]]; then
    tools+=(flash-corpus)
fi
cmake --build "$build" --target "${tools[@]}" ggml-cuda "${cpu_targets[@]}" --parallel "${YUE_BUILD_JOBS:-$(getconf _NPROCESSORS_ONLN)}" >&2

install -D -m 755 "$build/$target" "$package/music-train"
if (( ${#tools[@]} > 1 )); then
    install -m 755 "$build/flash-corpus" "$package/flash-corpus"
fi
find "$build" -name 'libggml*.so*' -exec cp -a -t "$package" -- {} +
for library in "$package"/libggml*.so*; do
    if [[ -L "$library" ]]; then
        if ! resolved=$(realpath -e -- "$library") || [[ ${resolved%/*} != "$package" || ! -f "$resolved" ]]; then
            echo "[ERROR] ggml link must resolve to a regular file in the package: $library" >&2
            exit 1
        fi
    elif [[ -e "$library" && ! -f "$library" ]]; then
        echo "[ERROR] expected a regular ggml library: $library" >&2
        exit 1
    fi
done
if [[ ! -f "$package/libggml-cuda.so" ]]; then
    echo '[ERROR] the trainer build did not produce the ggml CUDA backend' >&2
    exit 1
fi
for library in libcudart libcublas libcublasLt; do
    from="$toolkit/targets/x86_64-linux/lib/$library.so"
    soname=$(readelf -d "$from" | sed -n 's/.*(SONAME).*\[\([^]]*\)\].*/\1/p')
    if [[ -z "$soname" ]]; then
        echo "[ERROR] $from has no ELF SONAME" >&2
        exit 1
    fi
    install -m 755 "$from" "$package/$soname"
done
for binary in "$package"/*; do
    [[ ! -L "$binary" ]] || continue
    if [[ $(patchelf --print-rpath "$binary") != '$ORIGIN' ]]; then
        patchelf --set-rpath '$ORIGIN' "$binary"
    fi
    runpath=$(readelf -d "$binary" | sed -n 's/.*(\(RUNPATH\|RPATH\)).*\[\([^]]*\)\].*/\2/p')
    if [[ "$runpath" != '$ORIGIN' ]]; then
        echo "[ERROR] $binary must use only \$ORIGIN; found $runpath" >&2
        exit 1
    fi
done
cp "$checkout/$source_dir/LICENSE" "$package/LICENSE-HOT-Step.txt"
cp "$ggml/LICENSE" "$package/LICENSE-ggml.txt"

archive="$output/$asset"
tar --dereference --hard-dereference -czf "$work/$asset" -C "$package" .
bytes=$(stat -c %s "$work/$asset")
sha256=$(sha256sum < "$work/$asset")
mv -f -- "$work/$asset" "$archive"
jq -cn --arg archive "$archive" --argjson bytes "$bytes" --arg sha256 "${sha256%% *}" --arg commit "$commit" \
    '{archive: $archive, bytes: $bytes, sha256: $sha256, commit: $commit}'
