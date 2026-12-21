import gzip
import hashlib
import io
import re
import stat
import struct
import tarfile
import tempfile
import unittest
import zipfile
import zlib
from pathlib import Path
from unittest.mock import patch

from recipe_inventory import inventory


class RecipeInventoryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def make_zip(self, files, compression=zipfile.ZIP_DEFLATED):
        path = self.root / "windows.zip"
        with zipfile.ZipFile(path, "w", compression=compression) as archive:
            for name, data in files:
                archive.writestr(name, data)
        return path

    def make_tar(self, files):
        path = self.root / "server.tar.gz"
        with tarfile.open(path, "w:gz") as archive:
            for name, data in files:
                entry = name if isinstance(name, tarfile.TarInfo) else tarfile.TarInfo(name)
                entry.size = len(data)
                archive.addfile(entry, io.BytesIO(data))
        return path

    def assert_inventory(self, path, marker, required, files, pick):
        raw = path.read_bytes()
        expected = {
            "bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "pick": pick,
            "contents": {name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
        }
        for _ in range(2):
            self.assertEqual(inventory(path, marker, required), expected)
        self.assertEqual(path.read_bytes(), raw)
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_zip_keeps_prior_order_and_adds_marker_and_extras_once(self):
        files = {
            "z.dll": b"new library",
            "LICENSE": b"notice\r\n",
            "ace-server.exe": bytes(range(256)) * 4097,
            "old.dll": b"kept library",
            "NOTICE": b"attribution",
        }
        pick = ["old.dll", "LICENSE", "NOTICE", "ace-server.exe", "z.dll"]
        for entries in (files.items(), reversed(files.items())):
            path = self.make_zip(entries)
            self.assert_inventory(path, "ace-server.exe", ["old.dll", "LICENSE"], files, pick)

    def test_tar_flat_and_dot_prefix(self):
        for prefix, library in (("", "lib.dylib"), ("./", "lib.so")):
            with self.subTest(prefix=prefix):
                files = {library: b"\x00\xff", "LICENSE": b"terms", "ace-server": b"server"}
                entries = []
                if prefix:
                    root = tarfile.TarInfo("./")
                    root.type = tarfile.DIRTYPE
                    entries.append((root, b""))
                entries.extend((prefix + name, data) for name, data in files.items())
                path = self.make_tar(entries)
                self.assert_inventory(path, "ace-server", ["ace-server", "LICENSE"], files,
                                      ["ace-server", "LICENSE", library])

    def test_marker_and_every_required_name_must_match_exactly(self):
        for make in (self.make_zip, self.make_tar):
            path = make([("server", b"binary"), ("LICENSE", b"terms"), ("lib", b"library")])
            for marker, required in (
                ("", []), ("Server", []), ("missing", ["lib"]), ("server", ["lib", "NOTICE"]),
                ("server", ["LICENSE", "other.dll"]), ("server", ["license"]),
                ("server", ["lib", "lib"]), ("server", ["lib", "LIB"]), ("server", ["./lib"]),
            ):
                with self.subTest(path=path, marker=marker, required=required):
                    with self.assertRaises(ValueError):
                        inventory(path, marker, required)

    def test_reject_unsafe_or_empty_extra_files(self):
        for make in (self.make_zip, self.make_tar):
            for name in (".", "..", "/file", "../file", "dir/file", "C:file", "file:stream",
                         "file.", "file ", "nul", "CON.txt", "com1 .dll", "Lpt²", "CONOUT$",
                         "bad?", "bad*", "bad|", 'bad"', "bad<", "bad>", "bad\n"):
                with self.subTest(format=make.__name__, name=name):
                    path = make([("server", b"ok"), (name, b"bad")])
                    with self.assertRaises(ValueError):
                        inventory(path, "server", [])
            path = make([("server", b"ok"), ("empty", b"")])
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_zip_uses_original_name_before_platform_cleanup(self):
        for name in (b"a\\b", b"a\0b"):
            path = self.make_zip([("server", b"ok"), ("a-b", b"bad")])
            path.write_bytes(path.read_bytes().replace(b"a-b", name))
            with self.assertRaises(ValueError):
                inventory(path, "server", [])
        path = self.make_zip([("server", b"ok"), ("./extra", b"bad")])
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

    def test_tar_only_one_optional_prefix_and_root(self):
        for name in ("", "./", "././extra", "./../extra", ".//extra", r"a\b"):
            with self.subTest(name=name):
                path = self.make_tar([("server", b"ok"), (name, b"bad")])
                with self.assertRaises(ValueError):
                    inventory(path, "server", [])
        root = tarfile.TarInfo("./")
        root.type = tarfile.DIRTYPE
        path = self.make_tar([(root, b""), ("server", b"ok"), (root, b"")])
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

    def test_duplicates_and_normalized_collisions(self):
        for make in (self.make_zip, self.make_tar):
            for first, second in (("LIB", "lib"), ("straße", "STRASSE"), ("é", "e\u0301")):
                path = make([("server", b"ok"), (first, b"a"), (second, b"b")])
                with self.assertRaises(ValueError):
                    inventory(path, "server", [])
        duplicate = [("server", b"a"), ("server", b"b")]
        with self.assertWarns(UserWarning):
            path = self.make_zip(duplicate)
        with self.assertRaises(ValueError):
            inventory(path, "server", [])
        for second in ("server", "./server", "./SERVER"):
            path = self.make_tar([("server", b"a"), (second, b"b")])
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_zip_rejects_links_devices_and_directories(self):
        for attributes in (stat.S_IFLNK << 16, stat.S_IFCHR << 16, stat.S_IFDIR << 16,
                           stat.FILE_ATTRIBUTE_REPARSE_POINT, stat.FILE_ATTRIBUTE_DIRECTORY):
            entry = zipfile.ZipInfo("extra")
            entry.external_attr = attributes
            path = self.make_zip([("server", b"ok"), (entry, b"server")])
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_tar_rejects_links_devices_and_directories(self):
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.BLKTYPE,
                     tarfile.FIFOTYPE, tarfile.DIRTYPE):
            entry = tarfile.TarInfo("extra")
            entry.type = kind
            entry.linkname = "server"
            path = self.make_tar([("server", b"ok"), (entry, b"")])
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_zip_crc_and_actual_length(self):
        payload = b"server payload"
        path = self.make_zip([("server", payload)], zipfile.ZIP_STORED)
        path.write_bytes(path.read_bytes().replace(payload, b"broken payload"))
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

        path = self.make_zip([("server", payload)])
        raw = bytearray(path.read_bytes())
        directory = raw.index(b"PK\x01\x02")
        for size in (len(payload) + 1, len(payload) - 1):
            crc = zlib.crc32(payload[:size])
            for offset in (14, directory + 16):
                struct.pack_into("<I", raw, offset, crc)
                struct.pack_into("<I", raw, offset + 8, size)
            path.write_bytes(raw)
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_tar_checks_gzip_trailer_and_member_length(self):
        path = self.make_tar([("server", b"ok")])
        raw = path.read_bytes()
        decoded = gzip.decompress(raw)
        for damaged in (raw[:-1], raw[:-8], raw[:-8] + bytes(8), gzip.compress(decoded[:513]),
                        gzip.compress(decoded[:1024]), gzip.compress(decoded[:1536])):
            path.write_bytes(damaged)
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_bad_later_tar_header_cannot_hide_an_extra_file(self):
        path = self.make_tar([("server", b"ok"), ("extra", b"\0")])
        decoded = bytearray(gzip.decompress(path.read_bytes()))
        decoded[1024] ^= 1
        path.write_bytes(gzip.compress(decoded))
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

    def test_only_installer_zip_methods(self):
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            with self.subTest(method=method):
                path = self.make_zip([("server", b"binary")], method)
                with self.assertRaises(ValueError):
                    inventory(path, "server", [])

    def test_deflate_requires_complete_stream_not_just_crc(self):
        path = self.make_zip([("server", b"binary")])
        data = bytearray(path.read_bytes())
        offset = 30 + len("server")
        self.assertEqual(data[offset] & 1, 1)
        data[offset] &= 0xfe
        path.write_bytes(data)
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

    def test_tar_names_must_be_flat_utf8_before_pax_cleanup(self):
        entry = tarfile.TarInfo("server")
        entry.pax_headers = {"path": "server/"}
        for name in (entry, "extra\udcff"):
            with self.subTest(name=name):
                path = self.make_tar([(name, b"binary")])
                with self.assertRaises(ValueError):
                    inventory(path, "server" if name is entry else name, [])
        path = self.make_tar([("server", b"binary"), ("α\u0345\u0301", b"a"), ("α\u0301\u0345", b"b")])
        with self.assertRaises(ValueError):
            inventory(path, "server", [])

    def test_tar_versioned_libraries_match_exactly_before_soname_fallback(self):
        names = ["libggml.so.0.29.0", "libggml.so.0", "libggml.so"]
        path = self.make_tar([("server", b"binary")] + [(name, b"data") for name in reversed(names)])
        self.assertEqual(inventory(path, "server", ["server"])["pick"], ["server", *names])
        self.assertEqual(inventory(path, "server", ["server", "libggml.so.0"])["pick"],
                         ["server", *names])
        self.assertEqual(inventory(path, "server", names)["pick"], [*names, "server"])

    def test_tar_rejects_conflicting_required_versions(self):
        required = ["libggml.so.0", "server", "libggml.so.0.29.0"]
        path = self.make_tar([(name, name.encode()) for name in required])
        with self.assertRaisesRegex(ValueError, r"libggml\.so\.0 would hide libggml\.so\.0\.29\.0"):
            inventory(path, "server", required)

    def test_tar_inserts_versions_before_earliest_required_alias(self):
        prior = ["libggml-base.so.0", "server", "libggml.so.1", "libggml-base.so", "libggml.so"]
        expected = [
            "libggml-base.so.0.29.0", "libggml-base.so.0.29", "libggml-base.so.0.9",
            "libggml-base.so.0", "server",
            "libggml.so.1.2.0", "libggml.so.1.2", "libggml.so.1", "libggml-base.so",
            "libggml.so.10", "libggml.so", "LICENSE", "libggml.so.1.debug",
        ]
        files = {name: name.encode() for name in expected}
        for entries in (files.items(), reversed(files.items())):
            path = self.make_tar(entries)
            required = prior.copy()
            result = inventory(path, "server", required)
            pick = result["pick"]
            self.assertEqual(required, prior)
            self.assertEqual([name for name in pick if name in prior], prior)
            self.assertEqual(pick, expected)
            self.assertEqual(list(result["contents"]), pick)
            for name, data in files.items():
                first = next(candidate for candidate in pick if candidate == name or (
                    (candidate.endswith(".so") or ".so." in candidate)
                    and re.fullmatch(re.escape(candidate) + r"(?:\.[0-9]+)+", name)))
                self.assertEqual(first, name)
                self.assertEqual(result["contents"][first], hashlib.sha256(data).hexdigest())

    def test_unsupported_format_and_bad_archives(self):
        raw = self.make_zip([("server", b"ok")]).read_bytes()
        for name, data in (("server.rar", raw), ("server.tar.gz", raw),
                           ("server.zip", b"not zip"), ("empty.zip", b"")):
            path = self.root / name
            path.write_bytes(data)
            with self.assertRaises(ValueError):
                inventory(path, "server", [])

    def test_archive_changed_during_read(self):
        path = self.make_zip([("server", b"ok")])
        open_member = zipfile.ZipFile.open

        def change_archive(archive, entry):
            with path.open("r+b") as stream:
                stream.seek(10)
                stream.write(b"\xff\xff")
            return open_member(archive, entry)

        with patch.object(zipfile.ZipFile, "open", change_archive):
            with self.assertRaisesRegex(ValueError, "archive changed"):
                inventory(path, "server", [])
