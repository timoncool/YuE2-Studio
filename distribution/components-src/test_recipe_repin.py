import json
import unittest
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from unittest.mock import Mock, call

from recipe_repin import LINUX_LIBRARY, repin


DIRECTORY = Path("local-archives")
REVISIONS = {"acpp": "0123abcd", "hotstep": "4567cdef", "acemusic-cpp": "89ab1234"}
WINDOWS_CPU = "windows-x86_64-cpu"
LINUX_CPU = "linux-x86_64-cpu"
VOLTA = "linux-x86_64-cuda12-volta"


def fake_inventory(path, marker, required):
    pick = [*required, "extra.txt"]
    return {
        "bytes": 1000 + len(path.name),
        "sha256": sha256(path.name.encode()).hexdigest(),
        "pick": pick,
        "contents": {name: sha256(f"{path.name}/{name}".encode()).hexdigest() for name in pick},
    }


class RecipeRepinTest(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name("ace-music.json").read_bytes())
        self.audio = self.data["sets"]["audio.cpp"][0]["recipe"]["runtimes"]
        self.hot = self.data["sets"]["hotstep"][0]["recipe"]["runtimes"]
        self.classic = next(profile["recipe"] for profile in self.data["sets"]["hotstep"]
                            if "classic_server_revision" in profile["recipe"])
        self.cpu_id = self.audio[WINDOWS_CPU][0]
        self.cpu = self.data["files"][self.cpu_id]

    def test_all_archives_and_references(self):
        self.data["sets"]["audio.cpp"].append({"id": "other", "roles": {}, "label": self.cpu_id})
        self.data["sets"]["other"] = [{"recipe": {"runtimes": {"other": [self.cpu_id]}}}]
        self.cpu["custom"] = self.cpu["label"]
        original = deepcopy(self.data)
        expected = deepcopy(self.data)
        calls = []
        aliases = {"windows": {}, "linux": {}, "macos": {}}
        classic_count = 0
        for engine, package, executable, count in (
            ("audio.cpp", "acpp", "audiocpp_server", 3),
            ("hotstep", "hotstep", "ace-server", 3),
            ("acemusic-cpp", "acemusic-cpp", "am-server", 4),
        ):
            revision = REVISIONS[package]
            profiles = [profile["recipe"] for profile in expected["sets"][engine] if "recipe" in profile]
            self.assertEqual(len(profiles), count)
            targets = profiles[0]["runtimes"]
            self.assertEqual(len(targets), 11 if package == "hotstep" else 9)
            for target, (file_id,) in targets.items():
                platform, _, backend = target.split("-", 2)
                marker = executable + (".exe" if platform == "windows" else "")
                entry = expected["files"].pop(file_id)
                old = file_id.removeprefix(f"recipe-{package}-")[:8]
                new_id = f"recipe-{package}-{revision}-{target}"
                if engine == "audio.cpp":
                    name = {
                        "windows": f"audiocpp-server-win-{backend}-x64.zip",
                        "linux": f"audiocpp-server-linux-{backend}-x64.tar.gz",
                        "macos": "audiocpp-server-macos-arm64-metal.tar.gz",
                    }[platform]
                    release = f"audio.cpp/releases/download/server-{revision}"
                    folder = "audiocpp" if backend == "cuda13" else f"audiocpp-{backend}"
                    aliases[platform][folder] = new_id
                else:
                    suffix = {
                        "windows": f"windows-x64-{backend}.zip",
                        "linux": f"linux-x64-{backend}.tar.gz",
                        "macos": "macos-arm64-metal.tar.gz",
                    }[platform]
                    stem = "acemusic" if engine == "acemusic-cpp" else "hotstep"
                    name = f"{stem}-server-{revision}-{suffix}"
                    release = f"YuE2-Studio/releases/download/music-runtime-{revision}"
                calls.append(call(DIRECTORY / name, marker, entry["pick"]))
                entry.update(fake_inventory(DIRECTORY / name, marker, entry["pick"]))
                entry.update(label=entry["label"].replace(old, revision), unzip_into=new_id,
                             path=name, url=f"https://github.com/timoncool/{release}/{name}")
                expected["files"][new_id] = entry
                for recipe in profiles:
                    recipe["runtimes"][target] = [new_id]
            for recipe in profiles:
                if "classic_server_revision" in recipe:
                    classic_count += 1
                    recipe["classic_server_revision"] = REVISIONS["hotstep"]
        self.assertEqual(classic_count, 1)
        self.assertEqual(sum(map(len, aliases.values())), 9)
        expected["audio_tool_servers"] = aliases

        def injected(path, marker, required):
            return dict(fake_inventory(path, marker, required), label="wrong", url="wrong",
                        unzip_into="wrong", kind="model", marker="wrong", custom="wrong")

        inventory = Mock(side_effect=injected)
        result = repin(self.data, REVISIONS, DIRECTORY, inventory)
        self.assertEqual(inventory.call_count, 29)
        inventory.assert_has_calls(calls, any_order=True)
        self.assertEqual(self.data, original)
        self.assertEqual(result, expected)
        for key, entry in self.data["files"].items():
            if entry["kind"] == "model":
                self.assertIsNot(result["files"][key], entry)
                self.assertEqual(result["files"][key], entry)

    def test_same_revisions_refresh_inventory(self):
        first = repin(self.data, REVISIONS, DIRECTORY, fake_inventory)
        expected = deepcopy(first)
        for entry in expected["files"].values():
            if entry["kind"] == "runtime":
                entry["bytes"] += 1

        def refreshed(path, marker, required):
            pin = fake_inventory(path, marker, required[:-1])
            pin["bytes"] += 1
            return pin

        inventory = Mock(side_effect=refreshed)
        self.assertEqual(repin(first, REVISIONS, DIRECTORY, inventory), expected)
        self.assertEqual(inventory.call_count, 29)

    def test_last_archive_error_is_atomic(self):
        original = deepcopy(self.data)

        def failing(path, marker, required):
            pin = fake_inventory(path, marker, required)
            required.clear()
            if inventory.call_count == 29:
                raise OSError("last archive")
            return pin

        inventory = Mock(side_effect=failing)
        with self.assertRaisesRegex(OSError, "last archive"):
            repin(self.data, REVISIONS, DIRECTORY, inventory)
        self.assertEqual(inventory.call_count, 29)
        self.assertEqual(self.data, original)

    def assert_invalid_source(self, revisions=REVISIONS):
        original = deepcopy(self.data)
        inventory = Mock()
        with self.assertRaises(ValueError):
            repin(self.data, revisions, DIRECTORY, inventory)
        inventory.assert_not_called()
        self.assertEqual(self.data, original)

    def test_revision_contract(self):
        self.assert_invalid_source({"hotstep": "01234567", "acpp": "01234567"})
        self.assert_invalid_source(dict(REVISIONS, other="01234567"))
        for revision in ("", "0123456", "012345678", "1234567A", "1234567g", "12345678\n", 12345678):
            with self.subTest(revision=revision):
                self.assert_invalid_source(dict(REVISIONS, acpp=revision))

    def test_wrong_platform_package_or_backend(self):
        for refs in (self.audio[LINUX_CPU], self.hot[WINDOWS_CPU], self.audio["windows-x86_64-cuda12"]):
            with self.subTest(refs=refs):
                self.audio[WINDOWS_CPU] = refs
                self.assert_invalid_source()

    def test_missing_target(self):
        del self.hot[VOLTA]
        self.assert_invalid_source()

    def test_missing_id(self):
        del self.data["files"][self.cpu_id]
        self.assert_invalid_source()

    def test_missing_profile(self):
        self.data["sets"]["acemusic-cpp"].pop()
        self.assert_invalid_source()

    def test_collision(self):
        revision = REVISIONS["acpp"] if REVISIONS["acpp"] not in self.cpu_id else "fedcba98"
        self.data["files"][f"recipe-acpp-{revision}-{WINDOWS_CPU}"] = {"kind": "model"}
        self.assert_invalid_source(dict(REVISIONS, acpp=revision))

    def test_platform_qualified_id_collision(self):
        new_id = f"recipe-acpp-{REVISIONS['acpp']}-{WINDOWS_CPU}"
        for platform in ("windows", "linux", "macos"):
            with self.subTest(platform=platform):
                key = f"{new_id}@{platform}"
                self.data["files"][key] = {"kind": "model", "path": "models/other.gguf"}
                self.assert_invalid_source()
                del self.data["files"][key]

    def test_destination_collision(self):
        self.data["files"]["other"] = {"kind": "model", "path": self.cpu["path"]}
        self.assert_invalid_source()

    def test_windows_destination_collision(self):
        folder = f"recipe-acpp-{REVISIONS['acpp']}-{WINDOWS_CPU}".upper()
        for field, value in (("unzip_into", folder), ("path", self.cpu["path"].upper()),
                             ("path", f"RUNTIME\\{folder}")):
            with self.subTest(field=field, value=value):
                self.data["files"]["other@windows"] = {"kind": "runtime", field: value}
                self.assert_invalid_source()

    def test_archive_and_extraction_overlap(self):
        linux_folder = f"recipe-hotstep-{REVISIONS['hotstep']}-{LINUX_CPU}"
        windows_folder = f"recipe-acpp-{REVISIONS['acpp']}-{WINDOWS_CPU}"
        macos_folder = f"recipe-acemusic-cpp-{REVISIONS['acemusic-cpp']}-macos-aarch64-metal"
        for key, field, value in (
            ("other", "path", f"runtime/{linux_folder}/ace-server"),
            ("other@linux", "path", f"./runtime//{linux_folder}"),
            ("other@linux", "unzip_into", f"{linux_folder}/nested"),
            ("other@macos", "path", f"runtime/{macos_folder}/am-server"),
            ("other@macos", "path", "runtime"),
            ("other@windows", "path", f"Runtime\\{windows_folder.upper()}\\server.exe"),
            ("other@windows", "path", self.cpu["path"].upper() + "/nested"),
        ):
            with self.subTest(key=key, field=field, value=value):
                self.data["files"][key] = {"kind": "runtime" if field == "unzip_into" else "model",
                                           field: value}
                self.assert_invalid_source()
                del self.data["files"][key]

    def test_non_overlapping_destinations(self):
        folder = f"recipe-hotstep-{REVISIONS['hotstep']}-{LINUX_CPU}"
        self.data["files"]["other@linux"] = {"kind": "runtime", "unzip_into": folder + "-extra"}
        self.data["files"]["other@macos"] = {"kind": "model", "path": f"runtime/{folder}/ace-server"}
        result = repin(self.data, REVISIONS, DIRECTORY, fake_inventory)
        for key in ("other@linux", "other@macos"):
            self.assertEqual(result["files"][key], self.data["files"][key])

    def test_cuda12_archive_copied_under_volta_name(self):
        original = deepcopy(self.data)
        cuda = self.data["files"][self.hot["linux-x86_64-cuda12"][0]]
        volta = self.data["files"][self.hot[VOLTA][0]]
        self.assertEqual(set(cuda["pick"]), set(volta["pick"]))
        prefix = f"hotstep-server-{REVISIONS['hotstep']}-linux-x64-cuda12"

        def copied(path, marker, required):
            if path.name in (prefix + ".tar.gz", prefix + "-volta.tar.gz"):
                return cuda
            return fake_inventory(path, marker, required)

        with self.assertRaisesRegex(ValueError, "identical archive sha256"):
            repin(self.data, REVISIONS, DIRECTORY, copied)
        self.assertEqual(self.data, original)

    def test_linux_cpu_archive_under_macos_name(self):
        linux = self.data["files"][self.audio[LINUX_CPU][0]]
        macos = self.data["files"][self.audio["macos-aarch64-metal"][0]]
        superset = deepcopy(macos)
        for name in linux["pick"]:
            if LINUX_LIBRARY.search(name):
                superset["pick"].append(name)
                superset["contents"][name] = linux["contents"][name]
        self.assertLess(set(macos["pick"]), set(superset["pick"]))

        for scenario, archives in (
            ("strict superset", {macos["path"]: superset}),
            ("actual swap", {macos["path"]: linux, linux["path"]: macos}),
        ):
            with self.subTest(scenario=scenario):
                def swapped(path, marker, required):
                    if path.name in archives:
                        return archives[path.name]
                    return fake_inventory(path, marker, required)

                with self.assertRaisesRegex(ValueError, "conflicts with platform macos"):
                    repin(self.data, REVISIONS, DIRECTORY, swapped)

    def test_repacked_cuda_payload_does_not_make_a_volta_build(self):
        def repacked(path, marker, required):
            source = path.with_name(path.name.replace("cuda12-volta", "cuda12"))
            return dict(fake_inventory(source, marker, required),
                        sha256=sha256(path.name.encode()).hexdigest())

        with self.assertRaisesRegex(ValueError, "identical payload"):
            repin(self.data, REVISIONS, DIRECTORY, repacked)

    def test_only_target_routes_are_repinned(self):
        profiles = self.data["sets"]["audio.cpp"]
        other = deepcopy(profiles[0])
        other["id"] = "separate-profile"
        other["recipe"]["route"] = "other"
        profiles.append(other)
        result = repin(self.data, REVISIONS, DIRECTORY, fake_inventory)
        self.assertEqual(result["sets"]["audio.cpp"][-1], other)
        profiles.pop(0)
        self.assert_invalid_source()

    def test_macos_case_insensitive_destination(self):
        folder = f"recipe-acpp-{REVISIONS['acpp']}-macos-aarch64-metal"
        self.data["files"]["overlap@macos"] = {
            "kind": "model", "path": f"RUNTIME/{folder.upper()}/audiocpp_server",
        }
        self.assert_invalid_source()

    def test_foreign_shared_libraries(self):
        for target, library in ((WINDOWS_CPU, "libgomp.so.1.0"), (LINUX_CPU, "nested/OTHER.DLL"),
                                (LINUX_CPU, "libother.1.dylib"), ("macos-aarch64-metal", "libcpu.so")):
            with self.subTest(target=target, library=library):
                name = self.data["files"][self.audio[target][0]]["path"]

                def mixed(path, marker, required):
                    if path.name == name:
                        required.append(library)
                    return fake_inventory(path, marker, required)

                with self.assertRaisesRegex(ValueError, "conflicts with platform"):
                    repin(self.data, REVISIONS, DIRECTORY, mixed)

    def test_cuda_archive_under_cpu_name(self):
        original = deepcopy(self.data)
        cpu = self.data["files"][self.audio[LINUX_CPU][0]]
        cuda = self.data["files"][self.audio["linux-x86_64-cuda13"][0]]
        self.assertLess(set(cpu["pick"]), set(cuda["pick"]))

        def swapped(path, marker, required):
            if path.name == cpu["path"]:
                return cuda
            return fake_inventory(path, marker, required)

        with self.assertRaisesRegex(ValueError, "libggml-cuda.so"):
            repin(self.data, REVISIONS, DIRECTORY, swapped)
        self.assertEqual(self.data, original)

    def test_conflicting_backend_libraries(self):
        for target, library in (("windows-x86_64-vulkan", "GGML-CUDA.DLL"),
                                ("windows-x86_64-cuda13", "cudart64_12.dll"),
                                ("linux-x86_64-cuda12", "libggml-vulkan.so.0"),
                                ("linux-x86_64-cpu", "libcudart.so.13"),
                                ("macos-aarch64-metal", "libggml-cuda.dylib")):
            with self.subTest(target=target, library=library):
                name = self.data["files"][self.audio[target][0]]["path"]

                def mixed(path, marker, required):
                    if path.name == name:
                        required.append(library)
                    return fake_inventory(path, marker, required)

                with self.assertRaisesRegex(ValueError, "conflicts with backend"):
                    repin(self.data, REVISIONS, DIRECTORY, mixed)

    def test_additional_libraries_and_notices_allowed(self):
        def extended(path, marker, required):
            if path.name == self.cpu["path"]:
                required.extend(["ggml-cpu-new.dll", "CUDA-LICENSE.txt"])
            return fake_inventory(path, marker, required)

        result = repin(self.data, REVISIONS, DIRECTORY, extended)
        cpu_id = result["audio_tool_servers"]["windows"]["audiocpp-cpu"]
        self.assertIn("ggml-cpu-new.dll", result["files"][cpu_id]["contents"])
        self.assertIn("CUDA-LICENSE.txt", result["files"][cpu_id]["contents"])

    def test_mixed_revisions(self):
        old = self.cpu_id.split("-")[2]
        revision = "aaaaaaaa" if old != "aaaaaaaa" else "bbbbbbbb"
        self.data["files"][self.cpu_id.replace(old, revision)] = self.data["files"].pop(self.cpu_id)
        self.assert_invalid_source()

    def test_classic_revision(self):
        self.classic["classic_server_revision"] = "invalid"
        self.assert_invalid_source()
        del self.classic["classic_server_revision"]
        self.assert_invalid_source()

    def test_alias_coverage_and_backend(self):
        aliases = self.data["audio_tool_servers"]["windows"]
        aliases["audiocpp"] = aliases["audiocpp-cpu"]
        self.assert_invalid_source()
        del aliases["audiocpp"]
        self.assert_invalid_source()

    def test_invalid_runtime(self):
        for field, value in (("kind", "model"), ("marker", "audiocpp_server"),
                             ("unzip_into", "foreign"), ("sha256", ""), ("pick", [])):
            with self.subTest(field=field):
                original = self.cpu[field]
                self.cpu[field] = value
                self.assert_invalid_source()
                self.cpu[field] = original

    def test_invalid_inventory(self):
        original = deepcopy(self.data)
        for field, value in (("bytes", 0), ("bytes", True), ("sha256", ""), ("sha256", "F" * 64),
                             ("pick", []), ("contents", {}), ("contents", {"bad": ""})):
            with self.subTest(field=field):
                def invalid(path, marker, required):
                    return {**fake_inventory(path, marker, required), field: value}

                with self.assertRaises(ValueError):
                    repin(self.data, REVISIONS, DIRECTORY, invalid)
                self.assertEqual(self.data, original)

        def missing_marker(path, marker, required):
            return fake_inventory(path, marker, [])

        with self.assertRaises(ValueError):
            repin(self.data, REVISIONS, DIRECTORY, missing_marker)
