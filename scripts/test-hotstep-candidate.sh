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
export companion=absent
export CUDA13_ROOT="$workspace/toolkit" CUDA12_ROOT="$workspace/toolkit"
runtime_dir="$workspace/toolkit/targets/x86_64-linux/lib"
mkdir -p "$runtime_dir"
touch "$runtime_dir"/{libcudart,libcublas,libcublasLt}.so
printf '%s\n' '#!/bin/bash' 'echo "release $major.0"' > "$CUDA13_ROOT/bin/nvcc"
chmod +x "$CUDA13_ROOT/bin/nvcc"
unset YUE_BUILD_JOBS
export link_case=disabled real_tar=no
if [[ $(command uname -s) == Linux ]]; then
    link_case=valid
    if command -v tar >/dev/null && [[ $(command tar --version) == *"GNU tar"* ]]; then
        real_tar=yes
    fi
fi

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
        if [[ $companion != absent ]]; then
            mkdir -p "$3/engine/tools"
            touch "$3/engine/tools/flash-corpus.cpp"
        fi
    fi
}
cmake() {
    printf '%s\n' "$*" >> "$log"
    if [[ $1 == -S ]]; then
        local argument architectures_seen=0 flags_seen=0
        local expected_architectures=89-real expected_flags=0
        if [[ $major == 12 ]]; then
            expected_architectures='75-real;89-real'
            expected_flags=1
        fi
        for argument in "$@"; do
            case "$argument" in
                -DCMAKE_CUDA_ARCHITECTURES*)
                    [[ $argument == "-DCMAKE_CUDA_ARCHITECTURES=$expected_architectures" ]] || return 1
                    ((++architectures_seen))
                    ;;
                -DCMAKE_CUDA_FLAGS*)
                    [[ $argument == -DCMAKE_CUDA_FLAGS=-Wno-deprecated-gpu-targets ]] || return 1
                    ((++flags_seen))
                    ;;
            esac
        done
        (( architectures_seen == 1 && flags_seen == expected_flags )) || return 1
        mkdir -p "$4"
        printf 'build ggml-cpu-%s: phony\n' haswell zen4 > "$4/build.ninja"
        fixture_build=$4
    else
        local expected=(--build "$fixture_build" --target ace-train)
        if [[ $companion != absent ]]; then
            expected+=(flash-corpus)
        fi
        expected+=(ggml-cuda ggml-cpu-haswell ggml-cpu-zen4 --parallel "$expected_jobs")
        [[ $# == ${#expected[@]} ]] || return 1
        local argument
        for argument in "${expected[@]}"; do
            [[ $1 == "$argument" ]] || return 1
            shift
        done
        touch "$fixture_build/libggml-cuda.so"
        if [[ $link_case != disabled ]]; then
            local library="$fixture_build/libggml.so"
            echo ggml > "$library.0.29.0"
            ln "$library.0.29.0" "$fixture_build/libggml-base.so"
            ln -s libggml.so.0 "$library"
            case "$link_case" in
                valid) ln -s libggml.so.0.29.0 "$library.0" ;;
                broken) ln -s missing.so "$library.0" ;;
                outside) ln -s "$fixture_build/libggml.so.0.29.0" "$library.0" ;;
            esac
        fi
        echo ace-train > "$fixture_build/ace-train"
        if [[ $companion == present ]]; then
            echo flash-corpus > "$fixture_build/flash-corpus"
        fi
    fi
}
install() {
    if [[ $1 == -D ]]; then
        shift
    fi
    [[ $# == 4 && $1 == -m && $2 == 755 ]] || return 1
    case "$3" in
        "$fixture_build/ace-train") trainer_destination=$4 ;;
        "$fixture_build/flash-corpus")
            [[ $companion != absent ]] || return 1
            corpus_destination=$4
            ;;
        "$toolkit"/targets/x86_64-linux/lib/*.so) ;;
        *) return 1 ;;
    esac
    if [[ ! -f $3 ]]; then
        echo "install: missing $3" >&2
        return 1
    fi
    mkdir -p "$(dirname "$4")"
    cp -- "$3" "$4"
}
readelf() { printf '%s\n' '(SONAME) [runtime.so]' '(RUNPATH) [$ORIGIN]'; }
patchelf() { echo '$ORIGIN'; }
tar() {
    echo 'tar invoked' >> "$log"
    local archive_args=("$@")
    [[ $# == 7 && $1 == --dereference && $2 == --hard-dereference ]] || return 1
    shift 2
    [[ $# == 5 && $1 == -czf && $3 == -C && $5 == . ]] || return 1
    [[ $trainer_destination == "$4/music-train" && $(<"$4/music-train") == ace-train ]] || return 1
    if [[ $companion == absent ]]; then
        [[ ! -e "$4/flash-corpus" ]] || return 1
    else
        [[ $corpus_destination == "$4/flash-corpus" && $(<"$4/flash-corpus") == flash-corpus ]] || return 1
    fi
    if [[ $real_tar == yes ]]; then
        local extracted="${2%/*}/extracted" library
        [[ -L "$4/libggml.so" && -L "$4/libggml.so.0" &&
           "$4/libggml-base.so" -ef "$4/libggml.so.0.29.0" ]] || return 1
        command tar "${archive_args[@]}"
        mkdir "$extracted"
        command tar -xzf "$2" -C "$extracted"
        for library in "$extracted"/libggml.so{,.0,.0.29.0} "$extracted/libggml-base.so"; do
            [[ -f "$library" && ! -L "$library" && $(stat -c %h "$library") == 1 &&
               $(<"$library") == ggml ]] || return 1
        done
        echo '[OK] GNU tar: independent regular ggml files, nlink=1' >&2
    fi
    printf 'archive' > "$2"
}
export -f jq uname getconf git cmake install readelf patchelf tar

check_build() {
    local expected_commit=$1 suffix=$2 jobs=$3
    export expected_jobs=$jobs
    shift 3
    export major=${2:-cuda13}
    major=${major#cuda}
    local name="hotstep-tools-${expected_commit:0:8}-xcr0-$suffix-linux-x64.tar.gz"
    local result digest
    : > "$log"
    result=$(bash "$builder" "$@")
    grep -Fq -- " fetch --quiet --depth=1 origin $expected_commit" "$log"
    grep -Fq -- " checkout --quiet --detach $expected_commit" "$log"
    grep -Fxq 'tar invoked' "$log"
    digest=$(sha256sum < "$out/$name")
    [[ $result == "{\"archive\":\"$(realpath "$out/$name")\",\"bytes\":7,\"sha256\":\"${digest%% *}\",\"commit\":\"$expected_commit\"}" ]]
    cmp "$train" "$workspace/train.original"
    cmp "$midi" "$workspace/midi.original"
    echo "[OK] $suffix: $name, commit $expected_commit, jobs $jobs, flash-corpus $companion, pins unchanged"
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
out="$workspace/companion cuda12"
companion=present YUE_BUILD_JOBS=2 check_build "$candidate" cuda12 2 "$out" cuda12 "$candidate"
out="$workspace/companion cuda13"
companion=present YUE_BUILD_JOBS=3 check_build "$candidate" cuda 3 "$out" cuda13 "$candidate"

if [[ $link_case != disabled ]]; then
    for invalid_link in broken outside; do
        invalid_out="$workspace/$invalid_link link"
        : > "$log"
        if link_case=$invalid_link major=13 expected_jobs=4 \
            bash "$builder" "$invalid_out" cuda13 "$candidate" 2>"$workspace/error"; then
            echo "Unexpected success with $invalid_link ggml link" >&2
            exit 1
        fi
        grep -Fq 'ggml link must resolve to a regular file in the package' "$workspace/error"
        if grep -Fxq 'tar invoked' "$log" || compgen -G "$invalid_out/*.tar.gz" > /dev/null; then
            echo "Unexpected packaging with $invalid_link ggml link" >&2
            exit 1
        fi
        echo "[OK] $invalid_link ggml link rejected before tar"
    done
fi

missing_out="$workspace/missing output"
: > "$log"
if companion=missing major=13 expected_jobs=3 YUE_BUILD_JOBS=3 \
    bash "$builder" "$missing_out" cuda13 "$candidate" 2>"$workspace/error"; then
    echo 'Unexpected success without built flash-corpus' >&2
    exit 1
fi
grep -Eq '^install: missing .*/build/flash-corpus$' "$workspace/error"
if grep -Fxq 'tar invoked' "$log" || compgen -G "$missing_out/*.tar.gz" > /dev/null; then
    echo 'Unexpected packaging without built flash-corpus' >&2
    exit 1
fi
cmp "$train" "$workspace/train.original"
cmp "$midi" "$workspace/midi.original"
echo '[OK] missing flash-corpus fails installation before tar, no archive'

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
