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


REPOSITORY = ("https://huggingface.co/scragnog/ACE-Music-V1-Flash-GGUF/resolve/"
              "8a6eb3204b38ac4929d7508afd66509e77cbbcf0/")
EXPECTED = {
    "flash-latent-encoder-roman-v2-f16": (
        "flash-latent-encoder-roman-v2-f16.gguf", 156178912,
        "5420d7b1830d09284d7cd31d7ffb71c019378751676684a0df36d675c8acd6f4",
    ),
    "flash-spec-encoder-license": (
        "flash-spec-encoder-LICENSE", 11558,
        "1eb85fc97224598dad1852b5d6483bbcf0aa8608790dcc657a5a2a761ae9c8c6",
    ),
    "flash-spec-encoder-notice": (
        "flash-spec-encoder-NOTICE", 506,
        "f8f09bf8217ad8bdb1ae8c5011e62a6b0c5533873fa056ad50afb87cd8ea47cc",
    ),
}


class FlashRomanTest(unittest.TestCase):
    def build(self, sources, output):
        with (
            patch.object(build_catalogue, "HERE", sources),
            patch.object(sys, "argv", [build_catalogue.__file__, str(output)]),
            redirect_stdout(io.StringIO()),
        ):
            build_catalogue.main()
        return json.loads(output.read_bytes())

    def test_roman_v2_only_adds_three_optional_files(self):
        with tempfile.TemporaryDirectory(dir=build_catalogue.HERE) as directory:
            root = Path(directory)
            sources = root / "sources"
            sources.mkdir()
            for table in build_catalogue.HERE.glob("*.json"):
                shutil.copyfile(table, sources / table.name)
            generated = self.build(sources, root / "candidate.json")

            training = sources / "training.json"
            snapshot = json.loads(training.read_bytes())
            for file_id in EXPECTED:
                del snapshot["files"][file_id]
            training.write_text(json.dumps(snapshot), encoding="utf-8")
            baseline = self.build(sources, root / "baseline.json")

        files = generated["files"]
        self.assertEqual(files.keys() - baseline["files"].keys(), EXPECTED.keys())
        for file_id, (filename, size, digest) in EXPECTED.items():
            with self.subTest(file_id=file_id):
                entry = files[file_id]
                self.assertEqual(entry["kind"], "model")
                self.assertIn("ACE Music v1 Flash", entry["label"])
                self.assertIn("AceSpecEncoder V2 by romananderson", entry["label"])
                self.assertIn("(F16)", entry["label"])
                self.assertEqual(entry["url"], REPOSITORY + filename)
                self.assertEqual(entry["path"], "models/flash-training/" + filename)
                self.assertEqual(entry["bytes"], size)
                self.assertEqual(entry["sha256"], digest)
                for field in ("url", "path", "sha256"):
                    matches = [key for key, other in files.items() if other[field] == entry[field]]
                    self.assertEqual(matches, [file_id], field)
                for section in ("sets", "engines"):
                    self.assertNotIn(file_id, json.dumps(generated[section]))

        self.assertEqual(files["flash-latent-encoder-ms2-f16"]["sha256"],
                         "1c5679aa031211eac451891e30ea0c722cd26b6ca081530556d7eac58faddba5")
        self.assertEqual(files["ace-flash-am-encoder-bf16"]["sha256"],
                         "9eb002ed36e5c1c58210701e3c8079450ec1abb583deae7d0e5ac25a1b305947")
        for file_id in EXPECTED:
            del files[file_id]
        self.assertEqual(generated, baseline)
