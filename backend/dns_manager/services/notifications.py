"""Подсистема оповещений об изменениях и сбоях синхронизации (паттерн Observer)."""

from abc import ABC, abstractmethod
import logging
import smtplib
from email.message import EmailMessage
from typing import Any, Callable, Dict, List, Optional
import httpx

from ..domain.models import DnsEvent

logger = logging.getLogger("dns_manager.notifications")


class BaseNotifier(ABC):
    """Абстрактный канал отправки уведомлений о событиях DNS."""

    channel_name: str = "base"

    @abstractmethod
    def send(self, event: DnsEvent) -> bool:
        """Отправляет уведомление в целевой канал и возвращает признак успеха."""


class InAppNotifier(BaseNotifier):
    """Внутрисистемный канал уведомлений (колокольчик и карточка сбоя в веб-интерфейсе)."""

    channel_name = "in_app"

    def __init__(self, notification_repo: Optional[Any] = None) -> None:
        self._repo = notification_repo
        self.events: List[DnsEvent] = []

    def send(self, event: DnsEvent) -> bool:
        self.events.append(event)
        if self._repo is not None:
            try:
                self._repo.save_notification(event)
            except Exception as exc:
                logger.warning("InAppNotifier failed to persist event: %s", exc)
                return False
        return True


class EmailNotifier(BaseNotifier):
    """Канал отправки уведомлений о сбоях синхронизации по электронной почте (SMTP)."""

    channel_name = "email"

    def __init__(
        self,
        smtp_host: str = "",
        smtp_port: int = 587,
        sender: str = "dns-manager@aegis.local",
        recipients: Optional[List[str]] = None,
        send_fn: Optional[Callable[[EmailMessage], None]] = None,
    ) -> None:
        self.smtp_host = smtp_host
        self.smtp_port = smtp_port
        self.sender = sender
        self.recipients = list(recipients or [])
        self._send_fn = send_fn
        self.sent_messages: List[Dict[str, Any]] = []

    def send(self, event: DnsEvent) -> bool:
        if not self.recipients and self._send_fn is None:
            return False
        msg = EmailMessage()
        msg["Subject"] = f"[DNS Manager · {event.severity.upper()}] {event.title}"
        msg["From"] = self.sender
        msg["To"] = ", ".join(self.recipients or ["admin@localhost"])
        msg.set_content(
            f"Зона: {event.zone_name}\n"
            f"Событие: {event.event_type}\n"
            f"Попыток API: {event.attempts}\n"
            f"HTTP-код: {event.http_status or '—'}\n\n"
            f"{event.message}\n"
        )
        try:
            if self._send_fn is not None:
                self._send_fn(msg)
            elif self.smtp_host:
                with smtplib.SMTP(self.smtp_host, self.smtp_port, timeout=5) as smtp:
                    smtp.send_message(msg)
            self.sent_messages.append(
                {"zone": event.zone_name, "title": event.title, "severity": event.severity}
            )
            return True
        except Exception as exc:
            logger.warning("EmailNotifier error: %s", exc)
            return False


class WebhookTelegramNotifier(BaseNotifier):
    """Канал отправки оповещений в Telegram или корпоративный Webhook."""

    channel_name = "webhook_telegram"

    def __init__(
        self,
        webhook_url: str = "",
        telegram_bot_token: str = "",
        telegram_chat_id: str = "",
        http_transport: Optional[httpx.BaseTransport] = None,
    ) -> None:
        self.webhook_url = webhook_url
        self.telegram_bot_token = telegram_bot_token
        self.telegram_chat_id = telegram_chat_id
        self._transport = http_transport
        self.deliveries: List[Dict[str, Any]] = []

    def send(self, event: DnsEvent) -> bool:
        text = (
            f"[{event.severity.upper()}] {event.title}\n"
            f"Зона: {event.zone_name} | Попыток: {event.attempts}\n"
            f"{event.message}"
        )
        payload = {
            "event_type": event.event_type,
            "severity": event.severity,
            "zone": event.zone_name,
            "title": event.title,
            "message": event.message,
            "attempts": event.attempts,
            "http_status": event.http_status,
            "text": text,
        }
        if not self.webhook_url and not (self.telegram_bot_token and self.telegram_chat_id):
            return False
        try:
            with httpx.Client(timeout=5.0, transport=self._transport) as client:
                if self.telegram_bot_token and self.telegram_chat_id:
                    tg_url = f"https://api.telegram.org/bot{self.telegram_bot_token}/sendMessage"
                    client.post(tg_url, json={"chat_id": self.telegram_chat_id, "text": text})
                if self.webhook_url:
                    client.post(self.webhook_url, json=payload)
            self.deliveries.append(payload)
            return True
        except Exception as exc:
            logger.warning("WebhookTelegramNotifier error: %s", exc)
            return False


class NotificationService:
    """Наблюдатель-диспетчер рассылки событий по всем зарегистрированным каналам."""

    def __init__(self, channels: Optional[List[BaseNotifier]] = None) -> None:
        self._channels: List[BaseNotifier] = list(channels or [])

    @property
    def channels(self) -> List[BaseNotifier]:
        return list(self._channels)

    def register(self, channel: BaseNotifier) -> None:
        self._channels.append(channel)

    def notify(self, event: DnsEvent) -> int:
        delivered = 0
        for ch in self._channels:
            try:
                if ch.send(event):
                    delivered += 1
            except Exception as exc:
                logger.warning("Notification channel %s failed: %s", ch.channel_name, exc)
        return delivered
