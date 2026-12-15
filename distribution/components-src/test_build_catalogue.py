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

    def test_checked_in_tables_build_to_explicit_output(self):
        subprocess.run([sys.executable, "-I", self.builder, self.output], check=True, capture_output=True)
        generated = json.loads(self.output.read_bytes())
        self.assertEqual(generated["product"], "yue2-studio")
        self.assertTrue(generated["engines"])
        self.assertEqual(generated["adapter_catalog"], json.loads((build_catalogue.ROOT / "config" / "adapter-catalog.json").read_bytes()))

    def assemble(self, engines):
        (self.sources / "engines.json").write_text(json.dumps({"engines": engines}), encoding="utf-8")
        with (
            patch.multiple(build_catalogue, HERE=self.sources, ROOT=self.root),
            patch.object(sys, "argv", [str(self.builder), str(self.output)]),
            redirect_stdout(io.StringIO()),
        ):
            build_catalogue.main()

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
                              cwd=self.root, capture_output=True, text=True)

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
