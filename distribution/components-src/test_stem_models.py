import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import build_catalogue


class StemModelsTest(unittest.TestCase):
    def test_stem_weights_in_full_catalogue(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "candidate.json"
            with patch.object(sys, "argv", [build_catalogue.__file__, str(output)]):
                build_catalogue.main()
            files = json.loads(output.read_bytes())["files"]

        self.assertIn("htdemucs-6s", files)
        self.assertIn("roformer", files)
        release = "https://github.com/timoncool/YuE2-Studio/releases/download/stem-models-ae9df7c0/"
        expected = {
            "deformer_s": (
                "DeFormer S (F32)", "models/deformer/deformer-s-f32.gguf", 184104032,
                "cd45b82c0a51b1c74b00f8a188b24607d3e6e4814da34ec16d81a0eb28059ff6",
            ),
            "deformer_m": (
                "DeFormer M (F32)", "models/deformer/deformer-m-f32.gguf", 610025632,
                "cf2daec7d46ea20008fb5ead2f1d1bfcdf3a90969f4c6a024677daad62ba5b25",
            ),
            "bs_roformer_sw": (
                "BS-RoFormer SW (F16)", "models/bs-roformer-sw/bs-roformer-sw-f16.gguf", 349607616,
                "c475e6fbdf3fa5a056d808035afe5d77e1d1fb45acaa06e678dbc2092ed1c86a",
            ),
        }
        for file_id, (label, path, size, digest) in expected.items():
            with self.subTest(file_id=file_id):
                entry = files[file_id]
                self.assertGreater(entry["bytes"], 0)
                self.assertRegex(entry["sha256"], r"^[0-9a-f]{64}$")
                self.assertEqual(entry, {
                    "label": label,
                    "kind": "model",
                    "url": release + Path(path).name,
                    "bytes": size,
                    "sha256": digest,
                    "path": path,
                })

        for field in ("url", "path"):
            self.assertEqual(len({files[file_id][field] for file_id in expected}), 3, field)
