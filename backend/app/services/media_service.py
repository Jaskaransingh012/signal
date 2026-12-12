import codecs
import json
import math
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from app.core.config import UPLOAD_DIR

CHUNK = 65536


class DatabaseAttachmentResponse(FileResponse):
    """Serve stored bytes with the same Range and disposition behavior as disk files."""

    def __init__(self, data: bytes, **kwargs):
        super().__init__("", **kwargs)
        self.data = data

    async def __call__(self, scope, receive, send):
        with TemporaryDirectory(dir=UPLOAD_DIR) as directory:
            path = Path(directory) / "attachment"
            await run_in_threadpool(path.write_bytes, self.data)
            self.path = path
            # The response owns the temporary file, even on a disconnected client.
            extensions = dict(scope.get("extensions", {}))
            extensions.pop("http.response.pathsend", None)
            await super().__call__({**scope, "extensions": extensions}, receive, send)


BLOCKED = {
    ".exe",
    ".sh",
    ".bat",
    ".js",
    ".mjs",
    ".cjs",
    ".html",
    ".htm",
    ".xhtml",
    ".svg",
    ".php",
    ".cmd",
    ".ps1",
    ".msi",
}
MIME = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "audio/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/wav": ".wav",
    "audio/mpeg": ".mp3",
    "application/pdf": ".pdf",
    "application/zip": ".zip",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "text/plain": ".txt",
    "text/csv": ".csv",
    "application/json": ".json",
}
TEXT_MIMES = {
    ".txt": "text/plain",
    ".csv": "text/csv",
    ".json": "application/json",
}
VOICE_MIME_ALIASES = {"video/webm": "audio/webm"}


def filename(raw: str | None) -> str:
    value = (raw or "attachment").replace("\\", "/").split("/")[-1]
    value = re.sub(r"[\x00-\x1f\x7f]", "", value).strip(" .")
    if len(value) > 120:
        suffix = Path(value).suffix
        if suffix and len(suffix) < 20:
            stem = value[: 120 - len(suffix)].rstrip(" .")
            value = f"{stem or 'attachment'}{suffix}"[:120]
        else:
            value = value[:120].rstrip(" .")
    return value or "attachment"


def _inspect(
    data: bytes, name: str, requested: str, final: bool = True
) -> tuple[str, codecs.IncrementalDecoder | None]:
    extension = Path(name).suffix.lower()
    if extension in BLOCKED:
        raise HTTPException(400, "File type is blocked")
    mime = None
    decoder: codecs.IncrementalDecoder | None = None
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        mime = "image/png"
    elif data.startswith(b"\xff\xd8\xff"):
        mime = "image/jpeg"
    elif data.startswith((b"GIF87a", b"GIF89a")):
        mime = "image/gif"
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        mime = "image/webp"
    elif data.startswith(b"\x1a\x45\xdf\xa3"):
        mime = "audio/webm"
    elif data.startswith(b"OggS"):
        mime = "audio/ogg"
    elif data[4:8] == b"ftyp":
        mime = "audio/mp4"
    elif data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        mime = "audio/wav"
    elif data.startswith(b"ID3") or (
        len(data) >= 2 and data[0] == 0xFF and data[1] & 0xFE in (0xFA, 0xF2, 0xE2)
    ):
        mime = "audio/mpeg"
    elif data.startswith(b"%PDF-"):
        mime = "application/pdf"
    elif data.startswith(b"PK\x03\x04"):
        mime = {
            ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }.get(extension, "application/zip")
    elif data and b"\x00" not in data and extension in TEXT_MIMES:
        candidate = codecs.getincrementaldecoder("utf-8")()
        try:
            candidate.decode(data, final=final)
        except UnicodeDecodeError:
            candidate = None
        if candidate is not None:
            mime = TEXT_MIMES[extension]
            decoder = candidate
    if (
        mime is None
        or mime not in MIME
        or ((requested == "image") != mime.startswith("image/"))
        or ((requested == "voice") != mime.startswith("audio/"))
        or (requested == "file" and (mime.startswith(("image/", "audio/"))))
    ):
        raise HTTPException(400, "Unsupported or mismatched file type")
    if requested == "image" and extension not in {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
    }:
        raise HTTPException(400, "Image extension does not match")
    if requested == "voice" and extension not in {
        "",  # A browser-default recorder can omit its MIME type and extension.
        ".webm",
        ".mkv",
        ".ogg",
        ".mp4",
        ".m4a",
        ".wav",
        ".mp3",
    }:
        raise HTTPException(400, "Audio extension does not match")
    if requested == "file" and extension != MIME[mime]:
        raise HTTPException(400, "Document extension does not match")
    return mime, decoder


def kind(data: bytes, name: str, requested: str) -> str:
    mime, _ = _inspect(data, name, requested, final=True)
    return mime


def waveform(value: str | None, requested: str) -> str | None:
    if requested != "voice":
        if value:
            raise HTTPException(400, "Waveform only applies to voice notes")
        return None
    if not value:
        return None
    try:
        parsed = json.loads(value)
    except (ValueError, TypeError) as exc:
        raise HTTPException(400, "Invalid waveform") from exc
    if (
        not isinstance(parsed, list)
        or not 10 <= len(parsed) <= 64
        or any(
            type(v) not in (int, float) or (type(v) is float and not math.isfinite(v))
            for v in parsed
        )
    ):
        raise HTTPException(400, "Invalid waveform")
    return json.dumps([round(max(0.05, min(1.0, v)), 3) for v in parsed])


def target(key: str) -> Path:
    root = UPLOAD_DIR.resolve()
    path = (root / key).resolve()
    if not path.is_relative_to(root):
        raise HTTPException(404, "Attachment unavailable")
    return path


async def save(upload: UploadFile, requested: str) -> tuple[str, str, str, int]:
    if requested not in {"image", "file", "voice"}:
        raise HTTPException(400, "Invalid attachment type")
    name = filename(upload.filename)
    limit = 5 * 1024 * 1024 if requested == "voice" else 10 * 1024 * 1024
    first = await upload.read(CHUNK)
    if not first:
        raise HTTPException(400, "Empty attachment")
    mime, text_decoder = _inspect(first, name, requested, final=False)
    if requested == "voice":
        declared = (upload.content_type or "").split(";", 1)[0].strip().lower()
        declared = VOICE_MIME_ALIASES.get(declared, declared)
        # Magic bytes determine the stored type, including for generic upload headers.
        if declared.startswith("audio/") and declared in MIME and declared != mime:
            raise HTTPException(400, "Unsupported or mismatched file type")
    key = str(uuid4()) + MIME[mime]
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = target(key)
    size = 0
    try:
        with path.open("xb") as output:
            os.chmod(path, 0o600)
            chunk = first
            while chunk:
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, "Attachment exceeds size limit")
                if text_decoder is not None and chunk is not first:
                    if b"\x00" in chunk:
                        raise HTTPException(400, "Unsupported or mismatched file type")
                    try:
                        text_decoder.decode(chunk, final=False)
                    except UnicodeDecodeError as exc:
                        raise HTTPException(
                            400, "Unsupported or mismatched file type"
                        ) from exc
                output.write(chunk)
                chunk = await upload.read(CHUNK)
            if text_decoder is not None:
                try:
                    text_decoder.decode(b"", final=True)
                except UnicodeDecodeError as exc:
                    raise HTTPException(
                        400, "Unsupported or mismatched file type"
                    ) from exc
            output.flush()
            os.fsync(output.fileno())
        if not size:
            raise HTTPException(400, "Empty attachment")
        return key, name, mime, size
    except BaseException:
        path.unlink(missing_ok=True)
        raise
