"""Интеграционные тесты REST API /api/helpdesk для ByteBurners Hosting."""
import time
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.api.helpdesk as helpdesk_module
from app.core.auth import get_current_user
from app.core.database import Base
from app.models.models import (
    AppDeployment,
    Cluster,
    Domain,
    ExternalAgentNode,
    HelpDeskMessage,
    HelpDeskTicket,
    Project,
    ProjectMember,
    User,
    UserBucket,
    UserDatabase,
    UserMailbox,
    UserVolume,
    VMTask,
)


def _build_test_env():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSession = sessionmaker(autocommit=False, autoflush=False, expire_on_commit=False, bind=engine)
    Base.metadata.create_all(
        bind=engine,
        tables=[
            User.__table__,
            Project.__table__,
            ProjectMember.__table__,
            Cluster.__table__,
            VMTask.__table__,
            AppDeployment.__table__,
            UserDatabase.__table__,
            UserBucket.__table__,
            UserVolume.__table__,
            UserMailbox.__table__,
            ExternalAgentNode.__table__,
            Domain.__table__,
            HelpDeskTicket.__table__,
            HelpDeskMessage.__table__,
        ],
    )

    db = TestingSession()
    ivan = User(username="student_ivan", password_hash="x", role="student", max_vcpus=4, max_ram_mb=8192)
    anna = User(username="student_anna", password_hash="x", role="student", max_vcpus=4, max_ram_mb=4096)
    admin = User(username="admin", password_hash="x", role="admin", max_vcpus=999, max_ram_mb=999999)
    teacher = User(username="teacher_petrov", password_hash="x", role="admin", max_vcpus=64, max_ram_mb=131072)
    db.add_all([ivan, anna, admin, teacher])
    db.commit()
    db.refresh(ivan)
    db.refresh(anna)
    db.refresh(admin)
    db.refresh(teacher)

    vm1 = VMTask(name="ivan-ubuntu-01", os_type="ubuntu", cpu_cores=2, memory_gb=4, disk_gb=20, owner_id=ivan.id, status="Running", static_ip="172.20.0.15")
    db.add(vm1)
    db.commit()
    db.refresh(vm1)

    db.add(AppDeployment(name="ivan-web-app", repo_url="https://github.com/example/app", stack="compose", app_port=3000, vm_id=vm1.id, vm_name=vm1.name, owner_id=ivan.id, status="Running"))
    db.add(UserDatabase(db_name="ivan_pg", db_type="postgres", db_user="u", db_password="p", associated_vm_id=vm1.id, owner_id=ivan.id))
    db.add(UserBucket(bucket_name="ivan-s3", access_key="a", secret_key="s", purpose="user", owner_id=ivan.id))
    db.add(UserVolume(name="ivan-lvm-data", size_gb=25, attached_vm_id=vm1.id, status="Attached", owner_id=ivan.id))
    db.add(Cluster(name="ivan-l2-cluster", network_name="ivan-net", status="Active", owner_id=ivan.id))
    db.add(UserMailbox(email="dev@ivan.ru", password_hash="h", quota_mb=500, owner_id=ivan.id))
    db.add(ExternalAgentNode(machine_id="m-ivan-1", hostname="edge-ivan-01", display_name="Edge Server 01", ip_address="10.10.0.5", owner_id=ivan.id, status="Online"))
    db.add(Domain(domain="app.ivan.ru", target_type="vm", target_id=vm1.id, target_port=8080, owner_id=ivan.id, ssl_ok=True, ssl_status="active"))
    db.commit()
    db.close()

    state = {"user": ivan}
    app = FastAPI()
    app.include_router(helpdesk_module.router, prefix="/api/helpdesk")
    app.dependency_overrides[get_current_user] = lambda: state["user"]

    orig_session_local = helpdesk_module.SessionLocal
    helpdesk_module.SessionLocal = TestingSession

    return TestClient(app), state, {"ivan": ivan, "anna": anna, "admin": admin, "teacher": teacher}, orig_session_local


def test_helpdesk_full_lifecycle_rbac_and_sla_pause():
    client, state, users, orig_session = _build_test_env()
    try:
        # 1. Клиент получает все свои реальные работающие сервисы хостинга
        res = client.get("/api/helpdesk/resources")
        assert res.status_code == 200
        res_items = res.json()["resources"]
        kinds = {r["kind"] for r in res_items}
        assert {
            "vm",
            "deployment",
            "database",
            "s3",
            "volume",
            "cluster",
            "domain",
            "mail",
            "external_server",
            "quota",
            "general",
        }.issubset(kinds)
        dep_item = next(r for r in res_items if r["kind"] == "deployment")
        assert dep_item["name"] == "ivan-web-app"
        assert dep_item["vmName"] == "ivan-ubuntu-01"
        assert dep_item["rawId"] >= 1
        specialists = res.json()["specialists"]
        assert {s["username"] for s in specialists} == {"admin", "teacher_petrov"}
        teacher_spec = next(s for s in specialists if s["username"] == "teacher_petrov")
        assert teacher_spec["roleLabel"] == "Преподаватель"

        # 2. Администратор не создаёт новые клиентские тикеты (403 Forbidden)
        state["user"] = users["admin"]
        admin_create = client.post("/api/helpdesk/tickets", json={
            "title": "Проверка запрета для админа",
            "description": "Администратор только отвечает на обращения клиентов.",
            "category": "vm_compute",
            "priority": "normal",
            "resource": {"kind": "general", "id": "general", "name": "Общий вопрос"},
            "tagsRaw": "",
        })
        assert admin_create.status_code == 403
        state["user"] = users["ivan"]

        # 3. Запрет критического приоритета на запрос квоты для студента
        bad_quota = client.post("/api/helpdesk/tickets", json={
            "title": "Хочу больше ядер процессора",
            "description": "Нужно увеличить лимит ядер для тестового стенда кластера.",
            "category": "quota_billing",
            "priority": "critical",
            "resource": {"kind": "quota", "id": "q1", "name": "Квота", "requestedDelta": "+4 vCPU"},
            "tagsRaw": "quota",
        })
        assert bad_quota.status_code == 422

        # 3. Успешное создание тикета Иваном (без выбора специалиста -> уходит наименее загруженному `admin` при 0/0)
        created_resp = client.post("/api/helpdesk/tickets", json={
            "title": "Высокая загрузка диска на ВМ ivan-ubuntu-01",
            "description": "После обновления пакетов резко выросло время отклика диска и SSH.",
            "category": "vm_compute",
            "priority": "high",
            "resource": {"kind": "vm", "id": "vm-1", "name": "ivan-ubuntu-01"},
            "tagsRaw": "vm, disk",
        })
        assert created_resp.status_code == 201
        ticket = created_resp.json()
        ticket_id = ticket["id"]
        assert ticket["code"].startswith("HD-")
        assert ticket["status"] == "new"
        assert ticket["assigneeUsername"] == "admin"

        # 4. Повторное создание идентичного открытого тикета блокируется
        dup_resp = client.post("/api/helpdesk/tickets", json={
            "title": "Высокая загрузка диска на ВМ ivan-ubuntu-01",
            "description": "Дублирующий текст описания более пятнадцати символов.",
            "category": "vm_compute",
            "priority": "high",
            "resource": {"kind": "vm", "id": "vm-1", "name": "ivan-ubuntu-01"},
            "tagsRaw": "",
        })
        assert dup_resp.status_code == 422

        # 5. Другой студент (Анна) не видит тикет Ивана и получает 403 при обращении напрямую
        state["user"] = users["anna"]
        assert client.get("/api/helpdesk/tickets").json()["tickets"] == []
        assert client.post(f"/api/helpdesk/tickets/{ticket_id}/messages", json={"body": "Привет", "isInternal": False}).status_code == 403

        # 6. Клиент Иван не может перевести свой тикет в `in_progress`
        state["user"] = users["ivan"]
        assert client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={"nextStatus": "in_progress"}).status_code == 403

        # 7. Админ берёт в работу, пишет скрытую инженерную заметку и ставит на паузу `waiting_customer`
        state["user"] = users["admin"]
        r_prog = client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={"nextStatus": "in_progress"})
        assert r_prog.status_code == 200
        assert r_prog.json()["status"] == "in_progress"

        r_note = client.post(f"/api/helpdesk/tickets/{ticket_id}/messages", json={
            "body": "Скрытая заметка для дежурной смены: проверить smartctl на ноде.",
            "isInternal": True,
        })
        assert r_note.status_code == 200
        assert any(m["isInternal"] for m in r_note.json()["messages"])

        r_wait = client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={
            "nextStatus": "waiting_customer",
            "comment": "Пришлите вывод iostat -xz 1 5",
        })
        assert r_wait.status_code == 200
        assert r_wait.json()["status"] == "waiting_customer"
        assert r_wait.json()["slaPausedAt"] is not None

        time.sleep(0.02)

        # 8. Иван не видит скрытую заметку админа, а его ответ автоматически возвращает тикет в `in_progress` и снимает паузу SLA
        state["user"] = users["ivan"]
        ivan_list = client.get("/api/helpdesk/tickets").json()["tickets"]
        assert len(ivan_list) == 1
        assert all(not m["isInternal"] for m in ivan_list[0]["messages"])

        r_reply = client.post(f"/api/helpdesk/tickets/{ticket_id}/messages", json={
            "body": "Отправляю статистику iostat, утилизация 96%.",
            "isInternal": False,
        })
        assert r_reply.status_code == 200
        assert r_reply.json()["status"] == "in_progress"
        assert r_reply.json()["slaPausedAt"] is None
        assert r_reply.json()["slaPausedTotalMs"] >= 0

        # 9. Админ не может перевести в `resolved` без резолюции >= 15 символов
        state["user"] = users["admin"]
        assert client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={
            "nextStatus": "resolved",
            "resolutionSummary": "Ок",
        }).status_code == 422

        r_res = client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={
            "nextStatus": "resolved",
            "resolutionSummary": "Сброшен лимит IOPS старого профиля и мигрирован том на NVMe-пул.",
        })
        assert r_res.status_code == 200
        assert r_res.json()["status"] == "resolved"

        # 10. Клиент подтверждает решение и закрывает тикет с оценкой 5/5
        state["user"] = users["ivan"]
        r_close = client.patch(f"/api/helpdesk/tickets/{ticket_id}/status", json={
            "nextStatus": "closed",
            "satisfactionRating": 5,
        })
        assert r_close.status_code == 200
        assert r_close.json()["status"] == "closed"
        assert r_close.json()["satisfactionRating"] == 5
        # 11. Проверка эндпоинта состояния БД (/api/helpdesk/health) и запрета кэширования
        health = client.get("/api/helpdesk/health")
        assert health.status_code == 200
        assert health.json()["connected"] is True
        assert health.json()["ticketsCount"] == 1
        assert health.json()["messagesCount"] >= 2

        tickets_resp = client.get("/api/helpdesk/tickets")
        assert "no-store" in tickets_resp.headers.get("cache-control", "")
        assert tickets_resp.json()["connected"] is True

        # 12. Привязка/смена живого сервиса на обращении и проверка прав доступа
        state["user"] = users["anna"]
        assert client.patch(
            f"/api/helpdesk/tickets/{ticket_id}/resource",
            json={"resource": dep_item},
        ).status_code == 403

        state["user"] = users["ivan"]
        relink_resp = client.patch(
            f"/api/helpdesk/tickets/{ticket_id}/resource",
            json={"resource": dep_item},
        )
        assert relink_resp.status_code == 200
        assert relink_resp.json()["resource"]["kind"] == "deployment"
        assert relink_resp.json()["resource"]["name"] == "ivan-web-app"

        # 13. Удаление обращения: чужой клиент получает 403, автор удаляет своё, админ удаляет любое
        state["user"] = users["anna"]
        assert client.delete(f"/api/helpdesk/tickets/{ticket_id}").status_code == 403

        state["user"] = users["ivan"]
        del_own = client.delete(f"/api/helpdesk/tickets/{ticket_id}")
        assert del_own.status_code == 200
        assert del_own.json()["deleted"] is True
        assert client.get("/api/helpdesk/tickets").json()["tickets"] == []

        # 14. После удаления БД пуста (admin: 0, teacher_petrov: 0):
        # - 1-я заявка без специалиста -> admin (теперь admin: 1, teacher_petrov: 0)
        # - 2-я заявка без специалиста -> teacher_petrov (0 < 1; теперь 1 : 1)
        # - 3-я заявка с явным выбором teacher_petrov -> teacher_petrov (теперь admin: 1, teacher_petrov: 2)
        # - 4-я заявка без специалиста -> admin (1 < 2)
        state["user"] = users["anna"]
        t1 = client.post("/api/helpdesk/tickets", json={
            "title": "Первая заявка при равной нулевой очереди специалистов",
            "description": "Поле специалиста не указано — при 0:0 назначается основной админ.",
            "category": "deployment_ci",
            "priority": "normal",
            "resource": {"kind": "general", "id": "general", "name": "Общий вопрос"},
            "tagsRaw": "",
        })
        assert t1.status_code == 201
        assert t1.json()["assigneeUsername"] == "admin"

        t2 = client.post("/api/helpdesk/tickets", json={
            "title": "Вторая заявка без выбора улетает свободному преподавателю",
            "description": "У admin уже 1 заявка, а у teacher_petrov — 0 заявок.",
            "category": "vm_compute",
            "priority": "normal",
            "resource": {"kind": "general", "id": "general", "name": "Общий вопрос"},
            "tagsRaw": "",
        })
        assert t2.status_code == 201
        assert t2.json()["assigneeUsername"] == "teacher_petrov"

        state["user"] = users["ivan"]
        t3_explicit = client.post("/api/helpdesk/tickets", json={
            "title": "Явный выбор преподавателя клиентом при создании обращения",
            "description": "Клиент явно выбрал teacher_petrov из выпадающего списка.",
            "category": "vm_compute",
            "priority": "low",
            "resource": {"kind": "vm", "id": "vm-1", "name": "ivan-ubuntu-01"},
            "tagsRaw": "",
            "preferredAssignee": "teacher_petrov",
        })
        assert t3_explicit.status_code == 201
        assert t3_explicit.json()["assigneeUsername"] == "teacher_petrov"

        t4_auto = client.post("/api/helpdesk/tickets", json={
            "title": "Автоматический баланс нагрузки при занятом преподавателе",
            "description": "У teacher_petrov 2 активные заявки, у admin — 1, поэтому уходит к admin.",
            "category": "database_storage",
            "priority": "normal",
            "resource": {"kind": "database", "id": "db-1", "name": "ivan_pg", "engine": "postgresql"},
            "tagsRaw": "",
        })
        assert t4_auto.status_code == 201
        assert t4_auto.json()["assigneeUsername"] == "admin"

        state["user"] = users["admin"]
        for tid_to_del in [t1.json()["id"], t2.json()["id"], t3_explicit.json()["id"], t4_auto.json()["id"]]:
            del_by_admin = client.delete(f"/api/helpdesk/tickets/{tid_to_del}")
            assert del_by_admin.status_code == 200
            assert del_by_admin.json()["deleted"] is True
        assert client.get("/api/helpdesk/health").json()["ticketsCount"] == 0
        assert client.get("/api/helpdesk/health").json()["messagesCount"] == 0

        # 15. Прямой онлайн-чат (/api/helpdesk/chats):
        # Студент пишет сразу во всплывающий чат без выбора/создания тикетов,
        # а преподаватель или админ мгновенно отвечает во вкладке «Чат»
        state["user"] = users["ivan"]
        r_chat1 = client.post("/api/helpdesk/chats/messages", json={
            "body": "Привет! Не могу найти строку подключения к моей базе PostgreSQL.",
        })
        assert r_chat1.status_code == 200
        chat_data = r_chat1.json()
        chat_id = chat_data["id"]
        assert chat_data["studentUsername"] == "student_ivan"
        assert chat_data["assigneeUsername"] == "admin"
        assert chat_data["awaitingSupport"] is True
        assert len(chat_data["messages"]) == 1

        # Живой чат не засоряет очередь формальных SLA-заявок (/api/helpdesk/tickets)
        assert client.get("/api/helpdesk/tickets").json()["tickets"] == []
        health_with_chat = client.get("/api/helpdesk/health").json()
        assert health_with_chat["ticketsCount"] == 0
        assert health_with_chat["chatsCount"] == 1

        # Другой студент не видит чужой чат и не может его удалить
        state["user"] = users["anna"]
        assert client.get("/api/helpdesk/chats").json()["threads"] == []
        assert client.delete(f"/api/helpdesk/chats/{chat_id}").status_code == 403
        assert client.patch(f"/api/helpdesk/chats/{chat_id}/assign", json={"assigneeUsername": "admin"}).status_code == 403

        # Второй студент пишет в чат — т.к. у admin уже есть 1 неотвеченный чат, диалог уходит к teacher_petrov
        r_chat2 = client.post("/api/helpdesk/chats/messages", json={
            "body": "Подскажите, как привязать поддомен к приложению?",
        })
        assert r_chat2.status_code == 200
        assert r_chat2.json()["assigneeUsername"] == "teacher_petrov"

        # Преподаватель открывает вкладку «Чат», видит оба диалога и сразу отвечает студенту
        state["user"] = users["teacher"]
        chats_for_staff = client.get("/api/helpdesk/chats")
        assert chats_for_staff.status_code == 200
        assert "no-store" in chats_for_staff.headers.get("cache-control", "")
        assert len(chats_for_staff.json()["threads"]) == 2

        r_reply = client.post("/api/helpdesk/chats/messages", json={
            "threadId": chat_id,
            "body": "Откройте карточку вашей БД во вкладке «Базы данных» — там готовый DSN.",
        })
        assert r_reply.status_code == 200
        assert r_reply.json()["awaitingSupport"] is False
        assert len(r_reply.json()["messages"]) == 2
        assert r_reply.json()["messages"][1]["authorRole"] == "admin"

        # Переназначение специалиста в чате и очистка чатов
        r_assign = client.patch(
            f"/api/helpdesk/chats/{chat_id}/assign",
            json={"assigneeUsername": "teacher_petrov"},
        )
        assert r_assign.status_code == 200
        assert r_assign.json()["assigneeUsername"] == "teacher_petrov"

        for cid in [chat_id, r_chat2.json()["id"]]:
            assert client.delete(f"/api/helpdesk/chats/{cid}").status_code == 200
        assert client.get("/api/helpdesk/chats").json()["threads"] == []
    finally:
        helpdesk_module.SessionLocal = orig_session
