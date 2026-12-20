#!/bin/bash
# Counterpart of build-recipe-runtime.ps1 + pack-recipe-runtime.ps1.
# Linux: run inside the studio's Ubuntu 22.04 build environment. macOS: Apple Silicon.
set -euo pipefail
target=${1:?ace-server or am-server}
backend=${2:?cpu, vulkan, cuda13, cuda12, cuda12-volta or metal}
out=${3:?output directory}
root=$(cd "$(dirname "$0")/.." && pwd)
case "$target" in
  ace-server)
    engine=hotstep
    repo=scragnog/HOT-Step-CPP
    commit=aefd85d1076823a7954127d37cf547401164bc5c
    ggml=dde444ea49fc4345722f44aaec85252f88b00e68 ;;
  am-server)
    engine=acemusic
    repo=ServeurpersoCom/acemusic.cpp
    commit=ab43306b20b3304f848fa60936d5a9abc70483e6
    ggml=9b044a1dabb929ba14444fab3fdff5ddebe067ee ;;
  *) exit 2 ;;
esac
jobs=${YUE_BUILD_JOBS-$(getconf _NPROCESSORS_ONLN)}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo 'YUE_BUILD_JOBS must be a positive integer' >&2; exit 2; }
case "$(uname -sm):$backend" in
  'Darwin arm64:metal') platform=macos-arm64 ;;
  'Linux x86_64:cpu'|'Linux x86_64:vulkan'|'Linux x86_64:cuda13'|'Linux x86_64:cuda12'|'Linux x86_64:cuda12-volta')
    [[ $(getconf GNU_LIBC_VERSION) == 'glibc 2.35' ]] || { echo 'Use Ubuntu 22.04' >&2; exit 1; }
    platform=linux-x64 ;;
  *) echo "Unsupported platform/backend: $(uname -sm) $backend" >&2; exit 2 ;;
esac
[[ $backend != cuda12-volta || $target == ace-server ]] || exit 2
mkdir -p "$out"
out=$(cd "$out" && pwd)
base="$engine-server-${commit:0:8}-$platform-$backend"
archive="$out/$base.tar.gz"
work="${YUE_ENGINE_BUILD_ROOT:-${TMPDIR:-/tmp}}/recipe-$engine-$commit"
checkout="$work/source"
mkdir -p "$work"
command -v ccache >/dev/null
export CCACHE_DIR="${CCACHE_DIR:-$work/ccache}"
export CMAKE_C_COMPILER_LAUNCHER=ccache CMAKE_CXX_COMPILER_LAUNCHER=ccache
if [[ ! -d $checkout/.git ]]; then
    git init -q "$checkout"
    git -C "$checkout" remote add origin "https://github.com/$repo.git"
fi
if ! git -C "$checkout" cat-file -e "$commit^{commit}" 2>/dev/null; then
    git -C "$checkout" fetch --depth=1 origin "$commit"
fi
git -C "$checkout" checkout --quiet --detach "$commit"
src="$checkout"
if [[ $target == ace-server ]]; then
    src="$checkout/engine"
    git -C "$checkout" submodule update --init --recursive engine/ggml
    git -C "$checkout" submodule update --init engine/vendor/vst3sdk
    git -C "$src/vendor/vst3sdk" submodule update --init base pluginterfaces public.sdk
    git -C "$checkout" diff --exit-code HEAD --
else
    git -C "$checkout" submodule update --init --recursive ggml
    git -C "$checkout" diff --exit-code HEAD --
fi
[[ -f $src/ggml/CMakeLists.txt && $(git -C "$src/ggml" rev-parse HEAD) == "$ggml" ]]
git -C "$src/ggml" diff --exit-code HEAD --
flags=(-DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_LLAMAFILE=ON
    -DGGML_OPENMP=ON -DGGML_CUDA_GRAPHS=ON -DGGML_CUDA_NCCL=OFF
    -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON)
targets=("$target")
if [[ $backend == metal ]]; then
    deployment=${MACOSX_DEPLOYMENT_TARGET:-$(node -p 'require(process.argv[1]).bundle.macOS.minimumSystemVersion' "$root/desktop/src-tauri/tauri.macos-release.conf.json")}
    # HOT-Step's Lua bridge calls the floating-point std::to_chars from macOS 13.3.
    # Keep the studio and the independent acemusic.cpp build on their own targets.
    if [[ $target == ace-server && $deployment =~ ^13\.[012](\.|$) ]]; then
        deployment=13.3
    fi
    flags+=(-DCMAKE_OSX_DEPLOYMENT_TARGET="$deployment" -DCMAKE_INSTALL_RPATH=@executable_path
        -DCMAKE_PROJECT_TOP_LEVEL_INCLUDES="$root/scripts/macos-runtime-compat.cmake"
        -DGGML_CPU_ARM_ARCH=armv8.2-a+dotprod+fp16 -DGGML_METAL=ON -DGGML_METAL_EMBED_LIBRARY=ON
        -DBUILD_SHARED_LIBS=OFF -DGGML_BACKEND_DL=OFF -DGGML_CUDA=OFF -DGGML_VULKAN=OFF)
else
    flags+=('-DCMAKE_INSTALL_RPATH=$ORIGIN' -DBUILD_SHARED_LIBS=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_BACKEND_DL=ON)
    if [[ $backend == cuda* ]]; then
        arch='75-real;80-real;86-real;89-real;90-real;120a-real'
        toolkit=${CUDA13_ROOT:-/usr/local/cuda-13.3}
        if [[ $backend == cuda12* ]]; then
            toolkit=${CUDA12_ROOT:-/usr/local/cuda-12.9}
            flags+=(-DCMAKE_CUDA_FLAGS=-Wno-deprecated-gpu-targets)
            if [[ $backend == cuda12-volta ]]; then
                arch=70-real
                flags+=(-DGGML_CUDA_FORCE_CUBLAS=ON -DHOT_STEP_DISABLE_FA=ON)
            elif [[ $target == ace-server ]]; then
                arch="52-real;60-real;61-real;$arch"
            else
                arch="52-real;60-real;61-real;70-real;$arch"
            fi
        fi
        nvcc="$toolkit/bin/nvcc"
        "$nvcc" --version | grep -F "release ${backend:4:2}."
        [[ -f $toolkit/include/nvml.h ]] || { echo "Missing NVML headers: $toolkit" >&2; exit 1; }
        export CMAKE_CUDA_COMPILER_LAUNCHER=ccache
        flags+=(-DGGML_CUDA=ON -DGGML_VULKAN=OFF "-DCMAKE_CUDA_ARCHITECTURES=$arch"
            "-DCUDAToolkit_ROOT=$toolkit" "-DCMAKE_CUDA_COMPILER=$nvcc")
        targets+=(ggml-cuda)
    else
        flags+=(-DGGML_CUDA=OFF -DCMAKE_DISABLE_FIND_PACKAGE_CUDAToolkit=ON)
        if [[ $backend == vulkan ]]; then
            flags+=(-DGGML_VULKAN=ON)
            targets+=(ggml-vulkan)
        else
            flags+=(-DGGML_VULKAN=OFF)
        fi
    fi
fi
# Ubuntu 22.04 ships CMake 3.22, before --fresh. Do not reuse a different
# compiler, configuration, loader or source tree's CMake cache.
key=$(
    {
        printf '%s\n' "$commit" "$ggml" "${flags[@]}"
        cat "$root/scripts/build-recipe-runtime.sh"
        cmake --version
        c++ --version
        if [[ -n ${nvcc:-} ]]; then "$nvcc" --version; fi
    } | node -e "console.log(require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(0)).digest('hex').slice(0,16))"
)
if [[ -e $archive || -e $out/$base.json ]]; then
    # Only the Linux series resumes. Refuse partial, outdated or altered
    # outputs; never replace them or silently accept a different recipe.
    [[ $platform == linux-x64 ]] || { echo "Already staged: $base" >&2; exit 1; }
    node "$root/scripts/check-recipe-resume.mjs" "$archive" "$out/$base.json" "$target" "$commit" "$key"
    echo "Verified previous package: $base"
    exit 0
fi
build="$work/build-$backend-$key"
cmake -S "$src" -B "$build" -G Ninja "${flags[@]}"
if [[ $backend != metal ]]; then
    while read -r variant; do targets+=("$variant"); done < <(
        sed -n 's/^build \(ggml-cpu-[a-z0-9_]*\): phony.*/\1/p' "$build/build.ninja" | sort -u)
    [[ " ${targets[*]} " == *" ggml-cpu-x64 "* && " ${targets[*]} " == *" ggml-cpu-haswell "* ]]
fi
cmake --build "$build" --target "${targets[@]}" --parallel "$jobs"
stage=$(mktemp -d "$out/.$base.XXXXXXXX")
install -m 755 "$build/$target" "$stage/$target"
if [[ $backend == metal ]]; then
    otool -L "$stage/$target" | awk 'NR>1 && $1 !~ /^\/(System\/Library|usr\/lib)\// {print; bad=1} END {exit bad}'
    otool -l "$stage/$target" | awk '/cmd LC_RPATH/{r=1} r && /path / {if ($2 !~ /^@/) exit 1; r=0}'
    codesign --force --sign - "$stage/$target"
    codesign --verify --strict "$stage/$target"
else
    for library in "$build"/libggml.so* "$build"/libggml-base.so*; do
        install -m 755 "$library" "$stage/$(basename "$library")"
    done
    for module in "${targets[@]:1}"; do
        install -m 755 "$build/lib$module.so" "$stage/lib$module.so"
    done
    for file in "$stage"/*; do
        patchelf --set-rpath '$ORIGIN' "$file"
        [[ $(patchelf --print-rpath "$file") == '$ORIGIN' ]]
        if patchelf --print-needed "$file" | grep -F libnccl; then exit 1; fi
    done
fi
cp "$src/LICENSE" "$stage/LICENSE-engine.txt"
cp "$src/ggml/LICENSE" "$stage/LICENSE-ggml.txt"
if [[ $target == ace-server ]]; then cp "$checkout/LICENSE" "$stage/LICENSE-HOT-Step.txt"; fi
node - "$stage" "$target" "$commit" "$ggml" "$backend" "${arch:-}" <<'NODE'
const fs = require('node:fs'), crypto = require('node:crypto');
const [dir,runtime,commit,ggml,build,cuda_architectures] = process.argv.slice(2);
const info = {commit,ggml,build,runtime};
if (cuda_architectures) info.cuda_architectures = cuda_architectures;
fs.writeFileSync(dir+'/runtime.json',JSON.stringify(info,null,2)+'\n');
NODE
tar -czf "$archive" -C "$stage" .
node - "$stage" "$target" "$commit" "$archive" "$out/$base.json" "$key" <<'NODE'
const fs = require('node:fs'), crypto = require('node:crypto');
const [dir,marker,commit,archive,output,recipe_key] = process.argv.slice(2);
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const contents = Object.fromEntries(fs.readdirSync(dir).sort().map(name => [name,hash(dir+'/'+name)]));
fs.writeFileSync(output, JSON.stringify({archive,bytes:fs.statSync(archive).size,sha256:hash(archive),commit,marker,contents,recipe_key},null,2)+'\n',{flag:'wx'});
NODE
echo "Ready for compatibility checks: $archive"
