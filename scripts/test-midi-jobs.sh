#!/bin/bash
set -euo pipefail

builder="$(cd "$(dirname "$0")" && pwd)/build-midi-runtime-linux.sh"
workspace="$(mktemp -d)"
export workspace
trap 'rm -rf -- "$workspace"' EXIT
export YUE_ENGINE_BUILD_ROOT="$workspace/engine cache"
expected_build="$YUE_ENGINE_BUILD_ROOT/hot-step-engine/engine/build-linux"
output="$workspace/runtime output"

git() {
    echo git >> "$workspace/calls"
}

getconf() {
    echo getconf >> "$workspace/calls"
    [[ $# == 1 && $1 == _NPROCESSORS_ONLN ]] || return 1
    echo 8
}

cmake() {
    echo cmake >> "$workspace/calls"
    case "$1" in
        -S)
            [[ $3 == -B ]] || exit 1
            mkdir -p "$4"
            printf '%s\n' 'build ggml-cpu-x64: phony' 'build ggml-cpu-avx2: phony' > "$4/build.ninja"
            ;;
        --build)
            printf '%s\0' "$@" >> "$workspace/build.argv"
            exit 42
            ;;
        *) exit 1 ;;
    esac
}
export -f git getconf cmake

for jobs in unset 1 2; do
    unset YUE_BUILD_JOBS
    expected_jobs=8
    if [[ $jobs != unset ]]; then
        export YUE_BUILD_JOBS="$jobs"
        expected_jobs="$jobs"
    fi
    : > "$workspace/calls"
    : > "$workspace/build.argv"
    status=0
    bash "$builder" "$output" || status=$?
    if [[ $status != 42 || -e $output ]]; then
        echo "Expected stop at cmake --build for $jobs (exit $status)" >&2
        exit 1
    fi
    if [[ $jobs == unset ]]; then
        grep -qx getconf "$workspace/calls"
    elif grep -qx getconf "$workspace/calls"; then
        echo "Unexpected getconf for YUE_BUILD_JOBS=$jobs" >&2
        exit 1
    fi
    printf '%s\0' --build "$expected_build" --config Release --target ace-midi ace-caption \
        ggml-cpu-avx2 ggml-cpu-x64 -j "$expected_jobs" > "$workspace/expected"
    cmp "$workspace/expected" "$workspace/build.argv"
done

for jobs in '' 0 -1 1.5 01 '1; echo injected'; do
    : > "$workspace/calls"
    status=0
    YUE_BUILD_JOBS="$jobs" bash "$builder" "$output" 2>"$workspace/error" || status=$?
    if [[ $status != 2 || -s $workspace/calls ]]; then
        echo "Expected exit 2 before git, getconf or cmake for YUE_BUILD_JOBS='$jobs' (exit $status)" >&2
        exit 1
    fi
done
echo "[OK] MIDI and caption: build argv for unset, 1, 2; invalid limits rejected before git or cmake"
