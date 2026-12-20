#!/bin/bash
# The Linux x86-64 .deb and AppImage, built on this machine in an Ubuntu 22.04 container (glibc 2.35, so they run there and on anything newer; Docker under WSL on
# Windows) from the committed HEAD. Only the .dmg is built on GitHub (release-unix.yml): there is no Mac here.
#   scripts/build-linux-docker.sh <output folder> [cache folder] [studio|flash]
# The cache keeps Rust, Node, the cargo target and the engine build between runs.
set -euo pipefail

if [[ -v YUE_BUILD_JOBS && ! $YUE_BUILD_JOBS =~ ^[1-9][0-9]*$ ]]; then
  echo 'YUE_BUILD_JOBS must be a positive integer' >&2
  exit 2
fi

if [ "${1:-}" = "--inside" ]; then
  if [[ -v YUE_BUILD_JOBS ]]; then
    export CARGO_BUILD_JOBS="$YUE_BUILD_JOBS" CMAKE_BUILD_PARALLEL_LEVEL="$YUE_BUILD_JOBS"
  fi
  export DEBIAN_FRONTEND=noninteractive APPIMAGE_EXTRACT_AND_RUN=1 RUSTUP_TOOLCHAIN=stable CARGO_TERM_COLOR=never
  export CARGO_HOME=/cache/cargo RUSTUP_HOME=/cache/rustup npm_config_cache=/cache/npm PATH=/cache/cargo/bin:/cache/node/bin:$PATH
  export CCACHE_DIR=/cache/ccache CCACHE_MAXSIZE=20G
  echo "[..] packages"
  apt-get update -q >/dev/null
  apt-get install -y -q --no-install-recommends ccache build-essential pkg-config cmake ninja-build nasm autoconf automake libtool \
    curl ca-certificates git unzip xz-utils libssl-dev libasound2-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
    librsvg2-dev patchelf file libfuse2 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav libvulkan-dev >/dev/null
  if [ ! -x /cache/node/bin/node ]; then
    echo "[..] node 22"
    v=$(curl -s https://nodejs.org/dist/latest-v22.x/ | grep -o 'node-v22[0-9.]*-linux-x64.tar.xz' | head -1)
    mkdir -p /cache/node && curl -sL "https://nodejs.org/dist/latest-v22.x/$v" | tar -xJ -C /cache/node --strip-components=1
  fi
  if [ ! -x /cache/cargo/bin/cargo ]; then
    echo "[..] rust stable"
    curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable >/dev/null
  fi
  # Ubuntu 22.04 has no glslc and older Vulkan headers than the engine's ggml wants: LunarG's SDK has both
  vulkan=1.4.363.0
  if [ ! -x /cache/vulkansdk-$vulkan/x86_64/bin/glslc ]; then
    echo "[..] Vulkan SDK $vulkan"
    mkdir -p /cache/vulkansdk-$vulkan
    curl -sSfL "https://sdk.lunarg.com/sdk/download/$vulkan/linux/vulkansdk-linux-x86_64-$vulkan.tar.xz" | tar -xJ -C /cache/vulkansdk-$vulkan --strip-components=1
  fi
  export VULKAN_SDK=/cache/vulkansdk-$vulkan/x86_64 PATH=/cache/vulkansdk-$vulkan/x86_64/bin:$PATH
  # the engine's CUDA 13 backend: nvcc, the runtime and cuBLAS from NVIDIA's Ubuntu 22.04 repository, the packages kept in the cache
  cuda=13-3
  echo "[..] CUDA $cuda"
  curl -sSfL -o /tmp/cuda-keyring.deb https://developer.download.nvidia.com/compute/cuda/repos/ubuntu2204/x86_64/cuda-keyring_1.1-1_all.deb
  dpkg -i /tmp/cuda-keyring.deb >/dev/null
  mkdir -p /cache/apt
  apt-get update -q >/dev/null
  apt-get install -y -q --no-install-recommends -o Dir::Cache::Archives=/cache/apt cuda-nvcc-$cuda cuda-cudart-dev-$cuda cuda-nvml-dev-$cuda libcublas-dev-$cuda >/dev/null
  # the CUDA 12 backend's toolkit beside it, from the same repository (the audio.cpp server's CUDA 12 build is 12.9 too)
  apt-get install -y -q --no-install-recommends -o Dir::Cache::Archives=/cache/apt cuda-nvcc-12-9 cuda-cudart-dev-12-9 cuda-nvml-dev-12-9 libcublas-dev-12-9 >/dev/null
  export PATH=/usr/local/cuda-13.3/bin:$PATH CUDA12_ROOT=/usr/local/cuda-12.9
  revision=$(git -c safe.directory=/src -C /src rev-parse HEAD)
  echo "[..] source $revision"
  rm -rf /cache/src && mkdir -p /cache/src
  git -c safe.directory=/src -C /src archive "$revision" | tar -x -C /cache/src
  cd /cache/src
  if [[ ${2:-studio} == flash ]]; then
    export YUE_ENGINE_BUILD_ROOT=/cache/flash
    for target in ace-server am-server; do
      for backend in cpu cuda13 cuda12 cuda12-volta vulkan; do
        if [[ $target == am-server && $backend == cuda12-volta ]]; then continue; fi
        bash scripts/build-recipe-runtime.sh "$target" "$backend" /out
      done
    done
    exit 0
  fi
  # An archive has no .git. Read history from the read-only mount at the
  # exact revision archived above, writing only inside the build tree.
  (cd /src && GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/src \
    node /cache/src/scripts/changelog.mjs --revision "$revision")
  export CARGO_TARGET_DIR=/cache/target
  ln -sfn /cache/target desktop/src-tauri/target
  echo "[..] build (log: build.log)"
  bash scripts/build-release-linux.sh > /out/build.log 2>&1 || { echo "[ERROR] build failed"; tail -40 /out/build.log; exit 1; }
  engine=desktop/src-tauri/resources/yue2-cpp/yue-server
  if ldd "$engine" | grep -i 'not found'; then echo "[ERROR] the engine misses libraries"; exit 1; fi
  # libcuda.so.1 comes with the display driver, which a build container has not got
  backend=desktop/src-tauri/resources/yue2-cpp/cuda13/libggml-cuda.so
  [ -f "$backend" ] || { echo "[ERROR] the engine was built without its CUDA backend"; exit 1; }
  if ldd "$backend" | grep -i 'not found' | grep -v 'libcuda.so'; then echo "[ERROR] the CUDA backend misses libraries"; exit 1; fi
  backend12=desktop/src-tauri/resources/yue2-cpp/cuda12/libggml-cuda.so
  [ -f "$backend12" ] || { echo "[ERROR] the engine was built without its CUDA 12 backend"; exit 1; }
  # the engine answers --help with its usage and a non-zero code
  "$engine" --help > /tmp/engine-help.txt 2>&1 || true
  grep -q 'Usage' /tmp/engine-help.txt || { echo "[ERROR] the engine does not start"; head -5 /tmp/engine-help.txt; exit 1; }
  midi=desktop/src-tauri/resources/music-midi/music-midi
  if ldd "$midi" | grep -i 'not found'; then echo "[ERROR] the MIDI transcriber misses libraries"; exit 1; fi
  caption=desktop/src-tauri/resources/music-midi/music-caption
  if ldd "$caption" | grep -i 'not found'; then echo "[ERROR] the captioner misses libraries"; exit 1; fi
  version="$(node -p "require('./desktop/src-tauri/tauri.conf.json').version")"
  product="$(node -p "require('./desktop/src-tauri/tauri.conf.json').productName")"
  # the cache may be shared with the other studios and keeps earlier versions: take this program's and this version's by full name
  deb="/cache/target/release/bundle/deb/${product}_${version}_amd64.deb"
  appimage="/cache/target/release/bundle/appimage/${product}_${version}_amd64.AppImage"
  [ -f "$deb" ] && [ -f "$appimage" ] || { echo "[ERROR] no ${product} ${version} package in the bundle folder"; ls -la /cache/target/release/bundle/deb /cache/target/release/bundle/appimage; exit 1; }
  # tauri-bundler names the package by heck::AsKebabCase(productName) and the menu entry and resource folder by productName
  package="$(node -p "process.argv[1].replace(/([a-z0-9])([A-Z])/g,'\$1 \$2').replace(/([A-Z]+)([A-Z][a-z])/g,'\$1 \$2').split(/[^A-Za-z0-9]+/).filter(Boolean).join('-').toLowerCase()" "$product")"
  found="$(dpkg-deb -f "$deb" Package)"
  [ "$found" = "$package" ] || { echo "[ERROR] $deb is the package $found, not $package"; exit 1; }
  listing="$(dpkg-deb -c "$deb")"
  grep -qF " usr/share/applications/${product}.desktop" <<< "$listing" || { echo "[ERROR] $deb has no ${product}.desktop"; exit 1; }
  grep -qF " usr/lib/${product}/resources/yue2-cpp/yue-server" <<< "$listing" || { echo "[ERROR] $deb carries no YuE2 engine"; exit 1; }
  rm -rf /tmp/appimage-check && mkdir -p /tmp/appimage-check
  # the .desktop at the image's root is a link into usr/share/applications: take the file it points to
  (cd /tmp/appimage-check && env -u APPIMAGE_EXTRACT_AND_RUN "$appimage" --appimage-extract 'usr/share/applications/*.desktop' >/dev/null)
  grep -qx "Name=${product}" /tmp/appimage-check/squashfs-root/usr/share/applications/*.desktop || { echo "[ERROR] $appimage is not ${product}"; exit 1; }
  echo "[OK] packages are ${product}: deb ${found}, AppImage $(basename /tmp/appimage-check/squashfs-root/usr/share/applications/*.desktop)"
  cp "$deb" "/out/YuE2-Studio-${version}-linux-amd64.deb"
  cp "$appimage" "/out/YuE2-Studio-${version}-linux-x86_64.AppImage"
  ls -la /out/*.deb /out/*.AppImage
  echo "[OK] YuE2-Studio ${version} for Linux"
  exit 0
fi

out="${1:?output folder}"
cache="${2:-$HOME/yue2-linux2204-cache}"
repo="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$out" "$cache"
cp "$repo/scripts/build-linux-docker.sh" "$out/.build-linux-docker.sh"
case ${3:-studio} in studio|flash) ;; *) echo 'Expected studio or flash' >&2; exit 2 ;; esac
docker_env=()
if [[ -v YUE_BUILD_JOBS ]]; then
  docker_env=(-e "YUE_BUILD_JOBS=$YUE_BUILD_JOBS")
fi
docker run --rm "${docker_env[@]}" -v "$repo:/src:ro" -v "$(cd "$out" && pwd):/out" -v "$cache:/cache" ubuntu:22.04 bash /out/.build-linux-docker.sh --inside "${3:-studio}"
