import json
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch

from build_catalogue import LANGUAGES
from flash_controls import apply_controls


def repin(data, revisions):
    replacements = {}
    for engine, revision in revisions.items():
        for profile in data["sets"][engine]:
            for target, refs in profile["recipe"]["runtimes"].items():
                old, = refs
                prefix = old.removesuffix("-" + target).rsplit("-", 1)[0]
                refs[0] = f"{prefix}-{revision}-{target}"
                replacements[old] = refs[0]
    files = data["files"]
    for old, ref in replacements.items():
        files[ref] = dict(files.pop(old), unzip_into=ref)
    return len(replacements)


class FlashControlsTest(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name("ace-music.json").read_bytes())
        self.sets = self.data["sets"]
        self.files = self.data["files"]
        for engine, route, count in (
            ("audio.cpp", "ace_music", 3), ("hotstep", "flash", 3), ("acemusic-cpp", "synth", 4),
        ):
            recipes = [profile["recipe"] for profile in self.sets[engine]]
            targets = [
                recipe for recipe in recipes if recipe["family"] == "ace_music" and recipe["route"] == route
            ]
            self.assertEqual(len(targets), count)
            for recipe in targets:
                recipe.pop("auto_duration_control", None)
                recipe.pop("duration_mode_control", None)
                if engine == "audio.cpp":
                    recipe.pop("acpp_flash_score_v1", None)
                elif engine == "hotstep":
                    recipe.pop("hot_flash_score_v1", None)
                    recipe.pop("hissyfilter_control", None)
        revisions = {"audio.cpp": "1234abcd", "hotstep": "6789abcd", "acemusic-cpp": "fedcba98"}
        self.assertEqual(repin(self.data, revisions), 29)

    def check_translation(self, translations, russian):
        self.assertEqual(set(translations), set(LANGUAGES))
        self.assertEqual(translations["ru"], russian)
        for text in translations.values():
            self.assertIsInstance(text, str)
            self.assertTrue(text.strip())

    def test_only_ten_recipes_change(self):
        foreign = deepcopy(self.sets["audio.cpp"][0])
        foreign["id"] = "other-family"
        foreign["recipe"]["family"] = "other"
        self.sets["audio.cpp"].append(foreign)
        self.sets["other-engine"] = deepcopy(self.sets["hotstep"])
        original = deepcopy(self.data)
        result = apply_controls(self.data)
        self.assertEqual(self.data, original)
        self.assertEqual(apply_controls(result), result)
        self.assertIsNot(result["files"], self.files)
        self.assertIsNot(result["sets"]["other-engine"][0]["recipe"], self.sets["other-engine"][0]["recipe"])

        for engine, count in (("audio.cpp", 3), ("hotstep", 3), ("acemusic-cpp", 4)):
            for index in range(count):
                recipe = result["sets"][engine][index]["recipe"]
                with self.subTest(profile=self.sets[engine][index]["id"]):
                    auto = recipe.pop("auto_duration_control")
                    self.check_translation(auto.pop("label"), "Автоматическая длительность")
                    self.check_translation(auto.pop("hint"), "Модель решает, когда закончить песню.")
                    self.assertIs(auto["default"], False)
                    self.assertEqual(auto, {"key": "auto_duration", "type": "boolean", "default": False})
                    mode = recipe.pop("duration_mode_control")
                    self.check_translation(mode.pop("label"), "Режим длительности")
                    self.assertIs(mode["when"]["auto_duration"], False)
                    self.assertEqual(mode, {
                        "key": "duration_mode", "type": "select", "options": ["target", "limit"],
                        "default": "target", "when": {"auto_duration": False},
                    })
                    if engine == "audio.cpp":
                        self.assertIs(recipe.pop("acpp_flash_score_v1"), True)
                        self.assertIs(recipe["abc"], False)
                        self.assertIn("generate_score", [field["key"] for field in recipe["fields"]])
                    elif engine == "hotstep":
                        self.assertIs(recipe.pop("hot_flash_score_v1"), True)
                        slider = recipe.pop("hissyfilter_control")
                        self.assertEqual(slider["label"]["en"], "Hissyfilter")
                        self.check_translation(slider.pop("label"), "Подавление шипения")
                        self.assertEqual(slider, {
                            "key": "hissy_strength", "type": "number", "control": "slider",
                            "default": 0, "min": 0, "max": 1.5, "step": 0.05,
                        })
        self.assertEqual(result, original)

    def test_invalid_revision_even_with_consistent_references(self):
        for engine, revision in (
            ("audio.cpp", "a6aca20a"), ("audio.cpp", "ae9df7c0"),
            ("hotstep", "d8a79c3e"), ("acemusic-cpp", "8f5717dc"),
            ("acemusic-cpp", "FEDCBA98"), ("acemusic-cpp", "fedcba980"), ("acemusic-cpp", "fedcba9"),
        ):
            with self.subTest(engine=engine, revision=revision):
                data = deepcopy(self.data)
                repin(data, {engine: revision})
                with self.assertRaises(ValueError):
                    apply_controls(data)

    def test_single_bad_ref_with_matching_file(self):
        target = "linux-x86_64-vulkan"
        refs = self.sets["acemusic-cpp"][-1]["recipe"]["runtimes"][target]
        entry = self.files[refs[0]]
        for ref in (
            f"recipe-acemusic-cpp-8f5717dc-{target}",
            f"recipe-acemusic-cpp-abcdef01-{target}",
            f"recipe-acpp-fedcba98-{target}",
            "recipe-acemusic-cpp-fedcba98-windows-x86_64-vulkan",
        ):
            with self.subTest(ref=ref):
                refs[0] = ref
                self.files[ref] = dict(entry, unzip_into=ref)
                before = deepcopy(self.data)
                with self.assertRaises(ValueError):
                    apply_controls(self.data)
                self.assertEqual(self.data, before)

    def test_exact_runtime_matrix(self):
        recipe = self.sets["hotstep"][1]["recipe"]
        runtimes = recipe["runtimes"]
        target = "windows-x86_64-cuda12-volta"
        for refs in ([], runtimes[target] * 2, runtimes[target][0]):
            with self.subTest(refs=refs):
                recipe["runtimes"] = {**runtimes, target: refs}
                with self.assertRaises(ValueError):
                    apply_controls(self.data)
        recipe["runtimes"] = runtimes
        missing = runtimes.pop(target)
        with self.assertRaises(ValueError):
            apply_controls(self.data)
        runtimes[target] = missing
        self.sets["audio.cpp"][0]["recipe"]["runtimes"][target] = missing
        with self.assertRaises(ValueError):
            apply_controls(self.data)

    def test_runtime_file_required(self):
        ref, = self.sets["audio.cpp"][0]["recipe"]["runtimes"]["macos-aarch64-metal"]
        entry = self.files.pop(ref)
        with self.assertRaises(ValueError):
            apply_controls(self.data)
        for change in ({"kind": "model"}, {"unzip_into": "another-directory"}):
            with self.subTest(change=change):
                self.files[ref] = dict(entry, **change)
                with self.assertRaises(ValueError):
                    apply_controls(self.data)

    def test_incomplete_profiles_and_invalid_duration(self):
        profiles = self.sets["hotstep"]
        for change in ({"route": "other"}, {"min_seconds": 0}, {"default_seconds": 90}, {"max_seconds": 601}):
            with self.subTest(change=change):
                recipe = profiles[0]["recipe"]
                profiles[0]["recipe"] = dict(recipe, **change)
                with self.assertRaises(ValueError):
                    apply_controls(self.data)
                profiles[0]["recipe"] = recipe
        profiles.pop()
        with self.assertRaises(ValueError):
            apply_controls(self.data)

    def test_field_collisions(self):
        for engine in ("audio.cpp", "hotstep", "acemusic-cpp"):
            profile = self.sets[engine][0]
            field = profile["recipe"]["fields"][0]
            roles = profile["roles"]
            file_id = next(iter(roles.values()))
            reserved_names = (
                "auto_duration", "duration_mode", "natural_duration", "target_duration_sec",
                "max_duration_sec", "duration_seconds", "hissy_strength",
            )
            if engine == "audio.cpp":
                reserved_names += ("abc", "abc_file")
            for reserved in reserved_names:
                for name in ("key", "wire"):
                    with self.subTest(engine=engine, name=name, reserved=reserved):
                        with patch.dict(field, {name: reserved}), self.assertRaises(ValueError):
                            apply_controls(self.data)
                with self.subTest(engine=engine, name="roles", reserved=reserved):
                    with patch.dict(roles, {reserved: file_id}), self.assertRaises(ValueError):
                        apply_controls(self.data)

    def test_reserved_names_in_role_values_are_not_collisions(self):
        for engine in ("audio.cpp", "hotstep", "acemusic-cpp"):
            roles = self.sets[engine][0]["roles"]
            roles[next(iter(roles))] = "duration_seconds"
        result = apply_controls(self.data)
        for engine in ("audio.cpp", "hotstep", "acemusic-cpp"):
            self.assertEqual(result["sets"][engine][0]["roles"], self.sets[engine][0]["roles"])
        self.assertEqual(apply_controls(result), result)

    def test_prepared_catalogue_after_json_roundtrip(self):
        prepared = apply_controls(self.data)
        encoded = json.dumps(prepared, ensure_ascii=False).encode("utf-8")
        restored = json.loads(encoded)
        result = apply_controls(restored)
        self.assertEqual(restored, prepared)
        self.assertEqual(result, prepared)
        self.assertIsNot(result["sets"]["hotstep"][0]["recipe"], restored["sets"]["hotstep"][0]["recipe"])

        with patch.object(Path, "read_bytes", return_value=encoded):
            from_prepared = FlashControlsTest()
            from_prepared.setUp()
        self.assertEqual(from_prepared.data, self.data)

    def test_audio_cpp_requires_explicit_abc_false(self):
        recipe = self.sets["audio.cpp"][-1]["recipe"]
        del recipe["abc"]
        with self.assertRaises(ValueError):
            apply_controls(self.data)
        for value in (True, 0, 1, "false", None):
            with self.subTest(value=value):
                recipe["abc"] = value
                with self.assertRaises(ValueError):
                    apply_controls(self.data)

    def test_acpp_score_flag_requires_true_and_audio_cpp(self):
        prepared = apply_controls(self.data)
        for engine, values in (
            ("audio.cpp", (False, 0, 1, "true", None)),
            ("hotstep", (True, False)),
            ("acemusic-cpp", (True, False)),
        ):
            recipe = prepared["sets"][engine][-1]["recipe"]
            for value in values:
                with self.subTest(engine=engine, value=value):
                    with patch.dict(recipe, {"acpp_flash_score_v1": value}), self.assertRaises(ValueError):
                        apply_controls(prepared)

    def test_incompatible_existing_controls(self):
        prepared = json.dumps(apply_controls(self.data), ensure_ascii=False)
        for name, change in (
            ("auto_duration_control", {"default": 0}),
            ("duration_mode_control", {"options": ["limit", "target"]}),
            ("hissyfilter_control", {"max": 2}),
            ("hot_flash_score_v1", False),
        ):
            with self.subTest(control=name):
                data = json.loads(prepared)
                recipe = data["sets"]["hotstep"][0]["recipe"]
                if isinstance(change, dict):
                    recipe[name].update(change)
                else:
                    recipe[name] = change
                with self.assertRaises(ValueError):
                    apply_controls(data)
