"""Симметричное шифрование секретных API-токенов провайдеров алгоритмом Fernet."""

import base64
import hashlib
import os
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken

ENC_PREFIX = "fernet:v1:"


def mask_token(token: Optional[str]) -> str:
    """Возвращает безопасно замаскированное представление токена для UI и логов."""
    raw = (token or "").strip()
    if not raw:
        return "не задан"
    if len(raw) <= 8:
        return "••••"
    return f"{raw[:4]}••••••••{raw[-4:]}"


class ProviderTokenCipher:
    """Инкапсулирует симметричное шифрование и расшифровку токенов Fernet."""

    def __init__(self, secret_key: Optional[str] = None) -> None:
        raw_secret = (
            secret_key
            or os.getenv("DNS_MANAGER_SECRET_KEY")
            or os.getenv("AEGIS_SECRET_KEY")
            or os.getenv("DJANGO_SECRET_KEY")
            or os.getenv("ADMIN_TOKEN")
            or "dns-manager-standalone-dev-secret-key"
        )
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            raw_secret.encode("utf-8"),
            b"dns-manager-provider-token-v1",
            100_000,
        )
        self._fernet = Fernet(base64.urlsafe_b64encode(derived))

    @staticmethod
    def is_encrypted(value: Optional[str]) -> bool:
        return isinstance(value, str) and value.startswith(ENC_PREFIX)

    def encrypt(self, plaintext: Optional[str]) -> str:
        val = (plaintext or "").strip()
        if not val:
            return ""
        if self.is_encrypted(val):
            return val
        cipher = self._fernet.encrypt(val.encode("utf-8")).decode("ascii")
        return f"{ENC_PREFIX}{cipher}"

    def decrypt(self, stored: Optional[str]) -> str:
        val = (stored or "").strip()
        if not val:
            return ""
        if not self.is_encrypted(val):
            return val
        payload = val[len(ENC_PREFIX):]
        try:
            return self._fernet.decrypt(payload.encode("ascii")).decode("utf-8")
        except InvalidToken as exc:
            raise ValueError("Не удалось расшифровать токен DNS-провайдера (ключ шифрования изменён)") from exc
