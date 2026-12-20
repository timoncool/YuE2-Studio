#!/bin/bash
set -euo pipefail

wrapper="$(cd "$(dirname "$0")" && pwd)/build-linux-docker.sh"
# Resolve the mount in a child Bash too: Git Bash can spell a drive as D:/ or /d/.
mount_repo=$(bash -c 'cd "$(dirname "$0")/.." && pwd' "$wrapper")
workspace=$(mktemp -d)
trap 'rm -rf -- "$workspace"' EXIT
out="$workspace/build output"
cache="$workspace/build cache"
export docker_log="$workspace/docker.argv"

docker() {
  printf '%s\0' "$@" >> "$docker_log"
}
export -f docker

for mode in flash studio; do
  for jobs in unset 1 2; do
    unset YUE_BUILD_JOBS
    expected=(run --rm)
    if [[ $jobs != unset ]]; then
      export YUE_BUILD_JOBS="$jobs"
      expected+=(-e "YUE_BUILD_JOBS=$jobs")
    fi
    : > "$docker_log"
    bash "$wrapper" "$out" "$cache" "$mode"
    expected+=(-v "$mount_repo:/src:ro" -v "$(cd "$out" && pwd):/out" -v "$cache:/cache"
      ubuntu:22.04 bash /out/.build-linux-docker.sh --inside "$mode")
    printf '%s\0' "${expected[@]}" > "$workspace/expected"
    cmp "$workspace/expected" "$docker_log"
  done

  for jobs in '' 0 -1 1.5 01 '1; echo injected'; do
    : > "$docker_log"
    status=0
    YUE_BUILD_JOBS="$jobs" bash "$wrapper" "$out" "$cache" "$mode" 2>"$workspace/error" || status=$?
    if [[ $status != 2 || -s $docker_log ]]; then
      echo "Expected exit 2 without docker for $mode, YUE_BUILD_JOBS='$jobs' (exit $status)" >&2
      exit 1
    fi
  done
  echo "[OK] $mode: docker argv for unset, 1, 2; invalid limits rejected before docker"
done
