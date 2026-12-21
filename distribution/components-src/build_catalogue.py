"""Build the component catalogue from the source tables in this folder.

The tables are the reviewed data; this script assembles them and holds every entry to the
full rules (the studio itself only leaves out what it cannot use). Publishing (signature,
sequence, address checks) is publish-components.ps1.

  build_catalogue.py <output>   # the shipped catalogue is written only by the publisher
"""
import json
import re
import sys
from copy import deepcopy
from pathlib import Path, PurePosixPath, PureWindowsPath
from urllib.parse import unquote, urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PRODUCT = "yue2-studio"
KINDS = {"model", "runtime"}
LANGUAGES = ("en", "ru", "zh", "ja", "ko", "pt", "hu", "de", "sl")
# A file that differs by platform is listed as <id>@<platform>, the names Rust's std::env::consts::OS gives.
PLATFORMS = ("windows", "linux", "macos")
ROLES = {
    "acestep-cpp": {"dit", "lm", "text_encoder", "vae"},
    "minimaxmusic-cpp": {"lm", "depth", "cond", "dit", "vae"},
    "yue2-cpp": {"backbone", "vae", "transcriber", "transcriber-base", "companion"},
    # the audio.cpp model families: a set is a family, its roles are the files by name inside its folder
    "audio.cpp": set(),
    # HOT-Step: a set per profile, its roles the files by path inside HOT-Step's folder
    "hotstep": set(),
    "acemusic-cpp": {"lm", "dit", "decoder"},
    "recipe-v1": set(),
}
MOVING = re.compile(r"/(resolve|raw|blob)/(main|master)/")
WINDOWS_DEVICE = re.compile(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])", re.IGNORECASE)
FLASH_TOOLS = {
    f"flash-tools-v1-{platform}-x86_64-{cuda}": platform
    for platform in ("windows", "linux")
    for cuda in ("cuda12", "cuda13")
}
FLASH_MODELS = {
    "yue2-semantic-tokenizer": "models/yue2-tok-f16.gguf",
    "flash-token-head-f16": "models/flash-training/flash-token-head-f16.gguf",
    "flash-training-license": "models/flash-training/LICENSE",
    "flash-training-notice": "models/flash-training/NOTICE",
    "flash-latent-encoder-ms2-f16": "models/flash-training/flash-latent-encoder-ms2-f16.gguf",
    "flash-ms2-encoder-notice": "models/flash-training/flash-ms2-encoder-NOTICE",
}


def fail(message):
    sys.exit(f"[ERROR] {message}")


FLASH_ARCHIVE_PATHS = {
    "github.com": r"/[^/]+/[^/]+/(?:releases/download/[^/]+/[^/]+|raw/[0-9a-fA-F]{40}/.+)",
    "raw.githubusercontent.com": r"/[^/]+/[^/]+/[0-9a-fA-F]{40}/.+",
    "huggingface.co": r"/(?:(?:datasets|spaces)/)?[^/]+/[^/]+/(?:resolve|raw)/[0-9a-fA-F]{40}/.+",
    "gitlab.com": r"/(?:[^/]+/)+[^/]+/-/archive/[0-9a-fA-F]{40}/[^/]+",
}


def flash_archive_source(file_id, url, suffix):
    if re.search(r"[\s\x00-\x1f\x7f-\x9f?#\\]|%(?![0-9a-fA-F]{2})|%(?:2[eEfF]|5[cC]|25)", url):
        fail(f"file {file_id}: invalid archive URL characters or escapes")
    try:
        address = urlsplit(url)
        remote = unquote(address.path, errors="strict")
    except ValueError as error:
        fail(f"file {file_id}: invalid archive URL: {error}")
    host = address.netloc.lower().removesuffix(":443")
    if host == "hf.co":
        host = "huggingface.co"
    pattern = FLASH_ARCHIVE_PATHS.get(host)
    if (address.scheme != "https" or not pattern or not re.fullmatch(pattern, remote)
            or not remote.endswith(suffix) or re.search(r"[\x00-\x1f\x7f-\x9f?#]", remote)
            or any(part in ("", ".", "..") for part in remote.split("/")[1:])):
        fail(f"file {file_id}: expected pinned HTTPS archive URL ending in {suffix}")
    return host, remote


def file_destinations(entry, path_type):
    if isinstance(entry.get("path"), str) and entry["path"]:
        yield "path", path_type(entry["path"])
    folder = entry.get("unzip_into")
    if entry["kind"] == "runtime" and isinstance(folder, str):
        yield "unzip_into", path_type("runtime") / folder


def validate_flash_tools(files):
    present = {key for key in files if re.match(r"flash-tools-v1(?![0-9])", key)}
    if not present:
        return
    if present != FLASH_TOOLS.keys():
        missing = sorted(FLASH_TOOLS.keys() - present)
        unexpected = sorted(present - FLASH_TOOLS.keys())
        fail(f"flash-tools-v1: missing {missing}, unexpected {unexpected}")

    for file_id in (*FLASH_TOOLS, *FLASH_MODELS):
        if file_id not in files:
            fail(f"flash-tools-v1: missing file {file_id}")
        entry = files[file_id]
        size = entry.get("bytes")
        if not isinstance(entry.get("label"), str):
            fail(f"file {file_id}: label must be a string")
        if type(size) is not int or not 0 < size < 2**64:
            fail(f"file {file_id}: bytes must be a positive unsigned 64-bit integer")
        if file_id in FLASH_MODELS and (entry["kind"] != "model" or entry.get("path") != FLASH_MODELS[file_id]):
            fail(f"file {file_id}: expected model at {FLASH_MODELS[file_id]}")

    urls = {}
    for file_id, platform in FLASH_TOOLS.items():
        entry = files[file_id]
        marker, suffix = ("music-train.exe", ".zip") if platform == "windows" else ("music-train", ".tar.gz")
        if entry["kind"] != "runtime" or entry.get("marker") != marker:
            fail(f"file {file_id}: expected runtime with marker {marker}")
        if "pick" in entry and entry["pick"] != []:
            fail(f"file {file_id}: pick must be absent or an empty array")
        folder = "flash-training-" + entry["sha256"][:12]
        if entry.get("unzip_into") != folder:
            fail(f"file {file_id}: unzip_into must be {folder}")
        path = entry.get("path")
        if (not isinstance(path, str) or not path.endswith(suffix)
                or any(char in path for char in ("\\", ":", "\0"))
                or any(not part or part.endswith((".", " ")) for part in path.split("/"))):
            fail(f"file {file_id}: expected safe relative archive path ending in {suffix}")
        if platform == "windows":
            for part in path.split("/"):
                if re.search(r'[\x00-\x1f<>"|?*]', part) or WINDOWS_DEVICE.fullmatch(part.partition(".")[0].rstrip(" ")):
                    fail(f"file {file_id}: invalid Windows archive path component {part!r}")
        for url in [entry["url"], *entry.get("mirrors", [])]:
            source = flash_archive_source(file_id, url, suffix)
            other = urls.setdefault(source, file_id)
            if other != file_id:
                fail(f"files {other} and {file_id} share an archive URL")
        path_type = PureWindowsPath if platform == "windows" else PurePosixPath
        destinations = list(file_destinations(entry, path_type))
        for other_id, other_entry in files.items():
            if other_id.partition("@")[2] not in ("", platform):
                continue
            for other_field, foreign in file_destinations(other_entry, path_type):
                if ".." in foreign.parts:
                    fail(f"file {other_id}: unsafe parent component in {other_field} on {platform}")
                for field, current in destinations:
                    if other_id == file_id and field == other_field:
                        continue
                    if current == foreign or current in foreign.parents or foreign in current.parents:
                        fail(f"files {file_id} ({field}) and {other_id} ({other_field}) overlap on {platform}")


def expand_flash_king(files, sets):
    prefix = "ace-music-flash-lm-king-"
    present = {key for key in files if key.startswith(prefix)}
    if not present:
        return
    sizes = {"Q4_K_M": 2194256608, "Q8_0": 2833527520, "BF16": 4119343648}
    expected = {
        prefix + f"{style}-{quant}".lower(): (style, quant)
        for style in ("Balance", "Diverse") for quant in sizes
    }
    if present != expected.keys():
        fail(f"Flash King: missing {sorted(expected.keys() - present)}, unexpected {sorted(present - expected.keys())}")

    source = ("https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/resolve/"
              "8a6eb3204b38ac4929d7508afd66509e77cbbcf0/")
    for file_id, (style, quant) in expected.items():
        entry = files[file_id]
        remote_quant = "bf16" if quant == "BF16" else quant
        filename = f"flash-lm-king-{style.lower()}-{remote_quant}.gguf"
        if (entry["kind"] != "model" or entry.get("label") != f"ACE Music V1 Flash · King {style} · {quant}"
                or entry["path"] != f"models/recipes/hotstep-flash/{filename}"
                or entry["url"] != source + filename
                or type(entry.get("bytes")) is not int or entry["bytes"] != sizes[quant]):
            fail(f"file {file_id}: expected King LM {filename} ({sizes[quant]} bytes)")
        destination = PureWindowsPath(entry["path"])
        for other_id, other in files.items():
            if other_id == file_id:
                continue
            if other["sha256"] == entry["sha256"] or PureWindowsPath(other["path"]) == destination:
                fail(f"files {file_id} and {other_id} share a King LM path or digest")

    def keep_control(key):
        return key not in ("adapter", "adapter_scale", "generate_score") and not key.startswith("abc_sampling_")

    profiles = {profile["id"]: profile for profile in sets.get("hotstep", [])}
    additions = []
    for file_id, (style, quant) in expected.items():
        variant = f"King {style} · {quant}"
        base_id = "hotstep-flash-" + quant.lower()
        base = profiles.get(base_id)
        if not base:
            fail(f"Flash King: missing base {base_id}")
        for role, suffix in (("lm", quant.lower()), ("dit", quant.lower()), ("decoder", "f16")):
            if base["roles"].get(role) != f"ace-music-flash-{role}-{suffix}":
                fail(f"set hotstep/{base_id}: incorrect {role} for Flash King")
        profile = deepcopy(base)
        profile["id"] = "hotstep-flash-king-" + file_id.removeprefix(prefix)
        profile["roles"]["lm"] = file_id
        profile["label"] = dict.fromkeys(LANGUAGES, f"ACE Music V1 Flash · HOT-Step-CPP · {variant}")
        recipe = profile["recipe"]
        recipe.update(variant=variant, recommended=False, abc=False, adapters=False)
        needs = [feature for feature in recipe.get("needs", []) if feature != "hot_flash_score_v1"]
        if "flash-no-abc-v1" not in needs:
            needs.append("flash-no-abc-v1")
        recipe["needs"] = needs
        for key in ("trainer", "adapter_format", "dit_adapter_format", "adapter_runtime",
                    "adapter_kinds", "hf_queries", "hot_flash_score_v1", "classic_server_revision",
                    "classic_lyrics_guidance"):
            recipe.pop(key, None)
        recipe["groups"].pop("abc", None)

        recipe["fields"] = [field for field in recipe["fields"] if keep_control(field["key"])]
        retained = {field["key"] for field in recipe["fields"]}
        for field in recipe["fields"]:
            if "when" in field and field["when"].get("adapter") == "":
                del field["when"]["adapter"]
                if not field["when"]:
                    del field["when"]
            if "default_when" in field and field["default_when"]["key"] not in retained:
                del field["default_when"]
        for preset in recipe["presets"]:
            preset["parameters"] = {key: value for key, value in preset["parameters"].items() if keep_control(key)}
        additions.append(profile)
    sets["hotstep"].extend(additions)


def main():
    published = ROOT / "docs" / "components" / "1" / "components.json"
    if len(sys.argv) != 2:
        fail("usage: build_catalogue.py <output>; use publish-components.ps1 to update the signed catalogue")
    target = Path(sys.argv[1])
    if target.resolve() in (published.resolve(), published.with_suffix(".json.sig").resolve()):
        fail("use publish-components.ps1 to update the signed catalogue")
    files = {}
    sets = {}
    voices = None
    engines = None
    for table in sorted(HERE.glob("*.json")):
        data = json.loads(table.read_text(encoding="utf-8"))
        if "engines" in data:
            if engines is not None:
                fail(f"{table.name}: the engine builds are defined twice")
            engines = data["engines"]
            if not isinstance(engines, list):
                fail(f"{table.name}: engines must be an array")
            for index, build in enumerate(engines):
                where = f"{table.name}: engines[{index}]"
                if not isinstance(build, dict):
                    fail(f"{where} must be an object")
                for field in ("engine", "platform", "revision", "directory", "archive", "url", "sha256", "executable"):
                    if not isinstance(build.get(field), str):
                        fail(f"{where}: {field} must be a string")
                size = build.get("bytes")
                if type(size) is not int or not 0 <= size < 2**64:
                    fail(f"{where}: bytes must be an unsigned 64-bit integer")
                if "broken_windows_adapter_paths" in build and not isinstance(build["broken_windows_adapter_paths"], bool):
                    fail(f"{where}: broken_windows_adapter_paths must be a boolean")
                required = build.get("required")
                if not isinstance(required, dict):
                    fail(f"{where}: required must be an object mapping paths to SHA-256 strings")
                if not build["url"].startswith("https://") or MOVING.search(build["url"]):
                    fail(f"{where}: the archive address is not a pinned HTTPS release")
                if not re.fullmatch(r"[0-9a-f]{64}", build["sha256"]):
                    fail(f"{where}: sha256 must be a lowercase SHA-256 string")
                for path, sha in required.items():
                    if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
                        fail(f"{where}: required[{path!r}] must be a lowercase SHA-256 string")
                if build["executable"] not in required:
                    fail(f"{where}: the executable is not among its required files")
        if "voices" in data:
            if voices is not None:
                fail(f"{table.name}: the RVC voices are defined twice")
            voices = data["voices"]
            if voices.get("schema_version") != 1 or not voices.get("voices"):
                fail(f"{table.name}: the RVC voices need schema_version 1 and at least one voice")
        for file_id, entry in data.get("files", {}).items():
            where = f"{table.name}: file {file_id}"
            if file_id in files:
                fail(f"{where} is defined twice")
            if not isinstance(entry, dict):
                fail(f"{where} must be an object")
            if not isinstance(entry.get("kind"), str) or entry["kind"] not in KINDS:
                fail(f"{where} has kind {entry.get('kind')!r}, not one of {sorted(KINDS)}")
            if not isinstance(entry.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]):
                fail(f"{where} has no SHA-256")
            mirrors = entry.get("mirrors", [])
            if not isinstance(mirrors, list):
                fail(f"{where}: mirrors must be an array of HTTPS URLs")
            for url in [entry.get("url"), *mirrors]:
                if not isinstance(url, str) or not url.startswith("https://"):
                    fail(f"{where}: {url} is not HTTPS")
                if file_id not in FLASH_TOOLS and MOVING.search(url):
                    fail(f"{where}: {url} follows a branch; pin a commit")
            files[file_id] = entry
        # Tools use the same release as the music recipes but keep their own
        # install records and the shared crate's per-backend library layout.
        for platform, builds in data.get("audio_tool_servers", {}).items():
            for folder, source in builds.items():
                server = data["files"][source]
                alias = f"audiocpp-{folder}@{platform}"
                if alias in files or server["kind"] != "runtime" or not server["path"].startswith("audiocpp-server-"):
                    fail(f"{table.name}: invalid audio.cpp tool server {alias}")
                files[alias] = dict(server, path="runtime/" + server["path"], unzip_into=folder)
    validate_flash_tools(files)
    for file_id in files:
        base, _, platform = file_id.partition("@")
        if platform and platform not in PLATFORMS:
            fail(f"file {file_id}: the platform is one of {PLATFORMS}")
        if platform and base in files:
            fail(f"file {file_id}: {base} exists for every platform as well")
    for platform in PLATFORMS:
        paths = {}
        for file_id, entry in files.items():
            if file_id.partition("@")[2] not in ("", platform):
                continue
            other = paths.setdefault(entry["path"], (file_id, entry["sha256"]))
            if other[1] != entry["sha256"]:
                fail(f"files {other[0]} and {file_id} land at {entry['path']} on {platform} with different contents")
    for table in sorted(HERE.glob("*.json")):
        for engine, engine_sets in json.loads(table.read_text(encoding="utf-8")).get("sets", {}).items():
            sets.setdefault(engine, []).extend(engine_sets)
    expand_flash_king(files, sets)
    for engine, engine_sets in sets.items():
        if engine not in ROLES:
            fail(f"sets for {engine}: the studio has no roles for this engine")
        ids = [model_set["id"] for model_set in engine_sets]
        if len(ids) != len(set(ids)):
            fail(f"sets for {engine}: an id is used twice in {ids}")
        for model_set in engine_sets:
            where = f"set {engine}/{model_set['id']}"
            missing = ROLES[engine] - model_set["roles"].keys()
            if missing:
                fail(f"{where} has no {sorted(missing)}")
            for role, file_id in model_set["roles"].items():
                if file_id not in files:
                    fail(f"{where} role {role} names unknown file {file_id}")
            label = model_set.get("label")
            if not isinstance(label, dict):
                fail(f"{where}: label must be an object")
            for language in LANGUAGES:
                name = label.get(language)
                if not isinstance(name, str) or not name.strip():
                    fail(f"{where}: label.{language} must be a non-empty string")
    previous = json.loads(published.read_text(encoding="utf-8")) if published.exists() else {"sequence": 0}
    catalogue = {"product": PRODUCT, "sequence": previous["sequence"], "published": previous.get("published", ""),
                 "files": files, "sets": sets}
    if engines is not None:
        catalogue["engines"] = engines
    if voices is not None:
        catalogue["voices"] = voices
    adapters = ROOT / "config" / "adapter-catalog.json"
    if adapters.is_file():
        catalogue["adapter_catalog"] = json.loads(adapters.read_text(encoding="utf-8"))
    community = ROOT / "config" / "community-models.json"
    if community.is_file():
        catalogue["community_models"] = json.loads(community.read_text(encoding="utf-8"))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(catalogue, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"[OK] {len(files)} files, {sum(len(s) for s in sets.values())} sets -> {target}")


if __name__ == "__main__":
    main()
