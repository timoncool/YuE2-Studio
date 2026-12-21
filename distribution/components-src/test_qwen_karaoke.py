import json
import sys
import tempfile
import unittest
from pathlib import Path, PureWindowsPath
from unittest.mock import patch

import build_catalogue


class QwenKaraokeTest(unittest.TestCase):
    def test_recognizer_and_aligner_in_full_catalogue(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "candidate.json"
            with patch.object(sys, "argv", [build_catalogue.__file__, str(output)]):
                build_catalogue.main()
            files = json.loads(output.read_bytes())["files"]

        for file_id in ("crisperwhisper-turbo", "parakeet-tdt-int8", "parakeet-ultra-int8"):
            self.assertIn(file_id, files)

        source = "https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/3c1b13f7af7c29d14e312acf62679025cc67b01e/"
        folder = "models/qwen3-karaoke"
        expected = {
            "qwen3-asr-06b-q8": (
                "Qwen3-ASR 0.6B Q8_0",
                "Qwen3-ASR-0.6B-GGUF/qwen3-asr-0.6b-q8_0.gguf",
                1151279968,
                "5c53bbb9a6b2ade85c16c290c560658ca18b78a23c323378528f1f945683fcbe",
            ),
            "qwen3-align-06b-q8": (
                "Qwen3 ForcedAligner 0.6B Q8_0",
                "Qwen3-ForcedAligner-0.6B-GGUF/qwen3-forced-aligner-0.6b-q8_0.gguf",
                1142622368,
                "d37d7be5f34ee71a495fe7f391267f1cab88e91b7b7b257df07061eecdea936e",
            ),
        }
        for file_id, (label, remote, size, digest) in expected.items():
            with self.subTest(file_id=file_id):
                self.assertEqual(files[file_id], {
                    "label": label,
                    "kind": "model",
                    "url": source + remote,
                    "bytes": size,
                    "sha256": digest,
                    "path": f"{folder}/{Path(remote).name}",
                })

        paths = {file_id: PureWindowsPath(entry["path"]) for file_id, entry in files.items()}
        self.assertEqual(len({paths[file_id].name.casefold() for file_id in expected}), 2)
        in_folder = {file_id for file_id, path in paths.items() if path.parent == PureWindowsPath(folder)}
        self.assertEqual(in_folder, set(expected))
