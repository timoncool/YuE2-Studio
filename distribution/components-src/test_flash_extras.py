import io
import json
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import build_catalogue


GGUF = ("https://huggingface.co/Serveurperso/ACE-Music-V1-Flash-GGUF/resolve/"
        "ecafd84bdfeb3335ef97736c56b1cd21bada8000/")
HOPPOUAI = ("https://huggingface.co/HoppouAI/ACE-Music-v1-Flash-LM-HoppouAI-LoRA/resolve/"
            "3869bb95420f49ead4959143ab5806507dddf36e/")
EXTRAS = "models/recipes/ace-music-native/extras/"
EXPECTED = {
    "ace-flash-am-encoder-bf16": (
        GGUF, "ACE-Music-V1-Flash-encoder-BF16.gguf", 156435712,
        "9eb002ed36e5c1c58210701e3c8079450ec1abb583deae7d0e5ac25a1b305947", "romananderson",
    ),
    "ace-flash-am-tokenizer-f32": (
        GGUF, "ACE-Music-V1-Flash-tokenizer-F32.gguf", 284742784,
        "4582010004cb36e02556042fce51c5e24f4f0c17f3b1786715b32f0a6407a8f8", "HoppouAI",
    ),
    "ace-flash-am-notice": (
        GGUF, "NOTICE", 1577,
        "7d77ffc4401834f23bd31970397e9369d6bd6db674aef552ab82dea3ce2b046c", "Serveurperso",
    ),
    "ace-flash-am-apache": (
        GGUF, "LICENSE-APACHE-2.0.txt", 11358,
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30", "Serveurperso",
    ),
    "ace-flash-hoppouai-v3": (
        HOPPOUAI, "hoppouai-flash-lm-lora.safetensors", 250113664,
        "e95c8477510869586d13d85cfadec9ee9ac976619775627a3aa4fc82d9d7912e", "HoppouAI",
    ),
    "ace-flash-hoppouai-notice": (
        HOPPOUAI, "NOTICE", 344,
        "3732f038225b5570b9f5f53ff71877961569bfb33a757fe0b360d7fca03627fc", "HoppouAI",
    ),
}


class FlashExtrasTest(unittest.TestCase):
    def build(self, sources, output):
        with (
            patch.object(build_catalogue, "HERE", sources),
            patch.object(sys, "argv", [build_catalogue.__file__, str(output)]),
            redirect_stdout(io.StringIO()),
        ):
            build_catalogue.main()
        return json.loads(output.read_bytes())

    def test_only_optional_files_added(self):
        with tempfile.TemporaryDirectory(dir=build_catalogue.HERE) as directory:
            root = Path(directory)
            original = root / "sources"
            original.mkdir()
            for table in build_catalogue.HERE.glob("*.json"):
                if table.name != "flash-extras.json":
                    shutil.copyfile(table, original / table.name)
            baseline = self.build(original, root / "baseline.json")
            generated = self.build(build_catalogue.HERE, root / "candidate.json")

        files = generated["files"]
        self.assertEqual(files.keys() - baseline["files"].keys(), EXPECTED.keys())
        for section in ("sets", "engines"):
            contents = json.dumps(generated[section])
            for file_id in EXPECTED:
                self.assertNotIn(file_id, contents)
        generated["files"] = {key: value for key, value in files.items() if key not in EXPECTED}
        self.assertEqual(generated, baseline)

        for file_id, (repo, filename, size, digest, author) in EXPECTED.items():
            with self.subTest(file_id=file_id):
                entry = files[file_id]
                folder = EXTRAS + ("hoppouai-v3/" if repo == HOPPOUAI else "")
                self.assertEqual(entry["kind"], "model")
                self.assertIn("ACE Music v1 Flash", entry["label"])
                self.assertIn(author, entry["label"])
                self.assertEqual(entry["url"], repo + filename)
                self.assertEqual(entry["path"], folder + filename)
                self.assertEqual(entry["bytes"], size)
                self.assertEqual(entry["sha256"], digest)

        license_paths = {
            "flash-training-license": "models/flash-training/LICENSE",
            "flash-hissyfilter-license": "models/recipes/hotstep-flash/flash-hissyfilter-LICENSE",
        }
        license_url = (
            "https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/resolve/"
            "8a6eb3204b38ac4929d7508afd66509e77cbbcf0/LICENSE"
        )
        license_sha256 = "a1a67b8bb86ac2b13a203a5029acf119c79b72f6e7c8715d848d5fe1316a4f16"
        for file_id, path in license_paths.items():
            with self.subTest(file_id=file_id):
                entry = files[file_id]
                self.assertEqual(entry["kind"], "model")
                self.assertEqual(entry["path"], path)
                self.assertEqual(entry["url"], license_url)
                self.assertEqual(entry["bytes"], 14145)
                self.assertEqual(entry["sha256"], license_sha256)

        for field in ("path", "sha256"):
            self.assertNotEqual(files["ace-flash-am-notice"][field],
                                files["ace-flash-hoppouai-notice"][field])
            unique_ids = (*EXPECTED, *license_paths) if field == "path" else EXPECTED
            for file_id in unique_ids:
                matches = [key for key, entry in files.items() if entry[field] == files[file_id][field]]
                self.assertEqual(matches, [file_id], field)

        def assert_license_pair(catalogue_files):
            matches = {key for key, entry in catalogue_files.items() if entry["sha256"] == license_sha256}
            self.assertEqual(matches, set(license_paths))

        assert_license_pair(files)
        duplicate = {**files["flash-training-license"], "path": EXTRAS + "LICENSE"}
        with self.assertRaises(AssertionError):
            assert_license_pair({**files, "third-license": duplicate})
