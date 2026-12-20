#!/bin/bash
set -euo pipefail

workspace=$(mktemp -d)
trap 'rm -rf -- "$workspace"' EXIT
mkdir -p "$workspace/scripts" "$workspace/engines" "$workspace/toolkit/bin"
builder="$workspace/scripts/build-hotstep-tools-linux.sh"
cp "$(dirname "$0")/build-hotstep-tools-linux.sh" "$builder"
train="$workspace/engines/music-train-source.json"
midi="$workspace/engines/music-midi-source.json"
out="$workspace/build output"
pinned=60b27f5ca0b176d5ee20c98f28058e4dc89761db
candidate=ce2dc7be1d440e3d5a2b3ba23eea151b54b2f70a
cat > "$train" <<EOF
{
  "repository": "fixture",
  "commit": "$pinned",
  "source_dir": "engine",
  "target": "ace-train",
  "cuda_architectures": "89-real",
  "linux_asset": "hotstep-tools-60b27f5c-xcr0-cuda-linux-x64.tar.gz",
  "linux_cuda12_asset": "hotstep-tools-60b27f5c-xcr0-cuda12-linux-x64.tar.gz"
}
EOF
cat > "$midi" <<EOF
{
  "commit": "$pinned",
  "cuda12_architectures": "75-real;89-real"
}
EOF
cp "$train" "$workspace/train.original"
cp "$midi" "$workspace/midi.original"
export log="$workspace/build.log"
export CUDA13_ROOT="$workspace/toolkit" CUDA12_ROOT="$workspace/toolkit"
printf '%s\n' '#!/bin/bash' 'echo "release $major.0"' > "$CUDA13_ROOT/bin/nvcc"
chmod +x "$CUDA13_ROOT/bin/nvcc"
unset YUE_BUILD_JOBS

# Git Bash does not ship jq. Only the fixture's string fields and result are needed.
jq() {
    if [[ $1 == -cn ]]; then
        [[ $2 == --arg && $3 == archive && $5 == --argjson && $6 == bytes &&
           $8 == --arg && $9 == sha256 && ${11} == --arg && ${12} == commit &&
           ${14} == '{archive: $archive, bytes: $bytes, sha256: $sha256, commit: $commit}' ]] || return 1
        printf '{"archive":"%s","bytes":%s,"sha256":"%s","commit":"%s"}\n' "$4" "$7" "${10}" "${13}"
        return
    fi
    [[ $1 == -er ]] || return 1
    if [[ $2 == -s ]]; then
        jq -er .cuda12_architectures "$5"
        return
    fi
    local value
    value=$(sed -n "s/^  \"${2#.}\": \"\\([^\"]*\\)\".*/\\1/p" "$3")
    [[ -n $value ]] && printf '%s\n' "$value"
}
uname() { echo 'Linux x86_64'; }
getconf() {
    case "$1" in
        GNU_LIBC_VERSION) echo 'glibc 2.35' ;;
        _NPROCESSORS_ONLN) echo 4 ;;
        *) return 1 ;;
    esac
}
git() {
    printf '%s\n' "$*" >> "$log"
    if [[ $1 == init ]]; then
        mkdir -p "$3/engine/ggml"
        touch "$3/engine/LICENSE" "$3/engine/ggml/LICENSE"
    fi
}
cmake() {
    printf '%s\n' "$*" >> "$log"
    if [[ $1 == -S ]]; then
        mkdir -p "$4"
        echo 'build ggml-cpu-haswell: phony' > "$4/build.ninja"
    else
        touch "$2/libggml-cuda.so"
    fi
}
install() {
    mkdir -p "$(dirname "${!#}")"
    touch "${!#}"
}
readelf() { printf '%s\n' '(SONAME) [runtime.so]' '(RUNPATH) [$ORIGIN]'; }
patchelf() { echo '$ORIGIN'; }
tar() { printf 'archive' > "$2"; }
export -f jq uname getconf git cmake install readelf patchelf tar

check_build() {
    local expected_commit=$1 suffix=$2 jobs=$3
    shift 3
    export major=${2:-cuda13}
    major=${major#cuda}
    local name="hotstep-tools-${expected_commit:0:8}-xcr0-$suffix-linux-x64.tar.gz"
    local result digest
    : > "$log"
    result=$(bash "$builder" "$@")
    grep -Fq -- " fetch --quiet --depth=1 origin $expected_commit" "$log"
    grep -Fq -- " checkout --quiet --detach $expected_commit" "$log"
    grep -Fq -- "--target ace-train ggml-cuda ggml-cpu-haswell --parallel $jobs" "$log"
    digest=$(sha256sum < "$out/$name")
    [[ $result == "{\"archive\":\"$(realpath "$out/$name")\",\"bytes\":7,\"sha256\":\"${digest%% *}\",\"commit\":\"$expected_commit\"}" ]]
    cmp "$train" "$workspace/train.original"
    cmp "$midi" "$workspace/midi.original"
    echo "[OK] $suffix: $name, commit $expected_commit, jobs $jobs, pins unchanged"
}

reject() {
    local message=$1
    shift
    : > "$log"
    if bash "$builder" "$workspace/rejected" "$@" 2>"$workspace/error"; then
        echo "Unexpected success: $message" >&2
        exit 1
    fi
    [[ ! -e "$workspace/rejected" && ! -s "$log" ]]
    grep -Fq "$message" "$workspace/error"
}

check_build "$pinned" cuda 4 "$out"
check_build "$pinned" cuda12 4 "$out" cuda12
YUE_BUILD_JOBS=1 check_build "$candidate" cuda 1 "$out" cuda13 "$candidate"
YUE_BUILD_JOBS=2 check_build "$candidate" cuda12 2 "$out" cuda12 "$candidate"

for sha in '' "${candidate:1}" "${candidate}0" "${candidate^^}" "C${candidate:1}" "g${candidate:1}"; do
    reject 'must be exactly 40' cuda13 "$sha"
done
for jobs in '' 0 -1 01 1.5 '1; echo injected'; do
    YUE_BUILD_JOBS="$jobs" reject 'positive integer'
done
reject 'usage:' cuda13 "$candidate" extra
reject 'cuda13 or cuda12' cpu "$candidate"
sed "s/$pinned/$candidate/" "$workspace/midi.original" > "$midi"
reject 'commits differ' cuda12 "$candidate"
for fixture in train midi; do
    sed "s/$pinned/${pinned:0:39}B/" "$workspace/$fixture.original" > "$workspace/engines/music-$fixture-source.json"
done
reject 'lacks the pinned commit token' cuda13 "$candidate"
cp "$workspace/midi.original" "$midi"
sed 's/-60b27f5c-/-60b27f5ca-/' "$workspace/train.original" > "$train"
reject 'lacks the pinned commit token' cuda13 "$candidate"
sed 's|hotstep-tools-|../hotstep-tools-|' "$workspace/train.original" > "$train"
reject 'basename' cuda12 "$candidate"
echo '[OK] invalid arguments, jobs, mismatched pins, missing token and unsafe path rejected before build'
