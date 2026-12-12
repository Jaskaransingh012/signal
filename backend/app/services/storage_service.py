from functools import lru_cache
from typing import BinaryIO

import boto3
from anyio import CancelScope
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from app.core.config import settings


class S3AttachmentResponse(StreamingResponse):
    def __init__(self, item, media_type: str, headers: dict):
        self.body = item["Body"]
        if "ContentLength" in item:
            headers["Content-Length"] = str(item["ContentLength"])
        content_range = item.get("ContentRange")
        if content_range:
            headers["Content-Range"] = content_range
        headers["Accept-Ranges"] = "bytes"
        super().__init__(
            self.body.iter_chunks(65536),
            status_code=206 if content_range else 200,
            media_type=media_type,
            headers=headers,
        )

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            with CancelScope(shield=True):
                await run_in_threadpool(self.body.close)


class AWSS3StorageService:
    def __init__(self, bucket, client):
        self.bucket = bucket
        self.client = client

    async def upload_file(
        self, storage_key: str, data: bytes | BinaryIO, content_type: str
    ):
        return await run_in_threadpool(
            self.client.put_object,
            Bucket=self.bucket,
            Key=storage_key,
            Body=data,
            ContentType=content_type,
            ServerSideEncryption="AES256",
        )

    async def get_object_stream(
        self, storage_key: str, range_header: str | None = None
    ):
        options = {"Range": range_header} if range_header else {}
        try:
            return await run_in_threadpool(
                self.client.get_object, Bucket=self.bucket, Key=storage_key, **options
            )
        except ClientError as exc:
            status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            if status == 404:
                raise HTTPException(404, "Attachment unavailable") from None
            if status == 416:
                raise HTTPException(416, "Range not satisfiable") from None
            raise

    async def delete_file(self, storage_key: str):
        await run_in_threadpool(
            self.client.delete_object, Bucket=self.bucket, Key=storage_key
        )

    def check_health(self) -> bool:
        try:
            self.client.head_bucket(Bucket=self.bucket)
        except (BotoCoreError, ClientError):
            return False
        return True


@lru_cache
def get_s3_storage():
    return AWSS3StorageService(
        settings.aws_s3_bucket,
        boto3.client(
            "s3",
            region_name=settings.aws_region,
            aws_access_key_id=settings.aws_access_key_id,
            aws_secret_access_key=settings.aws_secret_access_key,
            config=Config(
                # Use AWS even when a hosting integration supplies another S3 endpoint.
                ignore_configured_endpoint_urls=True,
                signature_version="s3v4",
                retries={"max_attempts": 3, "mode": "standard"},
                connect_timeout=5,
                read_timeout=15,
            ),
        ),
    )
