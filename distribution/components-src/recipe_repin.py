"""Refresh the ACE Music recipe runtime pins in memory."""

import re
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path, PurePosixPath, PureWindowsPath

from build_catalogue import file_destinations


PACKAGES = {
    "acpp": ("audio.cpp", "audiocpp_server", "ace_music", 3),
    "hotstep": ("hotstep", "ace-server", "flash", 3),
    "acemusic-cpp": ("acemusic-cpp", "am-server", "synth", 4),
}
REVISION = re.compile(r"[0-9a-f]{8}")
SHA256 = re.compile(r"[0-9a-f]{64}")
LINUX_LIBRARY = re.compile(r"\.so(?:\.\d+)*$")
GGML_BACKEND = re.compile(r"(?:lib)?ggml-(cuda|vulkan|metal)\.(?:dll|so(?:\.\d+)*|dylib)")
CUDA_DLL = re.compile(r"(?:cudart|cublas|cublaslt)64_(\d+)\.dll")
CUDA_SO = re.compile(r"lib(?:cudart|cublas|cublaslt)\.so(?:\.(\d+)(?:\.\d+)*)?")


def archive(package, revision, target):
    platform, _, backend = target.split("-", 2)
    root = "https://github.com/timoncool"
    if package == "acpp":
        release = f"{root}/audio.cpp/releases/download/server-{revision}"
        suffix = {
            "windows": f"win-{backend}-x64.zip",
            "linux": f"linux-{backend}-x64.tar.gz",
            "macos": "macos-arm64-metal.tar.gz",
        }[platform]
        name = f"audiocpp-server-{suffix}"
    else:
        release = f"{root}/YuE2-Studio/releases/download/music-runtime-{revision}"
        stem = package.removesuffix("-cpp")
        suffix = target.replace("x86_64", "x64").replace("aarch64", "arm64")
        extension = ".zip" if platform == "windows" else ".tar.gz"
        name = f"{stem}-server-{revision}-{suffix}{extension}"
    return name, f"{release}/{name}"


def validate_pin(pin, marker, name, target):
    if not isinstance(pin, dict):
        raise ValueError(f"{name}: expected an archive pin")
    size = pin.get("bytes")
    digest = pin.get("sha256")
    if type(size) is not int or size <= 0 or not isinstance(digest, str) or not SHA256.fullmatch(digest):
        raise ValueError(f"{name}: invalid bytes or sha256")
    pick = pin.get("pick")
    contents = pin.get("contents")
    if (not isinstance(pick, list) or marker not in pick
            or not all(isinstance(item, str) and item for item in pick)
            or not isinstance(contents, dict) or len(pick) != len(contents)
            or set(pick) != contents.keys()
            or not all(isinstance(value, str) and SHA256.fullmatch(value) for value in contents.values())):
        raise ValueError(f"{name}: invalid pick or contents for {marker}")
    platform, _, backend = target.split("-", 2)
    for item in pick:
        library = PureWindowsPath(item).name.lower()
        if ((library.endswith(".dll") and platform != "windows")
                or (LINUX_LIBRARY.search(library) and platform != "linux")
                or (library.endswith(".dylib") and platform != "macos")):
            raise ValueError(f"{name}: {item} conflicts with platform {platform}")
        if match := GGML_BACKEND.fullmatch(library):
            required_backend = match[1]
        elif match := CUDA_DLL.fullmatch(library) or CUDA_SO.fullmatch(library):
            required_backend = "cuda" + (match[1] or "")
        elif library in ("vulkan-1.dll", "libvulkan.so", "libvulkan.so.1"):
            required_backend = "vulkan"
        else:
            continue
        if required_backend == "cuda" and backend.startswith("cuda"):
            continue
        if backend.partition("-")[0] != required_backend:
            raise ValueError(f"{name}: {item} conflicts with backend {backend}")


def repin(data: dict, revisions: dict[str, str], directory: Path, inventory: Callable) -> dict:
    if revisions.keys() != PACKAGES.keys():
        raise ValueError(f"expected revisions for {sorted(PACKAGES)}")
    for package, revision in revisions.items():
        if not isinstance(revision, str) or not REVISION.fullmatch(revision):
            raise ValueError(f"{package}: expected eight lowercase hexadecimal digits")

    result = deepcopy(data)
    files = result["files"]
    qualified_ids = {key.partition("@")[0] for key in files if "@" in key}
    replacements = {}
    archive_targets = {}
    aliases = {}
    for package, (engine, executable, route, count) in PACKAGES.items():
        revision = revisions[package]
        backends = ["cpu", "cuda12", "cuda13", "vulkan"]
        if package == "hotstep":
            backends.append("cuda12-volta")
        targets = [f"{platform}-x86_64-{backend}"
                   for platform in ("windows", "linux") for backend in backends]
        targets.append("macos-aarch64-metal")

        prefix = f"recipe-{package}-"
        ids = {key for key, entry in files.items()
               if key.startswith(prefix) and entry.get("kind") == "runtime"}
        old_revisions = {key.removeprefix(prefix).partition("-")[0] for key in ids}
        if len(old_revisions) != 1:
            raise ValueError(f"{package}: expected one runtime revision, got {sorted(old_revisions)}")
        old = old_revisions.pop()
        current = {target: f"{prefix}{old}-{target}" for target in targets}
        if not REVISION.fullmatch(old):
            raise ValueError(f"{package}: invalid runtime revision {old!r}")
        if ids != set(current.values()):
            raise ValueError(f"{package}: incorrect runtime ids: {sorted(ids ^ set(current.values()))}")

        for target, file_id in current.items():
            entry = files[file_id]
            new_id = f"{prefix}{revision}-{target}"
            if (file_id != new_id and new_id in files) or new_id in qualified_ids:
                raise ValueError(f"{new_id}: file id already in use")
            platform, _, backend = target.split("-", 2)
            marker = executable + (".exe" if platform == "windows" else "")
            if entry.get("unzip_into") != file_id or entry.get("marker") != marker:
                raise ValueError(f"{file_id}: invalid unzip_into or marker")
            if (entry.get("path"), entry.get("url")) != archive(package, old, target):
                raise ValueError(f"{file_id}: inconsistent archive path or URL")
            validate_pin(entry, marker, file_id, target)
            label = entry.get("label")
            if not isinstance(label, str) or old not in label.split():
                raise ValueError(f"{file_id}: missing revision in label")
            entry["label"] = re.sub(rf"(?<!\S){old}(?!\S)", revision, label, count=1)
            entry["path"], entry["url"] = archive(package, revision, target)
            entry["unzip_into"] = new_id
            replacements[file_id] = new_id
            archive_targets[file_id] = target
            if package == "acpp":
                folder = "audiocpp" if backend == "cuda13" else f"audiocpp-{backend}"
                aliases.setdefault(platform, {})[folder] = file_id

        profiles = result["sets"].get(engine)
        if not isinstance(profiles, list):
            raise ValueError(f"{engine}: missing profiles")
        recipes = [recipe for profile in profiles
                   if isinstance(recipe := profile.get("recipe"), dict)
                   and recipe.get("family") == "ace_music" and recipe.get("route") == route]
        if len(recipes) != count:
            raise ValueError(f"{engine}: expected {count} ACE Music profiles")
        expected = {target: [file_id] for target, file_id in current.items()}
        for recipe in recipes:
            if recipe.get("runtimes") != expected:
                raise ValueError(f"{engine}: inconsistent runtime targets or ids")
            for target, refs in recipe["runtimes"].items():
                refs[0] = replacements[current[target]]
        if package == "hotstep":
            classic = [recipe for recipe in recipes if "classic_server_revision" in recipe]
            if len(classic) != 1 or classic[0]["classic_server_revision"] != old:
                raise ValueError("hotstep: expected one matching classic_server_revision")
            classic[0]["classic_server_revision"] = revision

    if result.get("audio_tool_servers") != aliases:
        raise ValueError("inconsistent audio_tool_servers aliases")
    for folders in result["audio_tool_servers"].values():
        for folder, file_id in folders.items():
            folders[folder] = replacements[file_id]

    other_files = {key: entry for key, entry in files.items() if key not in replacements}
    for file_id, target in archive_targets.items():
        platform = target.partition("-")[0]
        path_type = PureWindowsPath if platform == "windows" else PurePosixPath
        destinations = list(file_destinations(files[file_id], path_type))
        for other_id, other in other_files.items():
            if other.get("path") == files[file_id]["path"]:
                raise ValueError(f"{other_id}: archive path already in use")
            if other_id.partition("@")[2] not in ("", platform):
                continue
            for field, foreign in file_destinations(other, path_type):
                # Generated paths are lowercase. Fold the entire foreign destination,
                # including the runtime folder appended by file_destinations.
                if platform == "macos":
                    foreign = PurePosixPath(str(foreign).casefold())
                if ".." in foreign.parts:
                    raise ValueError(f"{other_id}: unsafe parent component in {field}")
                for _, current in destinations:
                    if current == foreign or current in foreign.parents or foreign in current.parents:
                        raise ValueError(f"{file_id} and {other_id}: destinations overlap on {platform}")

    archive_digests = {}
    payloads = {}
    for file_id, target in archive_targets.items():
        entry = files[file_id]
        pin = inventory(directory / entry["path"], entry["marker"], entry["pick"].copy())
        validate_pin(pin, entry["marker"], entry["path"], target)
        previous = archive_digests.setdefault(pin["sha256"], entry["path"])
        if previous != entry["path"]:
            raise ValueError(f"{previous} and {entry['path']}: identical archive sha256")
        # Repacking the same files with different timestamps changes the archive hash.
        payload = frozenset(pin["contents"].items())
        previous = payloads.setdefault(payload, entry["path"])
        if previous != entry["path"]:
            raise ValueError(f"{previous} and {entry['path']}: identical payload")
        for field in ("bytes", "sha256", "pick", "contents"):
            entry[field] = deepcopy(pin[field])
    result["files"] = {replacements.get(key, key): entry for key, entry in files.items()}
    return result
