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
from pathlib import Path


CHUNK = 1024 * 1024
WINDOWS_DEVICE = re.compile(r"(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])", re.IGNORECASE)
DOS_VOLUME_LABEL = 0x08
ZIP_NON_FILE = (DOS_VOLUME_LABEL | stat.FILE_ATTRIBUTE_DIRECTORY
                | stat.FILE_ATTRIBUTE_DEVICE | stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _check_name(name, seen):
    if (not isinstance(name, str) or not name or name.endswith((".", " "))
            or re.search(r'[\x00-\x1f\ud800-\udfff<>:"/\\|?*]', name)
            or WINDOWS_DEVICE.fullmatch(name.partition(".")[0].rstrip(" "))):
        raise ValueError(f"unsafe file name: {name!r}")
    key = unicodedata.normalize("NFC", unicodedata.normalize("NFD", name).casefold())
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


def _deflated_digest(source, entry):
    # ZipExtFile can report EOF on a truncated DEFLATE block even with a valid
    # length and CRC. Check the stream terminator as well as the payload.
    decoder = zlib.decompressobj(-zlib.MAX_WBITS)
    remaining = entry.compress_size
    digest = hashlib.sha256()
    crc = size = 0
    while remaining:
        block = source.read(min(remaining, CHUNK))
        if not block:
            raise ValueError("short ZIP stream")
        remaining -= len(block)
        while block:
            data = decoder.decompress(block, CHUNK)
            size += len(data)
            if size > entry.file_size or decoder.unused_data:
                raise ValueError("unexpected data in ZIP stream")
            digest.update(data)
            crc = zlib.crc32(data, crc)
            block = decoder.unconsumed_tail
    if not decoder.eof or not size or size != entry.file_size or crc != entry.CRC:
        raise ValueError(f"invalid deflated file: {entry.orig_filename!r}")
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
            if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) or entry.flag_bits & 1:
                raise ValueError(f"unsupported ZIP entry: {name!r}")
            # open validates the local header and positions source at the payload.
            with archive.open(entry) as member:
                if entry.compress_type == zipfile.ZIP_DEFLATED:
                    contents[name] = _deflated_digest(source, entry)
                elif entry.file_size == entry.compress_size:
                    contents[name] = _digest(member, entry.file_size, name)
                else:
                    raise ValueError("invalid stored ZIP size")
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
                if entry.pax_headers.get("path", entry.name) != entry.name:
                    raise ValueError("invalid PAX file name")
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
    """Preserve the previous pick order, inserting new tar versions before their aliases."""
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
    extra = sorted(contents.keys() - required)
    if read_contents is _tar_contents:
        # extract_named_local takes the first exact OR version-prefix match.
        def order(name):
            base = re.sub(r"(?:\.[0-9]+)+$", "", name)
            if base.endswith(".so") or ".so." in base:
                return base, -len(name), name
            return name, 0, name

        extra.sort(key=order)
        positions = {name: index for index, name in enumerate(required)}
        slots = [[] for _ in range(len(required) + 1)]
        # Extras precede the required name in each slot. More specific versions
        # sort first and inherit all the same prefix constraints.
        for name in extra + required:
            slot = positions.get(name, len(required))
            prefix = name
            while re.search(r"\.[0-9]+$", prefix):
                prefix = prefix.rsplit(".", 1)[0]
                if prefix in positions and (prefix.endswith(".so") or ".so." in prefix):
                    if name in positions and positions[prefix] < positions[name]:
                        raise ValueError(f"{prefix} would hide {name} during installation")
                    slot = min(slot, positions[prefix])
            slots[slot].append(name)
        pick = [name for group in slots for name in group]
    else:
        pick = required + extra
    return {"sha256": digest, "bytes": before.st_size, "pick": pick,
            "contents": {name: contents[name] for name in pick}}
