import json
import math
import mimetypes
import os
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from app.core.config import MAX_VOICE_BYTES, UPLOAD_DIR, settings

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


ACTIVE_EXTENSIONS = {".html", ".htm", ".svg", ".js", ".mjs", ".xml", ".xhtml"}
ACTIVE_MIMES = {
    "text/html",
    "image/svg+xml",
    "text/javascript",
    "application/javascript",
    "application/xhtml+xml",
    "application/xml",
    "text/xml",
}
GENERIC_MIME = "application/octet-stream"
VOICE_MIMES = {"audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/mpeg"}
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


def classify(data: bytes, name: str, requested: str, content_type: str | None):
    declared = (content_type or "").partition(";")[0].strip().lower()
    extension = Path(name).suffix.lower()
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        raster = "image/png"
    elif data.startswith(b"\xff\xd8\xff"):
        raster = "image/jpeg"
    elif data.startswith((b"GIF87a", b"GIF89a")):
        raster = "image/gif"
    elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        raster = "image/webp"
    else:
        raster = None

    if requested == "voice":
        if data.startswith(b"\x1a\x45\xdf\xa3"):
            audio = "audio/webm"
        elif data.startswith(b"OggS"):
            audio = "audio/ogg"
        elif data[4:8] == b"ftyp":
            audio = "audio/mp4"
        elif data[:4] == b"RIFF" and data[8:12] == b"WAVE":
            audio = "audio/wav"
        elif data.startswith(b"ID3") or (
            len(data) >= 2 and data[0] == 0xFF and data[1] & 0xFE in (0xFA, 0xF2, 0xE2)
        ):
            audio = "audio/mpeg"
        else:
            raise HTTPException(400, "Unsupported or mismatched voice recording")
        declared = VOICE_MIME_ALIASES.get(declared, declared)
        if declared in VOICE_MIMES and declared != audio:
            raise HTTPException(400, "Unsupported or mismatched voice recording")
        return "voice", audio
    if requested == "image" and raster and extension not in ACTIVE_EXTENSIONS:
        return "image", raster
    if (
        not re.fullmatch(r"[a-z0-9!#$&^_.+-]+/[a-z0-9!#$&^_.+-]+", declared)
        or len(declared) > 100
        or declared == GENERIC_MIME
    ):
        declared = mimetypes.guess_type(name)[0] or GENERIC_MIME
    return "file", download_mime(name, raster or declared)


def download_mime(name: str, mime: str) -> str:
    if Path(name).suffix.lower() in ACTIVE_EXTENSIONS or mime in ACTIVE_MIMES:
        return GENERIC_MIME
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


def s3_key(conversation_id: str, name: str) -> str:
    # The conversation ID comes from the authorized database row.
    suffix = Path(name).suffix.lower()
    extension = suffix if re.fullmatch(r"\.[a-z0-9]{1,16}", suffix) else ""
    return f"attachments/{conversation_id}/{uuid4()}{extension}"


async def save(
    upload: UploadFile, requested: str, *, encrypted: bool = False, story: bool = False
) -> tuple[str, str, str, int, str]:
    if requested not in ({"image", "video"} if story else {"image", "file", "voice"}):
        raise HTTPException(400, "Invalid attachment type")
    name = filename(upload.filename)
    limit = (
        MAX_VOICE_BYTES
        if requested == "voice"
        else settings.max_file_size_mb * 1024 * 1024
    )
    first = await upload.read(CHUNK)
    if not first:
        raise HTTPException(400, "Empty attachment")
    if encrypted:
        if len(first) < 17:
            raise HTTPException(400, "Invalid encrypted attachment")
        name, actual_type, mime = "attachment", requested, GENERIC_MIME
        limit += 16  # AES-GCM authentication tag
    elif story and requested == "video":
        declared = (upload.content_type or "").split(";", 1)[0].strip().lower()
        if first.startswith(b"\x1a\x45\xdf\xa3") and declared in {
            "",
            GENERIC_MIME,
            "video/webm",
        }:
            mime = "video/webm"
        elif first[4:8] == b"ftyp" and declared in {
            "",
            GENERIC_MIME,
            "video/mp4",
            "video/quicktime",
        }:
            mime = "video/quicktime" if first[8:12] == b"qt  " else "video/mp4"
        else:
            raise HTTPException(400, "Unsupported story video")
        actual_type = "video"
    else:
        actual_type, mime = classify(first, name, requested, upload.content_type)
        if story and actual_type != "image":
            raise HTTPException(400, "Unsupported story image")
    key = str(uuid4())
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
                await run_in_threadpool(output.write, chunk)
                chunk = await upload.read(CHUNK)
        return key, name, mime, size, actual_type
    except BaseException:
        path.unlink(missing_ok=True)
        raise
