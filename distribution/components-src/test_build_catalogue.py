import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import build_catalogue


class BuildCatalogueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=build_catalogue.HERE)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.sources = self.root / "distribution/components-src"
        self.sources.mkdir(parents=True)
        self.published = self.root / "docs/components/1/components.json"
        self.published.parent.mkdir(parents=True)
        self.published.write_bytes(b'{"sequence":17}')
        self.signature = self.published.with_suffix(".json.sig")
        self.signature.write_bytes(b"original signature")
        self.output = self.root / "candidate.json"
        self.builder = Path(build_catalogue.__file__)

    def test_builder_cannot_overwrite_shipped_pair(self):
        builder = self.sources / self.builder.name
        shutil.copyfile(self.builder, builder)
        for args in ([], [self.published], [self.signature]):
            with self.subTest(args=args):
                run = subprocess.run([sys.executable, "-I", builder, *args], capture_output=True, text=True)
                self.assertEqual(run.returncode, 1, run.stderr)
                self.assertIn("use publish-components.ps1", run.stderr)
                self.assertEqual(self.published.read_bytes(), b'{"sequence":17}')
                self.assertEqual(self.signature.read_bytes(), b"original signature")

    def test_flash_profile_labels_and_settings_identity(self):
        sets = json.loads(Path(__file__).with_name("ace-music.json").read_bytes())["sets"]
        languages = ("en", "ru", "zh", "ja", "ko", "pt", "hu", "de", "sl")
        engines = {
            "hotstep": ("HOT-Step-CPP", "HOT-Step", ("Q4_K_M", "Q8_0", "BF16")),
            "acemusic-cpp": ("acemusic.cpp", "Serveurperso · acemusic.cpp", ("Q8_0", "BF16", "Q6_K", "Q5_K_M")),
            "audio.cpp": ("audio.cpp", "audio.cpp", ("Q4_0", "Q8_0", "F16")),
        }
        for engine, (display_name, settings_title, variants) in engines.items():
            profiles = sets[engine]
            self.assertCountEqual([profile["recipe"]["variant"] for profile in profiles], variants)
            for profile in profiles:
                recipe = profile["recipe"]
                variant = recipe["variant"]
                with self.subTest(engine=engine, variant=variant):
                    label = f"ACE Music V1 Flash · {display_name} · {variant}"
                    self.assertEqual(profile["label"], dict.fromkeys(languages, label))
                    self.assertEqual(recipe["engine_title"], settings_title)
                    self.assertNotIn("engine_key", recipe)
                    preset = recipe["presets"][0]
                    if engine == "acemusic-cpp":
                        self.assertIs(recipe["default_for_family"], variant == "Q8_0")
                        self.assertEqual(preset["label"], dict.fromkeys(languages, f"acemusic.cpp · {variant}"))
                    elif engine == "hotstep":
                        self.assertEqual(preset["parameters"]["sampler_mode"], "midpoint")

    def test_king_flash_generation_profiles(self):
        original = json.loads(self.builder.with_name("ace-music.json").read_bytes())["sets"]
        run = subprocess.run([sys.executable, "-I", self.builder, self.output], capture_output=True)
        self.assertEqual(run.returncode, 0, run.stderr)
        generated = json.loads(self.output.read_bytes())
        profiles = {profile["id"]: profile for profile in generated["sets"]["hotstep"]}
        native_key = "hot_flash_native_v1"
        for engine, entries in original.items():
            by_id = {profile["id"]: profile for profile in generated["sets"][engine]}
            for entry in entries:
                actual = by_id[entry["id"]]
                if engine == "hotstep":
                    recipe = actual["recipe"].copy()
                    del recipe[native_key]
                    actual = dict(actual, recipe=recipe)
                self.assertEqual(actual, entry)
        for entry in json.loads(self.builder.with_name("hotstep.json").read_bytes())["sets"]["hotstep"]:
            self.assertEqual(profiles[entry["id"]], entry)

        digests = {
            "balance-q4_k_m": "83f79ab54450913ba2b54b3b7515f75440989cc893f39eb28bdfbc5f2df0c714",
            "balance-q8_0": "c52c2783708f9057d516f49345ea3e333e7977de736562893352f8e7dfa9dae4",
            "balance-bf16": "e0babd144bcf0ccc37e5463c5254d5c7366aa2066ff8cebf0c9dc90bcd27b6db",
            "diverse-q4_k_m": "2794a5bf195103d3eeac40e5af02b7d9bfe6013399ead1afb8d5cebe5e7254b4",
            "diverse-q8_0": "77fddbc420fb729c52697f2c5a4e0489675b2e10e582f99d39e9c86299ce481d",
            "diverse-bf16": "251873eb6527e097d33c2ee55112200476d929802399466f3e89d2d6b521bdbb",
        }
        self.assertEqual({key for key in profiles if key.startswith("hotstep-flash-king-")},
                         {"hotstep-flash-king-" + suffix for suffix in digests})
        expected_ids = {"hotstep-flash-q4_k_m", "hotstep-flash-q8_0", "hotstep-flash-bf16"}
        expected_ids.update("hotstep-flash-king-" + suffix for suffix in digests)
        self.assertEqual(
            {(engine, entry["id"]) for engine, entries in generated["sets"].items() for entry in entries
             if native_key in entry.get("recipe", {})},
            {("hotstep", profile_id) for profile_id in expected_ids},
        )
        for profile_id in sorted(expected_ids):
            with self.subTest(profile=profile_id):
                recipe = profiles[profile_id]["recipe"]
                self.assertIs(recipe["hot_flash_score_v1"], True)
                self.check_flash_native_controls(recipe[native_key])
                self.assertFalse(recipe["groups"].keys() & recipe[native_key]["groups"].keys())
                self.assertTrue({field["key"] for field in recipe["fields"]}.isdisjoint(
                    field["key"] for field in recipe[native_key]["fields"]))
        source = ("https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/resolve/"
                  "8a6eb3204b38ac4929d7508afd66509e77cbbcf0/")
        sizes = {"q4_k_m": 2194256608, "q8_0": 2833527520, "bf16": 4119343648}
        for suffix, digest in digests.items():
            with self.subTest(suffix=suffix):
                style, quant = suffix.split("-")
                base = profiles["hotstep-flash-" + quant]
                king = profiles["hotstep-flash-king-" + suffix]
                lm = "ace-music-flash-lm-king-" + suffix
                self.assertEqual(king["roles"], dict(base["roles"], lm=lm))
                pin = generated["files"][lm]
                filename = f"flash-lm-king-{style}-{quant if quant == 'bf16' else quant.upper()}.gguf"
                self.assertEqual(pin["sha256"], digest)
                self.assertEqual(pin["bytes"], sizes[quant])
                self.assertEqual(pin["url"], source + filename)
                self.assertEqual(pin["path"], "models/recipes/hotstep-flash/" + filename)
                variant = f"King {style.title()} · {quant.upper()}"
                label = f"ACE Music V1 Flash · HOT-Step-CPP · {variant}"
                self.assertEqual(king["label"], dict.fromkeys(build_catalogue.LANGUAGES, label))
                recipe = king["recipe"]
                standard = base["recipe"]
                self.assertEqual(recipe["variant"], variant)
                self.assertIs(recipe["recommended"], False)
                self.assertIs(recipe["abc"], False)
                self.assertIs(recipe["hot_flash_score_v1"], True)
                self.assertNotIn("flash-no-abc-v1", recipe.get("needs", []))
                self.assertIn("abc", recipe["groups"])
                self.assertIs(recipe["adapters"], True)
                self.assertEqual(recipe["adapter_runtime"], "flash-server")
                self.assertEqual(standard["adapter_runtime"], "flash-corpus")
                self.assertEqual(recipe["adapter_format"], "flash-lm-lora-v1")
                self.assertEqual(recipe["dit_adapter_format"], "flash-dit-lora-v1")
                self.assertEqual(recipe["trainer"], "flash-lm-train")
                self.assertTrue(recipe["adapter_kinds"])
                self.assertTrue(recipe["hf_queries"])
                self.assertEqual(recipe.keys(), standard.keys())
                for key in standard.keys() - {"variant", "recommended", "adapter_runtime", "fields", "presets"}:
                    self.assertEqual(recipe[key], standard[key], key)

                fields = {field["key"]: field for field in recipe["fields"]}
                self.assertIn("adapter", fields)
                self.assertIn("adapter_scale", fields)
                self.assertIn("abc_sampling_temperature", fields)
                score = fields["generate_score"]
                self.assertEqual(score["type"], "boolean")
                self.assertIs(score["default"], False)
                self.assertNotIn("default_when", score)
                self.assertNotIn("when", score)
                self.assertEqual(fields["steps"]["default_when"]["key"], "sampler_mode")
                for field, original_field in zip(recipe["fields"], standard["fields"], strict=True):
                    expected = original_field.copy()
                    if expected.get("when") == {"adapter": ""}:
                        del expected["when"]
                    if expected["key"] == "generate_score":
                        self.assertIs(expected["default"], True)
                        expected["default"] = False
                    self.assertEqual(field, expected)
                    if "default_when" in field:
                        self.assertIn(field["default_when"]["key"], fields)

                self.assertTrue(recipe["presets"])
                for preset, original_preset in zip(recipe["presets"], standard["presets"], strict=True):
                    parameters = original_preset["parameters"]
                    self.assertIs(parameters["generate_score"], True)
                    self.assertIs(preset["parameters"]["generate_score"], False)
                    self.assertEqual(preset, dict(original_preset, parameters=dict(parameters, generate_score=False)))

    def check_flash_native_controls(self, controls):
        def check_localized(labels):
            self.assertEqual(set(labels), set(build_catalogue.LANGUAGES))
            for language, label in labels.items():
                self.assertIsInstance(label, str, language)
                self.assertTrue(label.strip(), language)

        self.assertEqual(set(controls), {"groups", "fields"})
        self.assertEqual(set(controls["groups"]), {"arrangement", "adapter_mix"})
        for label in controls["groups"].values():
            check_localized(label)

        arrangement = {
            "bpm": ("number", -1), "keyscale": ("text", ""), "timesignature": ("text", ""),
            "language": ("text", ""), "plan_caption": ("multiline", ""), "plan_caption_prompt": ("boolean", False),
            "plan_trigger_1": ("text", ""), "plan_trigger_2": ("text", ""),
        }
        sliders = ("adapter_plan", "adapter_attn", "adapter_delta", "adapter_mlp",
                   "adapter_early", "adapter_mid", "adapter_late")
        self.assertIsInstance(controls["fields"], list)
        self.assertCountEqual([field["key"] for field in controls["fields"]], [*arrangement, *sliders])
        for field in controls["fields"]:
            key = field["key"]
            with self.subTest(field=key):
                check_localized(field["label"])
                expected = {"key": key, "label": field["label"]}
                if key in ("bpm", "plan_caption_prompt", "adapter_plan"):
                    check_localized(field["hint"])
                    expected["hint"] = field["hint"]
                if key == "plan_caption_prompt":
                    self.assertIn("партитуры и музыки", field["hint"]["ru"])
                    self.assertIn("score and music", field["hint"]["en"])
                if key in arrangement:
                    kind, default = arrangement[key]
                    expected.update(group="arrangement", type=kind, default=default)
                    if key == "bpm":
                        expected.update(min=-1, max=300, step=0.01)
                else:
                    expected.update(group="adapter_mix", type="number", default=1, control="slider",
                                    min=0, max=1 if key == "adapter_plan" else 2, step=0.01)
                self.assertEqual(field, expected)
                for name, value in expected.items():
                    self.assertIs(type(field[name]), type(value), name)

    def test_flash_native_controls_without_king_require_managed_score_profile(self):
        source = json.loads(self.builder.with_name("ace-music.json").read_bytes())
        standard, disabled, missing = source["sets"]["hotstep"]
        disabled["recipe"]["hot_flash_score_v1"] = False
        del missing["recipe"]["hot_flash_score_v1"]
        extra = dict(standard, id="hotstep-flash-other")
        source["sets"] = {"hotstep": [standard, disabled, missing, extra]}
        (self.sources / "ace-music.json").write_text(json.dumps(source), encoding="utf-8")
        self.assemble([])
        first, *rest = json.loads(self.output.read_bytes())["sets"]["hotstep"]
        self.check_flash_native_controls(first["recipe"].pop("hot_flash_native_v1"))
        self.assertEqual(first, standard)
        self.assertEqual(rest, [disabled, missing, extra])

    def test_king_requires_complete_distinct_pins_and_base_profiles(self):
        pins = json.loads(self.builder.with_name("flash-king.json").read_bytes())["files"]
        table = self.sources / "flash-king.json"
        key = "ace-music-flash-lm-king-balance-q8_0"
        peer = pins["ace-music-flash-lm-king-diverse-q8_0"]
        partial = pins.copy()
        del partial[key]
        cases = [
            (partial, key),
            ({**pins, key + "-extra": peer}, key + "-extra"),
            (pins, "hotstep-flash-q4_k_m"),
        ]
        for change in ({"sha256": peer["sha256"]}, {"bytes": 1}, {"kind": "runtime"},
                       {"path": peer["path"]}, {"url": peer["url"]}):
            cases.append(({**pins, key: {**pins[key], **change}}, key))
        for files, message in cases:
            with self.subTest(message=message):
                table.write_text(json.dumps({"files": files}), encoding="utf-8")
                with self.assertRaises(SystemExit) as error:
                    self.assemble([])
                self.assertIn(message, str(error.exception))
                self.assertFalse(self.output.exists())

    def test_ace_music_slovenian_translations(self):
        sets = json.loads(self.builder.with_name("ace-music.json").read_bytes())["sets"]

        def check_translations(value, path):
            if isinstance(value, dict):
                if "en" in value:
                    with self.subTest(path=path):
                        self.assertIn("sl", value)
                        self.assertIsInstance(value["sl"], str)
                        self.assertTrue(value["sl"].strip())
                for key, child in value.items():
                    check_translations(child, f"{path}.{key}")
            elif isinstance(value, list):
                for index, child in enumerate(value):
                    check_translations(child, f"{path}[{index}]")

        check_translations(sets, "sets")

    def test_checked_in_tables_build_to_explicit_output(self):
        subprocess.run([sys.executable, "-I", self.builder, self.output], check=True, capture_output=True)
        generated = json.loads(self.output.read_bytes())
        self.assertEqual(generated["product"], "yue2-studio")
        self.assertTrue(generated["engines"])
        self.assertEqual(generated["adapter_catalog"], json.loads((build_catalogue.ROOT / "config" / "adapter-catalog.json").read_bytes()))

        adapter, = [entry for entry in generated["adapter_catalog"]["adapters"]
                    if entry["id"] == "yue2-arabic-instrumental"]
        page = "https://huggingface.co/akbargherbal/arabic-instrumental-yue2-lora"
        revision = "03b5bd32755c36dcf2aed5a3bf5ed3932d412c05"
        self.assertEqual(adapter["page"], page)
        self.assertEqual(adapter["author"], "akbargherbal")
        self.assertEqual(adapter["engine"], "yue2-cpp")
        self.assertEqual(adapter["kind"], "style")
        self.assertNotIn("trigger", adapter)
        self.assertEqual(adapter["scales"], {"ar": 1, "nar": 1})
        self.assertEqual(len(adapter["files"]), 2)
        for slot, size, digest in (
            ("ar", 69771144, "69517eea8bbc9fec2ace47c271f1bde7058881e89eabe9f9c0b10cb91ae97edb"),
            ("nar", 69772712, "f84fdd4e9332c8be27e2d716fec9048f3d8ea3835c5e7582d6689322b6e0ea2f"),
        ):
            with self.subTest(slot=slot):
                filename = f"arabic-instrumental-{slot}.safetensors"
                self.assertIn({
                    "file": filename,
                    "url": f"{page}/resolve/{revision}/{filename}",
                    "bytes": size,
                    "sha256": digest,
                }, adapter["files"])
        for language in ("en", "ru", "zh", "ja", "ko", "pt", "hu", "de", "sl"):
            with self.subTest(language=language):
                self.assertTrue(adapter["name"][language].strip())
                self.assertIn("Middle Eastern fusion, instrumental.", adapter["description"][language])

        labels = {
            (engine, model_set["id"]): model_set["label"]
            for engine, engine_sets in generated["sets"].items()
            for model_set in engine_sets
        }
        for table in ("audio-cpp.json", "hotstep.json", "native-music-sets.json", "yue2.json"):
            sets = json.loads(self.builder.with_name(table).read_bytes())["sets"]
            for engine, engine_sets in sets.items():
                for model_set in engine_sets:
                    key = (engine, model_set["id"])
                    with self.subTest(table=table, key=key):
                        self.assertIn(key, labels)
                        self.assertEqual(labels[key], model_set["label"])
                        for language in ("en", "ru", "zh", "ja", "ko", "pt", "hu", "de", "sl"):
                            self.assertIn(language, labels[key])
                            self.assertIsInstance(labels[key][language], str)
                            self.assertTrue(labels[key][language].strip(), language)
        self.assertEqual(labels["yue2-cpp", "native"]["sl"], "Izvirne uteži")

        files = generated["files"]
        mert_hash = "aaea8c9fb75bf83baf3b99bac27a0eba61029e747df703a11e91a53309695687"
        self.assertEqual([key for key, entry in files.items() if entry["sha256"] == mert_hash],
                         ["yue2-semantic-tokenizer"])
        self.assertEqual(files["yue2-semantic-tokenizer"]["bytes"], 1211632224)

        base_url = ("https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/resolve/"
                    "8a6eb3204b38ac4929d7508afd66509e77cbbcf0/")
        expected = {
            "flash-token-head-f16": (
                "flash-token-head-f16.gguf", 86339776,
                "653503c5989602c916bb8ccff3a8826e685366b2bb35d4e0ade1836b1d49892e",
            ),
            "flash-latent-encoder-ms2-f16": (
                "flash-latent-encoder-ms2-f16.gguf", 81960352,
                "1c5679aa031211eac451891e30ea0c722cd26b6ca081530556d7eac58faddba5",
            ),
            "flash-training-license": (
                "LICENSE", 14145,
                "a1a67b8bb86ac2b13a203a5029acf119c79b72f6e7c8715d848d5fe1316a4f16",
            ),
            "flash-training-notice": (
                "NOTICE", 145,
                "5a3168bd6b1ed1c87aba00582de8de44fecbbd36c5964f89534686b575c50809",
            ),
            "flash-ms2-encoder-notice": (
                "flash-ms2-encoder-NOTICE", 796,
                "70386b9b96b7c287e1e78dfc8b4da50478f5cd331887fd0d97fefc5831ff04e3",
            ),
        }
        for file_id, (filename, size, digest) in expected.items():
            with self.subTest(file_id=file_id):
                entry = files[file_id]
                self.assertEqual(entry["kind"], "model")
                self.assertEqual(entry["path"], "models/flash-training/" + filename)
                self.assertEqual(entry["url"], base_url + filename)
                self.assertEqual(entry["bytes"], size)
                self.assertEqual(entry["sha256"], digest)
                self.assertIn("ACE Music v1 Flash Community License Agreement", entry["note"])
                self.assertIn("TimeDomain", entry["note"])
                if "ms2" in file_id:
                    self.assertIn("mcnameface", entry["note"])

        models_dir = "models/recipes/hotstep-flash"
        hotstep = {profile["id"]: profile for profile in generated["sets"]["hotstep"]}
        for profile_id in ("hotstep-flash-q4_k_m", "hotstep-flash-q8_0", "hotstep-flash-bf16"):
            with self.subTest(profile=profile_id):
                roles = hotstep[profile_id]["roles"]
                for role in ("lm", "dit", "decoder"):
                    self.assertEqual(files[roles[role]]["path"].rsplit("/", 1)[0], models_dir)

        hissyfilter = {
            "flash-hissyfilter-f16": (
                "Hissyfilter F16", "flash-hissyfilter-f16.gguf", "flash-hissyfilter-f16.gguf", 481600,
                "af4bc93c47ea495aacd05de524ccb79e578fb3e6bd4ab3ac640a2ed7cf8a9705",
            ),
            "flash-hissyfilter-notice": (
                "Hissyfilter NOTICE", "flash-hissyfilter-NOTICE", "flash-hissyfilter-NOTICE", 601,
                "4f1c61c060a0f6a7d2d3864189efe95404ed001c0eb932877d0338cba954a52b",
            ),
            "flash-hissyfilter-license": (
                "ACE Music V1 Flash LICENSE", "LICENSE", "flash-hissyfilter-LICENSE", 14145,
                "a1a67b8bb86ac2b13a203a5029acf119c79b72f6e7c8715d848d5fe1316a4f16",
            ),
        }
        for file_id, (label, remote, local, size, digest) in hissyfilter.items():
            with self.subTest(file_id=file_id):
                self.assertEqual(files[file_id], {
                    "label": label,
                    "kind": "model",
                    "url": base_url + remote,
                    "bytes": size,
                    "sha256": digest,
                    "path": f"{models_dir}/{local}",
                })

        for engine_sets in generated["sets"].values():
            for model_set in engine_sets:
                self.assertFalse(expected.keys() & model_set["roles"].values(), model_set["id"])
                self.assertFalse(hissyfilter.keys() & model_set["roles"].values(), model_set["id"])

        lm_ids = {"yue2-semantic-tokenizer", "flash-token-head-f16",
                  "flash-training-license", "flash-training-notice"}
        dit_ids = lm_ids | {"flash-latent-encoder-ms2-f16", "flash-ms2-encoder-notice"}
        for profile, ids in (("LM", lm_ids), ("DiT", dit_ids)):
            with self.subTest(profile=profile):
                names = {Path(files[key]["path"]).name for key in ids}
                self.assertIn("LICENSE", names)
                self.assertIn("NOTICE", names)
                self.assertEqual("flash-ms2-encoder-NOTICE" in names, profile == "DiT")

    def assemble(self, engines):
        (self.sources / "engines.json").write_text(json.dumps({"engines": engines}), encoding="utf-8")
        with (
            patch.multiple(build_catalogue, HERE=self.sources, ROOT=self.root),
            patch.object(sys, "argv", [str(self.builder), str(self.output)]),
            redirect_stdout(io.StringIO()),
        ):
            build_catalogue.main()

    def test_model_set_requires_names_in_all_studio_languages(self):
        languages = ("en", "ru", "zh", "ja", "ko", "pt", "hu", "de", "sl")
        names = dict.fromkeys(languages, "  Model X  ")
        probe = {"id": "probe", "roles": {}}
        table = self.sources / "probe.json"
        invalid = [({}, "label must be an object")]
        for label in (None, "Model X", list(languages)):
            invalid.append(({"label": label}, "label must be an object"))
        for language in languages:
            incomplete = names.copy()
            del incomplete[language]
            invalid.append(({"label": incomplete}, f"label.{language}"))
            for value in ("", "  \t\n", None, 42, True, [], {}):
                invalid.append(({"label": {**names, language: value}}, f"label.{language}"))

        for fields, message in invalid:
            with self.subTest(fields=fields):
                sets = {"audio.cpp": [{**probe, **fields}]}
                table.write_text(json.dumps({"sets": sets}), encoding="utf-8")
                with self.assertRaises(SystemExit) as error:
                    self.assemble([])
                self.assertIn(f"[ERROR] set audio.cpp/probe: {message}", str(error.exception))
                self.assertFalse(self.output.exists())

        for label in (names, {**names, "fr": "Modèle X"}):
            with self.subTest(label=label):
                sets = {"audio.cpp": [dict(probe, label=label)]}
                table.write_text(json.dumps({"sets": sets}), encoding="utf-8")
                self.assemble([])
                self.assertEqual(json.loads(self.output.read_bytes())["sets"], sets)

    def flash_files(self):
        files = json.loads(self.builder.with_name("training.json").read_bytes())["files"]
        self.populate_flash_runtimes(files)
        return files

    @staticmethod
    def populate_flash_runtimes(files):
        for platform, marker, suffix in (("windows", "music-train.exe", ".zip"),
                                         ("linux", "music-train", ".tar.gz")):
            for cuda in ("cuda12", "cuda13"):
                key = f"flash-tools-v1-{platform}-x86_64-{cuda}"
                digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
                files[key] = {
                    "label": key, "kind": "runtime", "marker": marker, "bytes": 42, "sha256": digest,
                    "path": f"runtime/{key}{suffix}",
                    "url": f"https://github.com/org/repo/releases/download/v1/{key}{suffix}",
                    "unzip_into": "flash-training-" + digest[:12],
                }

    def reject_flash(self, files, name):
        (self.sources / "training.json").write_text(json.dumps({"files": files}), encoding="utf-8")
        with self.assertRaises(SystemExit) as error:
            self.assemble([])
        self.assertIn(name, str(error.exception))
        self.assertFalse(self.output.exists())
        self.assertEqual(self.published.read_bytes(), b'{"sequence":17}')
        self.assertEqual(self.signature.read_bytes(), b"original signature")

    def test_flash_repopulates_complete_runtime_matrix(self):
        files = self.flash_files()
        digests = {key: files[key]["sha256"] for key in build_catalogue.FLASH_TOOLS}
        self.populate_flash_runtimes(files)

        self.assertEqual(len({files[key]["unzip_into"] for key in digests}), 4)
        for key, digest in digests.items():
            with self.subTest(runtime=key):
                self.assertEqual(files[key]["sha256"], digest)
                self.assertEqual(files[key]["unzip_into"], "flash-training-" + digest[:12])

        (self.sources / "training.json").write_text(json.dumps({"files": files}), encoding="utf-8")
        self.assemble([])
        self.assertEqual(json.loads(self.output.read_bytes())["files"], files)

    def test_flash_generations(self):
        files = self.flash_files()
        windows = "flash-tools-v1-windows-x86_64-cuda12"
        files[windows]["pick"] = []
        files[windows]["bytes"] = 2**64 - 1
        files[windows]["url"] = "https://github.com/org/archive/releases/download/v1/trainer.zip"
        files["other@linux"] = dict(files[windows])
        files["without-folder"] = dict(files[windows], path="runtime/standalone.exe")
        del files["without-folder"]["unzip_into"]
        files["null-folder"] = dict(files[windows], path="runtime/another.exe", unzip_into=None)
        files[windows]["mirrors"] = [
            f"https://huggingface.co/org/repo/resolve/{'a' * 40}/trainer.zip",
            f"https://hf.co/datasets/org/repo/raw/{'a' * 40}/bin/trainer.zip",
            f"https://gitlab.com/org/repo/-/archive/{'b' * 40}/trainer.zip",
            f"https://gitlab.com/org/sub/repo/-/archive/{'b' * 40}/trainer.zip",
            f"https://github.com/raw/main/raw/{'c' * 40}/bin/trainer.zip",
            f"https://raw.githubusercontent.com/org/repo/{'d' * 40}/bin/trainer.zip",
        ]
        files["flash-tools-v10-test"] = dict(files["yue2-semantic-tokenizer"])
        files["flash-tools-v2-test"] = dict(files["yue2-semantic-tokenizer"])
        old = {key: value for key, value in files.items() if not key.startswith("flash-tools-v1-")}
        for entries in (old, files):
            with self.subTest(flash=windows in entries):
                (self.sources / "training.json").write_text(json.dumps({"files": entries}), encoding="utf-8")
                self.assemble([])
                self.assertEqual(json.loads(self.output.read_bytes())["files"], entries)

    def test_flash_requires_exact_matrix_and_models(self):
        files = self.flash_files()
        for key in ("flash-tools-v1", "flash-tools-v1-linux-x86_64-cuda12@linux",
                    "flash-tools-v1-linux-x86_64-cuda14", "flash-tools-v1-windows-arm64-cuda13"):
            with self.subTest(extra=key):
                self.reject_flash({**files, key: files["yue2-semantic-tokenizer"]}, key)
        for key in files:
            if key.startswith("flash-tools-v1-"):
                with self.subTest(missing=key):
                    incomplete = files.copy()
                    del incomplete[key]
                    self.reject_flash(incomplete, key)
        for key in ("yue2-semantic-tokenizer", "flash-token-head-f16", "flash-training-license",
                    "flash-training-notice", "flash-latent-encoder-ms2-f16", "flash-ms2-encoder-notice"):
            with self.subTest(missing=key):
                incomplete = files.copy()
                del incomplete[key]
                self.reject_flash(incomplete, key)
            for change in ({"kind": "runtime"}, {"path": "models/other"}, {"label": None},
                           {"bytes": True}, {"bytes": 0}, {"bytes": 2**64}):
                with self.subTest(model=key, change=change):
                    self.reject_flash({**files, key: {**files[key], **change}}, key)

    def test_flash_invalid_runtime(self):
        files = self.flash_files()
        key = "flash-tools-v1-windows-x86_64-cuda12"
        unlabeled = files[key].copy()
        del unlabeled["label"]
        self.reject_flash({**files, key: unlabeled}, key)
        invalid = {
            "label": [None, 42],
            "kind": ["model"],
            "bytes": [None, True, 0, -1, 1.5, "42", 2**64],
            "sha256": ["A" * 64, "bad"],
            "marker": [None, "music-train", "bin/music-train.exe"],
            "pick": [None, {}, "", ["music-train.exe"]],
            "unzip_into": [None, "flash-training", files[key]["unzip_into"] + "a"],
            "path": [None, "/a.zip", "a//b.zip", "./a.zip", "a/../b.zip", "a\\b.zip",
                     "C:/a.zip", "a\0.zip", "a./b.zip", "a /b.zip", "a.tar.gz",
                     "runtime/CON.zip", "runtime/lPt1.backup.zip", "aux/trainer.zip",
                     "runtime/Com².zip", "runtime/NUL .zip", "runtime/trainer?.zip",
                     "run*time/a.zip", "a|b.zip", 'a"b.zip', "a<b.zip", "a>b.zip", "a\x1f.zip"],
            "url": [None, "http://host/a.zip", "https:///a.zip", "https://:443/a.zip",
                    "https://host/", "https://host/resolve/main/a.zip", "https://host/refs/heads/dev/a.zip",
                    "https://huggingface.co/org/repo/resolve/develop/trainer.zip",
                    "https://github.com/org/repo/releases/tag/v1",
                    "https://github.com/org/repo/tree/develop/trainer.zip",
                    "https://raw.githubusercontent.com/org/repo/develop/trainer.zip",
                    "https://gitlab.com/org/repo/-/archive/develop/repo-develop.zip",
                    "https://git.example.org/org/repo/archive/develop.zip"],
            "mirrors": [{}, "", None, 42, [None], ["https://huggingface.co/org/repo/resolve/dev/trainer.zip"]],
        }
        for field, values in invalid.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.reject_flash({**files, key: {**files[key], field: value}}, key)
        linux = "flash-tools-v1-linux-x86_64-cuda13"
        for change in ({"marker": "music-train.exe"}, {"path": "runtime/linux.zip"}):
            with self.subTest(change=change):
                self.reject_flash({**files, linux: {**files[linux], **change}}, linux)

    def test_flash_rejects_ambiguous_or_unsupported_sources(self):
        files = self.flash_files()
        key = "flash-tools-v1-windows-x86_64-cuda12"
        base = "https://github.com/org/repo/releases/download/v1/"
        for url in (
            "https://bitbucket.org/org/repo/get/main.zip",
            "https://example.org/org/repo/releases/download/v1/trainer.zip",
            "https://gitlab.com/org/repo/releases/download/v1/trainer.zip",
            base.replace("github.com", "user:password@github.com") + "trainer.zip",
            base.replace("github.com", "github.com:8443") + "trainer.zip",
            base + "trainer.zip?x=1", base + "trainer.zip#", base + "/trainer.zip",
            base + "a%2Fb.zip", base + "a%5cb.zip", base + "a%2ezip",
            base + "a%252Fb.zip", base + "a%00.zip", base + "a\n.zip", base + "a%ff.zip",
            base.replace("/v1/", "/../") + "trainer.zip",
        ):
            with self.subTest(url=url):
                self.reject_flash({**files, key: dict(files[key], url=url)}, key)
        peer = files["flash-tools-v1-windows-x86_64-cuda13"]
        alias = peer["url"].replace("flash-tools", "%66lash-tools")
        self.reject_flash({**files, key: dict(files[key], url=alias)}, key)

    def test_flash_rejects_foreign_parent_components(self):
        files = self.flash_files()
        for platform in ("windows", "linux"):
            trainer = files[f"flash-tools-v1-{platform}-x86_64-cuda12"]
            other = f"other@{platform}"
            folder = "other/../" + trainer["unzip_into"]
            for field, value in (("path", f"runtime/{folder}/{trainer['marker']}"), ("unzip_into", folder)):
                with self.subTest(platform=platform, field=field):
                    foreign = dict(trainer, path="runtime/other.zip", unzip_into="other")
                    foreign[field] = value
                    self.reject_flash({**files, other: foreign}, other)

    def test_flash_collisions(self):
        files = self.flash_files()
        key = "flash-tools-v1-windows-x86_64-cuda12"
        peer = files["flash-tools-v1-windows-x86_64-cuda13"]
        for field in ("path", "url"):
            with self.subTest(field=field):
                self.reject_flash({**files, key: {**files[key], field: peer[field]}}, key)
        linux = files["flash-tools-v1-linux-x86_64-cuda12"]
        collision = dict(files[key], sha256=linux["sha256"][:12] + "b" * 52, unzip_into=linux["unzip_into"])
        self.reject_flash({**files, key: collision}, key)
        for other in ("other", "other@windows"):
            with self.subTest(other=other, inside="runtime root"):
                foreign = dict(files[key], path="runtime/other.zip", unzip_into="")
                self.reject_flash({**files, other: foreign}, key)
            with self.subTest(other=other, inside="trainer"):
                foreign = dict(files["yue2-semantic-tokenizer"],
                               path=f"runtime/{files[key]['unzip_into']}/music-train.exe")
                self.reject_flash({**files, other: foreign}, key)
            with self.subTest(other=other, inside="foreign"):
                foreign = dict(files[key], path="runtime/other.zip", unzip_into="other")
                trainer = dict(files[key], path="runtime/other/trainer.zip")
                self.reject_flash({**files, key: trainer, other: foreign}, key)
            for field in ("path", "unzip_into"):
                with self.subTest(other=other, field=field):
                    foreign = dict(files[key], path="runtime/other.zip", unzip_into="other")
                    foreign[field] = files[key][field]
                    self.reject_flash({**files, other: foreign}, key)

    def test_engine_array_and_pin_field_types(self):
        engine = json.loads((self.builder.parent / "engines.json").read_bytes())["engines"][0]
        invalid = [({"engine": engine}, "engines must be an array"), ([engine, None], "engines[1] must be an object")]
        for field in ("engine", "platform", "revision", "directory", "archive", "url", "sha256", "executable"):
            invalid.append(([engine, {**engine, field: None}], f"engines[1]: {field} must be a string"))
        for size in (str(engine["bytes"]), True, 1.0, -1, 2**64):
            invalid.append(([engine, {**engine, "bytes": size}], "engines[1]: bytes must be an unsigned 64-bit integer"))
        invalid.extend([
            ([engine, {**engine, "broken_windows_adapter_paths": "true"}], "broken_windows_adapter_paths must be a boolean"),
            ([engine, {**engine, "required": []}], "required must be an object"),
            ([engine, {**engine, "required": {"runtime.exe": 123}}], "required['runtime.exe'] must be a lowercase SHA-256 string"),
        ])
        for engines, message in invalid:
            with self.subTest(message=message):
                with self.assertRaises(SystemExit) as error:
                    self.assemble(engines)
                self.assertIn(message, str(error.exception))
                self.assertFalse(self.output.exists())
        valid = [{**engine, "bytes": 0}, {**engine, "bytes": 2**64 - 1, "broken_windows_adapter_paths": False}]
        self.assemble(valid)
        self.assertEqual(json.loads(self.output.read_bytes())["engines"], valid)


class PublishCatalogueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=build_catalogue.HERE)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for directory in ("docs/components/1", "scripts", "desktop", "crates/music-server"):
            (self.root / directory).mkdir(parents=True)
        script = "scripts/publish-components.ps1"
        shutil.copyfile(build_catalogue.ROOT / script, self.root / script)
        self.catalogue = self.root / "docs/components/1/components.json"
        self.signature = self.catalogue.with_suffix(".json.sig")

    def publish(self, mode):
        command = r"""
param([string]$mode)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$env:TAURI_SIGNING_PRIVATE_KEY = 'fake key'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = 'fake password'
function git {
    $global:LASTEXITCODE = 0
    if ($args[2] -eq 'ls-tree') { 'docs/components/1/components.json' }
    else { '{"sequence":41}' }
}
function Invoke-WebRequest($Uri, $Headers, $TimeoutSec, [switch]$UseBasicParsing) {
    if ($Uri -ceq 'https://timoncool.github.io/YuE2-Studio/components/1/components.json') {
        return @{ Content = '{"sequence":42}' }
    }
    if ($Uri -cne 'https://raw.githubusercontent.com/timoncool/YuE2-Studio/main/docs/components/1/components.json') {
        throw "unexpected endpoint $Uri"
    }
    if ($mode -eq 'remote failure') { throw 'raw offline' }
    return @{ Content = '{"sequence":9007199254740993}' }
}
function python {
    $global:LASTEXITCODE = 0
    if ($args[0] -eq '-c') { [IO.File]::WriteAllText($args[2], ('{"sequence":' + $args[3] + '}')) }
    else { [IO.File]::WriteAllText($args[1], '{"sequence":41}') }
}
function npx {
    $global:LASTEXITCODE = 0
    [IO.File]::WriteAllText(($args[3] + '.sig'), 'new signature')
}
function cargo {
    Write-Output 'verify called'
    if ($mode -eq 'rollback blocked') {
        $path = Join-Path $PSScriptRoot 'docs/components/1/components.json.sig'
        $script:lockedSignature = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    }
    $global:LASTEXITCODE = if ($mode -in 'verification failure', 'rollback blocked') { 1 } else { 0 }
}
$lockedSignature = $null
try {
    if ($mode -eq 'signature locked') {
        $path = Join-Path (Get-Location) 'docs/components/1/components.json.sig'
        $lockedSignature = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    }
    & ./scripts/publish-components.ps1 -SkipFetch
} catch {
    Write-Output $_.Exception.Message
    exit 1
} finally {
    if ($lockedSignature) { $lockedSignature.Dispose() }
}
"""
        harness = self.root / "test-publish.ps1"
        harness.write_text(command, encoding="utf-8")
        return subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-File", harness, "-mode", mode],
                              cwd=self.root, capture_output=True, encoding="utf-8")

    def test_raw_branch_sequence_ahead_of_pages_and_head(self):
        run = self.publish("success")
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("verify called", run.stdout)
        self.assertEqual(json.loads(self.catalogue.read_bytes())["sequence"], 9007199254740994)
        self.assertEqual(self.signature.read_bytes(), b"new signature")

    def test_remote_failure_does_not_publish(self):
        run = self.publish("remote failure")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("raw offline", run.stdout)
        self.assertFalse(self.catalogue.exists())
        self.assertFalse(self.signature.exists())

    def test_signature_replacement_failure_restores_existing_catalogue(self):
        self.catalogue.write_bytes(b'{"sequence":41}')
        self.signature.write_bytes(b"original signature")
        run = self.publish("signature locked")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("installing components.json.sig failed", run.stdout)
        self.assertNotIn("verify called", run.stdout)
        self.assertEqual(self.catalogue.read_bytes(), b'{"sequence":41}')
        self.assertEqual(self.signature.read_bytes(), b"original signature")
        self.assertEqual(list(self.catalogue.parent.glob(".publish-*")), [])

    def test_verification_failure_removes_new_pair(self):
        run = self.publish("verification failure")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("the signed catalogue does not verify", run.stdout)
        self.assertFalse(self.catalogue.exists())
        self.assertFalse(self.signature.exists())

    def test_failed_rollback_keeps_backup(self):
        self.catalogue.write_bytes(b'{"sequence":41}')
        self.signature.write_bytes(b"original signature")
        run = self.publish("rollback blocked")
        self.assertEqual(run.returncode, 1, run.stdout + run.stderr)
        self.assertIn("rollback failed, recovery files remain", run.stdout)
        self.assertEqual(self.catalogue.read_bytes(), b'{"sequence":41}')
        backup, = self.catalogue.parent.glob(".publish-*/components.json.sig.previous")
        self.assertEqual(backup.read_bytes(), b"original signature")
