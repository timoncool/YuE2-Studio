"""Build the flat file inventory of a local recipe server release."""

import gzip
import hashlib
import os
import re
import stat
import tarfile
import unicodedata
import zipfile
import zlib
from copy import copy
from pathlib import Path


CHUNK = 1024 * 1024
WINDOWS_DEVICE = re.compile(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])", re.IGNORECASE)
DOS_VOLUME_LABEL = 0x08
ZIP_NON_FILE = (DOS_VOLUME_LABEL | stat.FILE_ATTRIBUTE_DIRECTORY
                | stat.FILE_ATTRIBUTE_DEVICE | stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _check_name(name, seen):
    if (not isinstance(name, str) or not name or name.endswith((".", " "))
            or re.search(r'[\x00-\x1f<>:"/\\|?*]', name)
            or WINDOWS_DEVICE.fullmatch(name.partition(".")[0].rstrip(" "))):
        raise ValueError(f"unsafe file name: {name!r}")
    key = unicodedata.normalize("NFC", name.casefold())
    if key in seen:
        raise ValueError(f"duplicate file name: {name!r}")
    seen.add(key)


def _digest(stream, expected, name):
    digest = hashlib.sha256()
    size = 0
    while chunk := stream.read(CHUNK):
        size += len(chunk)
        digest.update(chunk)
    if not size or size != expected:
        raise ValueError(f"{name}: expected {expected} bytes, read {size}; files must be nonempty")
    return digest.hexdigest()


def _zip_contents(source):
    contents = {}
    seen = set()
    with zipfile.ZipFile(source) as archive:
        for entry in archive.infolist():
            name = entry.orig_filename
            _check_name(name, seen)
            mode = stat.S_IFMT(entry.external_attr >> 16)
            if mode not in (0, stat.S_IFREG) or entry.external_attr & ZIP_NON_FILE:
                raise ValueError(f"not a regular ZIP file: {name!r}")
            # ZipExtFile otherwise cuts off at file_size, even if the stream expands further.
            probe = copy(entry)
            probe.file_size += 1
            with archive.open(probe) as member:
                contents[name] = _digest(member, entry.file_size, name)
    return contents


class _StrictTarInfo(tarfile.TarInfo):
    @classmethod
    def frombuf(cls, buf, encoding, errors):
        # TarFile.next treats malformed headers after the first member as end of archive.
        try:
            return super().frombuf(buf, encoding, errors)
        except tarfile.EOFHeaderError:
            raise
        except tarfile.HeaderError as error:
            raise ValueError(f"invalid tar header: {error}") from error


def _tar_contents(source):
    contents = {}
    seen = set()
    root_seen = False
    with gzip.GzipFile(fileobj=source, mode="rb") as decoded:
        with tarfile.open(fileobj=decoded, mode="r:", tarinfo=_StrictTarInfo) as archive:
            for entry in archive:
                if entry.isdir() and entry.name == "." and not entry.size and not root_seen:
                    root_seen = True
                    continue
                if entry.type not in (tarfile.REGTYPE, tarfile.AREGTYPE) or entry.issparse():
                    raise ValueError(f"not a regular tar file: {entry.name!r}")
                name = entry.name.removeprefix("./")
                _check_name(name, seen)
                with archive.extractfile(entry) as member:
                    contents[name] = _digest(member, entry.size, name)
        # tar stops at its first end block, before gzip checks its trailer.
        if decoded.read(tarfile.BLOCKSIZE) != bytes(tarfile.BLOCKSIZE):
            raise ValueError("incomplete tar end marker")
        while chunk := decoded.read(CHUNK):
            if chunk.strip(b"\0"):
                raise ValueError("unexpected data after the tar end marker")
    return contents


def _identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def inventory(path: Path, marker: str, required: list[str]) -> dict:
    """Keep the previous pick order and append all other files in name order."""
    if path.name.endswith(".zip"):
        read_contents = _zip_contents
    elif path.name.endswith(".tar.gz"):
        read_contents = _tar_contents
    else:
        raise ValueError(f"unsupported archive: {path}")

    expected = set()
    for name in required:
        _check_name(name, expected)
    if marker not in required:
        _check_name(marker, expected)

    with path.open("rb", buffering=0) as source:
        before = os.fstat(source.fileno())
        digest = _digest(source, before.st_size, path)
        source.seek(0)
        try:
            contents = read_contents(source)
        except (zipfile.BadZipFile, tarfile.TarError, gzip.BadGzipFile, EOFError, zlib.error) as error:
            raise ValueError(f"invalid archive {path}: {error}") from error
        source.seek(0)
        if (_digest(source, before.st_size, path) != digest
                or _identity(os.fstat(source.fileno())) != _identity(before)
                or _identity(path.stat()) != _identity(before)):
            raise ValueError(f"archive changed while reading: {path}")

    missing = {marker, *required} - contents.keys()
    if missing:
        raise ValueError(f"missing files: {sorted(missing)}")
    pick = required + sorted(contents.keys() - required)
    return {"sha256": digest, "bytes": before.st_size, "pick": pick,
            "contents": {name: contents[name] for name in pick}}
