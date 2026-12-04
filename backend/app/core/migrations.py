"""Единый список идемпотентных миграций схемы БД.

Используется и стартовым хуком FastAPI (main.py), и скриптом run_migrations.py,
чтобы набор ALTER-выражений не расходился между ними.
"""
import logging

from sqlalchemy import text

logger = logging.getLogger("app.core.migrations")

MIGRATION_STATEMENTS = [
    "ALTER TABLE user_buckets ADD COLUMN IF NOT EXISTS purpose VARCHAR NOT NULL DEFAULT 'user';",
    "UPDATE user_buckets SET purpose = 'backup' WHERE (bucket_name LIKE 'aegis-backups-%' OR bucket_name = 'database-backups') AND purpose != 'backup';",
    # vm_tasks
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS iso_url VARCHAR;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS cluster_id INTEGER;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS disk_read_mbs INTEGER DEFAULT 0;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS disk_write_mbs INTEGER DEFAULT 0;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS disk_read_iops INTEGER DEFAULT 0;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS disk_write_iops INTEGER DEFAULT 0;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS ports_config VARCHAR;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS firewall_rules VARCHAR;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS cloud_init_template VARCHAR;",
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS custom_user_data TEXT;",
    # Переименования старых колонок
    """DO $$
    BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='user_databases' AND column_name='name') THEN
            ALTER TABLE user_databases RENAME COLUMN name TO db_name;
        END IF;
    END $$;""",
    """DO $$
    BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='user_buckets' AND column_name='name') THEN
            ALTER TABLE user_buckets RENAME COLUMN name TO bucket_name;
        END IF;
    END $$;""",
    # owner_id для пользовательских ресурсов
    "ALTER TABLE user_databases ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    "ALTER TABLE user_buckets ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    "ALTER TABLE user_volumes ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    "ALTER TABLE user_mailboxes ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    "ALTER TABLE clusters ADD COLUMN IF NOT EXISTS owner_id INTEGER;",
    # SSH bastion / jump host для внешних серверов
    "ALTER TABLE external_servers ADD COLUMN IF NOT EXISTS bastion_host VARCHAR;",
    "ALTER TABLE external_servers ADD COLUMN IF NOT EXISTS bastion_port INTEGER DEFAULT 22;",
    "ALTER TABLE external_servers ADD COLUMN IF NOT EXISTS bastion_username VARCHAR;",
    "ALTER TABLE external_servers ADD COLUMN IF NOT EXISTS bastion_password VARCHAR;",
    # SSH-ключи для ВМ
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS ssh_key VARCHAR;",
    # Стабильный IP на мосту br-vms
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS static_ip VARCHAR;",
    # Пароль из кастомного cloud-init (деплои, маркетплейс) — шифрованный
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS vm_password VARCHAR;",
    # Подтверждение владения доменом (TXT-челлендж) и проверка выпуска SSL-сертификата
    "ALTER TABLE domains ADD COLUMN IF NOT EXISTS verification_token VARCHAR;",
    "ALTER TABLE domains ADD COLUMN IF NOT EXISTS ownership_ok BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE domains ADD COLUMN IF NOT EXISTS ssl_ok BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE domains ADD COLUMN IF NOT EXISTS ssl_status VARCHAR DEFAULT 'pending';",
    "ALTER TABLE domains ADD COLUMN IF NOT EXISTS ssl_error TEXT;",
    # Проекты (RBAC): привязка ресурсов к проекту
    "ALTER TABLE vm_tasks ADD COLUMN IF NOT EXISTS project_id INTEGER;",
    "ALTER TABLE user_databases ADD COLUMN IF NOT EXISTS project_id INTEGER;",
    "ALTER TABLE app_deployments ADD COLUMN IF NOT EXISTS project_id INTEGER;",
    "ALTER TABLE user_buckets ADD COLUMN IF NOT EXISTS project_id INTEGER;",
    # Двухфакторная аутентификация (TOTP)
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret VARCHAR;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN DEFAULT FALSE;",
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_backup_codes TEXT;",
    # Подробная диагностика ошибок в журнале аудита и таблица уведомлений хостинга
    "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS error_location VARCHAR;",
    "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS error_message TEXT;",
    "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS details TEXT;",
    """CREATE TABLE IF NOT EXISTS system_notifications (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMP DEFAULT NOW(),
        owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        username VARCHAR,
        level VARCHAR NOT NULL DEFAULT 'info',
        category VARCHAR NOT NULL DEFAULT 'system',
        title VARCHAR NOT NULL,
        message TEXT,
        operation VARCHAR,
        location VARCHAR,
        details TEXT,
        dedup_key VARCHAR,
        is_read BOOLEAN DEFAULT FALSE
    );""",
    # Вкладка «Данные»: гостевые реквизиты инспекции и кэш глубоких слепков архитектуры узлов
    """CREATE TABLE IF NOT EXISTS vm_inspection_credentials (
        id SERIAL PRIMARY KEY,
        node_key VARCHAR UNIQUE NOT NULL,
        protocol VARCHAR NOT NULL DEFAULT 'auto',
        host_override VARCHAR,
        port INTEGER,
        username VARCHAR NOT NULL DEFAULT 'Administrator',
        password TEXT NOT NULL,
        updated_at TIMESTAMP DEFAULT NOW()
    );""",
    """CREATE TABLE IF NOT EXISTS node_architecture_snapshots (
        node_key VARCHAR PRIMARY KEY,
        os_family VARCHAR,
        collector_method VARCHAR,
        status VARCHAR NOT NULL DEFAULT 'ok',
        error TEXT,
        data TEXT NOT NULL DEFAULT '{}',
        collected_at TIMESTAMP DEFAULT NOW()
    );""",
    """CREATE TABLE IF NOT EXISTS external_agent_tokens (
        id SERIAL PRIMARY KEY,
        token VARCHAR UNIQUE NOT NULL,
        label VARCHAR NOT NULL DEFAULT 'Основной ключ агента',
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TIMESTAMP DEFAULT NOW(),
        last_used_at TIMESTAMP
    );""",
    """CREATE TABLE IF NOT EXISTS external_agent_nodes (
        id SERIAL PRIMARY KEY,
        machine_id VARCHAR UNIQUE NOT NULL,
        hostname VARCHAR NOT NULL,
        display_name VARCHAR,
        ip_address VARCHAR,
        os_family VARCHAR NOT NULL DEFAULT 'linux',
        os_name VARCHAR,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        issues_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR NOT NULL DEFAULT 'Online',
        last_seen_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
    );""",
]


async def apply_migrations(conn):
    """Применяет миграции в рамках открытого async-соединения SQLAlchemy."""
    for stmt in MIGRATION_STATEMENTS:
        try:
            await conn.execute(text(stmt))
        except Exception as e:
            logger.warning(f"Миграция не применилась ({stmt.splitlines()[0]}...): {e}")


async def encrypt_legacy_secrets(db):
    """Разовая миграция данных: шифрует секреты, сохранённые в открытом виде
    до внедрения app.core.crypto."""
    from sqlalchemy import select
    from app.core.crypto import encrypt_secret, is_encrypted
    from app.models.models import ExternalServer, UserDatabase, UserBucket

    encrypted = 0
    for model, field in ((ExternalServer, "password"), (UserDatabase, "db_password"), (UserBucket, "secret_key")):
        res = await db.execute(select(model))
        for row in res.scalars().all():
            value = getattr(row, field)
            if value and not is_encrypted(value):
                setattr(row, field, encrypt_secret(value))
                encrypted += 1
    if encrypted:
        await db.commit()
        logger.info(f"Зашифровано {encrypted} секретов, хранившихся в открытом виде.")
