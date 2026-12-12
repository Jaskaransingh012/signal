import logging
import smtplib
import ssl
from email.message import EmailMessage
from typing import Protocol

import httpx
from fastapi import HTTPException

from app.core.config import settings


class OTPDeliveryService(Protocol):
    def accepts(self, identifier: str) -> bool: ...
    def send(self, identifier: str, code: str) -> None: ...


class TwilioSMSOTPProvider:
    def accepts(self, identifier: str) -> bool:
        return identifier.startswith("+")

    def send(self, identifier: str, code: str) -> None:
        config = settings.otp_credentials
        sid = config["TWILIO_ACCOUNT_SID"]
        httpx.post(
            f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Messages.json",
            auth=(sid, config["TWILIO_AUTH_TOKEN"]),
            data={
                "From": config["TWILIO_FROM_NUMBER"],
                "To": identifier,
                "Body": message(code),
            },
            timeout=5,
        ).raise_for_status()


class ResendEmailOTPProvider:
    def accepts(self, identifier: str) -> bool:
        return "@" in identifier

    def send(self, identifier: str, code: str) -> None:
        config = settings.otp_credentials
        httpx.post(
            "https://api.resend.com/emails",
            headers={"Authorization": "Bearer " + config["RESEND_API_KEY"]},
            json={
                "from": config["EMAIL_FROM"],
                "to": [identifier],
                "subject": "Your verification code",
                "text": message(code),
            },
            timeout=5,
        ).raise_for_status()


class SMTPOTPProvider(ResendEmailOTPProvider):
    def send(self, identifier: str, code: str) -> None:
        config = settings.otp_credentials
        email = EmailMessage()
        email["From"], email["To"] = config["EMAIL_FROM"], identifier
        email["Subject"] = "Your verification code"
        email.set_content(message(code))
        port = int(config["SMTP_PORT"])
        tls = ssl.create_default_context()
        if port == 465:
            with smtplib.SMTP_SSL(
                config["SMTP_HOST"], port, timeout=5, context=tls
            ) as smtp:
                self.deliver(smtp, email)
        else:
            with smtplib.SMTP(config["SMTP_HOST"], port, timeout=5) as smtp:
                smtp.starttls(context=tls)
                self.deliver(smtp, email)

    def deliver(self, smtp: smtplib.SMTP, email: EmailMessage) -> None:
        config = settings.otp_credentials
        smtp.login(config["SMTP_USERNAME"], config["SMTP_PASSWORD"])
        smtp.send_message(email)


class ConsoleOTPProvider:
    def accepts(self, identifier: str) -> bool:
        return settings.app_env != "production"

    def send(self, identifier: str, code: str) -> None:
        # This adapter reports an event only. Tests use an injected inbox.
        logging.getLogger(__name__).info(
            "OTP suppressed", extra={"event_name": "otp_console_delivery_suppressed"}
        )


def message(code: str) -> str:
    return f"Your verification code is {code}. It expires in 5 minutes."


def get_otp_delivery() -> OTPDeliveryService:
    return {
        "twilio": TwilioSMSOTPProvider,
        "resend": ResendEmailOTPProvider,
        "smtp": SMTPOTPProvider,
        "console": ConsoleOTPProvider,
    }[settings.otp_provider]()


def send_code(provider: OTPDeliveryService, identifier: str, code: str) -> None:
    try:
        provider.send(identifier, code)
    except (httpx.HTTPError, OSError, ValueError):
        logging.getLogger(__name__).warning(
            "OTP provider failed", extra={"event_name": "otp_provider_failure"}
        )
        raise HTTPException(503, "OTP delivery is unavailable") from None
