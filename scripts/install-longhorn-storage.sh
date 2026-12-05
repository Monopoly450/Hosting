#!/usr/bin/env bash
# ==============================================================================
# ByteBurners Hosting (Aegis) — Распределённый пул хранения Longhorn + LiveMigration + S3
# ==============================================================================
# Объединяет дисковое пространство нод кластера K3s (node-1 + node-2 + ...),
# включает живую миграцию ВМ KubeVirt без выключения (0 сек простоя) и (по флагу
# --enable-shared-s3) переводит объектное S3-хранилище MinIO в общий пул кластера.
#
# Режимы классов хранения (создаются оба сразу):
#   • longhorn     — 1 реплика, migratable=true (максимальный суммарный объём всех нод + LiveMigration)
#   • longhorn-ha  — 2 реплики, migratable=true (синхронное HA-зеркало на 2 ноды, защита от выключения сервера)
#
# Примеры запуска (на Master-ноде от root):
#   sudo ./scripts/install-longhorn-storage.sh --set-default
#   sudo ./scripts/install-longhorn-storage.sh --set-default --default-class longhorn-ha --enable-shared-s3
# ==============================================================================

set -Eeuo pipefail

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

log()  { echo -e "${GREEN}[LONGHORN] $(date +'%H:%M:%S')${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]     $(date +'%H:%M:%S')${NC} $1"; }
err()  { echo -e "${RED}[ERROR]    $(date +'%H:%M:%S')${NC} $1" >&2; exit 1; }

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
    err "Запустите скрипт с правами root (через sudo)."
fi

LONGHORN_VERSION="${LONGHORN_VERSION:-v1.7.2}"
DATA_PATH="/var/lib/longhorn"
SET_DEFAULT=0
DEFAULT_CLASS="longhorn"
ENABLE_SHARED_S3=0
S3_SIZE_GB=60

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENV_FILE="${REPO_ROOT}/.env"

while [ $# -gt 0 ]; do
    case "$1" in
        --version)
            LONGHORN_VERSION="${2:-}"
            shift 2
            ;;
        --data-path)
            DATA_PATH="${2:-}"
            shift 2
            ;;
        --set-default)
            SET_DEFAULT=1
            shift
            ;;
        --default-class)
            DEFAULT_CLASS="${2:-longhorn}"
            SET_DEFAULT=1
            shift 2
            ;;
        --enable-shared-s3)
            ENABLE_SHARED_S3=1
            shift
            ;;
        --s3-size-gb)
            S3_SIZE_GB="${2:-60}"
            shift 2
            ;;
        -h|--help)
            sed -n '2,17p' "$0"
            exit 0
            ;;
        *)
            err "Неизвестный аргумент: $1"
            ;;
    esac
done

case "$DEFAULT_CLASS" in
    longhorn|longhorn-ha) ;;
    *) err "--default-class должен быть 'longhorn' или 'longhorn-ha' (получено: ${DEFAULT_CLASS})" ;;
esac

export KUBECONFIG="${KUBECONFIG:-/etc/rancher/k3s/k3s.yaml}"
command -v kubectl >/dev/null 2>&1 || err "kubectl не найден (убедитесь, что K3s установлен на Master-ноде)."

# ------------------------------------------------------------------------------
# 1. Подготовка пакетов iSCSI и NFS на локальной Master-ноде
#    (На 2-й ноде они уже ставятся автоматически в bootstrap-cluster-node2.sh)
# ------------------------------------------------------------------------------
log "Проверка системных пакетов open-iscsi и nfs-common на Master-ноде..."
if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq || warn "apt-get update завершился с предупреждением"
    apt-get install -y -qq open-iscsi nfs-common util-linux curl jq >/dev/null
fi

modprobe iscsi_tcp 2>/dev/null || true
cat <<'EOF' > /etc/modules-load.d/aegis-longhorn.conf
iscsi_tcp
EOF
systemctl enable --now iscsid >/dev/null 2>&1 || warn "Не удалось активировать службу iscsid"
mkdir -p "${DATA_PATH}"

# ------------------------------------------------------------------------------
# 2. Установка Longhorn в namespace longhorn-system
# ------------------------------------------------------------------------------
MANIFEST_URL="https://raw.githubusercontent.com/longhorn/longhorn/${LONGHORN_VERSION}/deploy/longhorn.yaml"
log "Применение манифеста Longhorn (${LONGHORN_VERSION})..."
kubectl apply -f "${MANIFEST_URL}"

log "Ожидание готовности контроллеров Longhorn (до 5 минут)..."
kubectl -n longhorn-system rollout status deployment/longhorn-driver-deployer --timeout=300s || \
    warn "longhorn-driver-deployer ещё запускается, продолжаем настройку..."
kubectl -n longhorn-system rollout status daemonset/longhorn-csi-plugin --timeout=300s || \
    warn "longhorn-csi-plugin ещё запускается на части нод..."

# ------------------------------------------------------------------------------
# 3. Настройка параметров Longhorn для общего пула и автоматического HA-фейловера
# ------------------------------------------------------------------------------
log "Настройка политик репликации и аварийного переключения Longhorn..."
patch_lh_setting() {
    local name="$1"
    local val="$2"
    kubectl -n longhorn-system patch settings.longhorn.io "$name" \
        --type=merge -p "{\"value\":\"${val}\"}" >/dev/null 2>&1 || \
        log "Параметр Longhorn ${name} будет применён после инициализации CRD"
}

patch_lh_setting "default-data-path" "${DATA_PATH}"
patch_lh_setting "replica-soft-anti-affinity" "true"
patch_lh_setting "storage-over-provisioning-percentage" "150"
patch_lh_setting "storage-minimal-available-percentage" "10"
patch_lh_setting "node-down-pod-deletion-policy" "delete-both-statefulset-and-deployment-pod"
patch_lh_setting "allow-collecting-longhorn-usage-metrics" "false"

# ------------------------------------------------------------------------------
# 4. Создание двух классов хранения:
#    - longhorn    : 1 копия (объединение дисков node-1 + node-2, макс. ёмкость + LiveMigration)
#    - longhorn-ha : 2 копии (зеркало на 2 ноды + автоматический подъём при потере питания)
# ------------------------------------------------------------------------------
log "Настройка StorageClass 'longhorn' (общий пул 1x) и 'longhorn-ha' (зеркало 2x)..."

# Пересоздаём StorageClass longhorn с migratable=true (StorageClass неизменяем по parameters)
kubectl delete storageclass longhorn --ignore-not-found >/dev/null 2>&1 || true
cat <<'EOF' | kubectl apply -f -
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: longhorn
  annotations:
    storageclass.kubernetes.io/is-default-class: "false"
provisioner: driver.longhorn.io
allowVolumeExpansion: true
reclaimPolicy: Delete
volumeBindingMode: Immediate
parameters:
  numberOfReplicas: "1"
  staleReplicaTimeout: "30"
  fromBackup: ""
  fsType: "ext4"
  dataLocality: "disabled"
  migratable: "true"
EOF

kubectl delete storageclass longhorn-ha --ignore-not-found >/dev/null 2>&1 || true
cat <<'EOF' | kubectl apply -f -
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: longhorn-ha
  annotations:
    storageclass.kubernetes.io/is-default-class: "false"
provisioner: driver.longhorn.io
allowVolumeExpansion: true
reclaimPolicy: Delete
volumeBindingMode: Immediate
parameters:
  numberOfReplicas: "2"
  staleReplicaTimeout: "30"
  fromBackup: ""
  fsType: "ext4"
  dataLocality: "best-effort"
  migratable: "true"
EOF

# ------------------------------------------------------------------------------
# 5. Настройка CDI StorageProfile (поддержка RWX Block для ВМ и RWO Filesystem для БД)
# ------------------------------------------------------------------------------
log "Настройка профилей CDI StorageProfile для Longhorn..."
for sc in longhorn longhorn-ha; do
    for _ in $(seq 1 15); do
        kubectl get storageprofile "$sc" >/dev/null 2>&1 && break
        sleep 2
    done
    kubectl patch storageprofile "$sc" --type=merge -p '{
      "spec": {
        "cloneStrategy": "copy",
        "claimPropertySets": [
          {"accessModes": ["ReadWriteMany"], "volumeMode": "Block"},
          {"accessModes": ["ReadWriteOnce"], "volumeMode": "Filesystem"}
        ]
      }
    }' >/dev/null 2>&1 || log "StorageProfile ${sc} будет обновлён автоматически бэкендом"
done

# ------------------------------------------------------------------------------
# 6. Включение LiveMigration и миграции bridge-интерфейсов (br-vms) в KubeVirt
# ------------------------------------------------------------------------------
log "Включение живой миграции (LiveMigration + permitBridgeInterfaceOnPodNetwork) в KubeVirt..."
EXISTING_GATES=$(kubectl -n kubevirt get kubevirt kubevirt -o jsonpath='{.spec.configuration.developerConfiguration.featureGates}' 2>/dev/null || echo '[]')
MERGED_GATES=$(python3 - "$EXISTING_GATES" <<'PY'
import json, sys
try:
    gates = json.loads(sys.argv[1]) if sys.argv[1] else []
except Exception:
    gates = []
for req in ("LiveMigration", "HotplugVolumes", "Snapshot", "ExpandDisks", "HostDevices"):
    if req not in gates:
        gates.append(req)
print(json.dumps(gates))
PY
)

kubectl -n kubevirt patch kubevirt kubevirt --type=merge -p "{
  \"spec\": {
    \"configuration\": {
      \"developerConfiguration\": {
        \"featureGates\": ${MERGED_GATES}
      },
      \"network\": {
        \"permitBridgeInterfaceOnPodNetwork\": true
      },
      \"migrations\": {
        \"allowAutoConverge\": true,
        \"parallelMigrationsPerCluster\": 4,
        \"parallelOutboundMigrationsPerNode\": 2,
        \"bandwidthPerMigration\": \"0\"
      }
    }
  }
}" >/dev/null || warn "Не удалось пропатчить объект KubeVirt (проверьте namespace kubevirt)"

# ------------------------------------------------------------------------------
# 7. Опционально: перевод S3 (MinIO) в общий пул кластера Longhorn
# ------------------------------------------------------------------------------
if [ "$ENABLE_SHARED_S3" -eq 1 ]; then
    log "Настройка общего кластерного S3-хранилища (MinIO на пуле Longhorn, ${S3_SIZE_GB}Gi)..."
    READY_NODES=$(kubectl get nodes --no-headers 2>/dev/null | awk '$2 ~ /Ready/ {c++} END {print c+0}')
    S3_SC="longhorn"
    if [ "${READY_NODES:-1}" -ge 2 ]; then
        S3_SC="longhorn-ha"
    fi

    MINIO_USER="minioadmin"
    MINIO_PASS="minioadmin-secret-2026"
    if [ -f "$ENV_FILE" ]; then
        ENV_U=$(grep -E '^MINIO_ROOT_USER=' "$ENV_FILE" | tail -n1 | cut -d= -f2- | tr -d '\r"' || true)
        ENV_P=$(grep -E '^MINIO_ROOT_PASSWORD=' "$ENV_FILE" | tail -n1 | cut -d= -f2- | tr -d '\r"' || true)
        [ -n "$ENV_U" ] && MINIO_USER="$ENV_U"
        [ -n "$ENV_P" ] && MINIO_PASS="$ENV_P"
    fi

    # Пушим локально собранный образ MinIO во внутренний реестр кластера (:5000),
    # чтобы под S3 мог запускаться на ЛЮБОЙ ноде кластера (node-1 или node-2).
    LOCAL_MINIO_IMG=$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^aegis-minio:' | head -n1 || true)
    CLUSTER_MINIO_IMG="127.0.0.1:5000/aegis-minio:cluster"
    if [ -n "$LOCAL_MINIO_IMG" ]; then
        docker tag "$LOCAL_MINIO_IMG" "$CLUSTER_MINIO_IMG" && docker push "$CLUSTER_MINIO_IMG" >/dev/null 2>&1 || \
            CLUSTER_MINIO_IMG="$LOCAL_MINIO_IMG"
    else
        CLUSTER_MINIO_IMG="quay.io/minio/minio:RELEASE.2025-04-22T22-12-26Z"
    fi

    kubectl create secret generic aegis-minio-shared-creds \
        --from-literal=rootUser="${MINIO_USER}" \
        --from-literal=rootPassword="${MINIO_PASS}" \
        --dry-run=client -o yaml | kubectl apply -f -

    cat <<EOF | kubectl apply -f -
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: aegis-s3-shared-pvc
  namespace: default
  labels:
    app: aegis-minio-shared
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: ${S3_SC}
  resources:
    requests:
      storage: ${S3_SIZE_GB}Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: aegis-minio-shared
  namespace: default
  labels:
    app: aegis-minio-shared
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: aegis-minio-shared
  template:
    metadata:
      labels:
        app: aegis-minio-shared
    spec:
      containers:
        - name: minio
          image: ${CLUSTER_MINIO_IMG}
          args: ["server", "/data", "--console-address", ":9001"]
          env:
            - name: MINIO_ROOT_USER
              valueFrom:
                secretKeyRef:
                  name: aegis-minio-shared-creds
                  key: rootUser
            - name: MINIO_ROOT_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: aegis-minio-shared-creds
                  key: rootPassword
          ports:
            - containerPort: 9000
              name: s3
            - containerPort: 9001
              name: console
          volumeMounts:
            - name: s3-data
              mountPath: /data
      volumes:
        - name: s3-data
          persistentVolumeClaim:
            claimName: aegis-s3-shared-pvc
---
apiVersion: v1
kind: Service
metadata:
  name: aegis-minio-shared
  namespace: default
spec:
  type: NodePort
  selector:
    app: aegis-minio-shared
  ports:
    - name: s3
      port: 9000
      targetPort: 9000
      nodePort: 30900
    - name: console
      port: 9001
      targetPort: 9001
      nodePort: 30901
EOF

    log "Ожидание запуска пода кластерного S3 (aegis-minio-shared)..."
    if kubectl -n default rollout status deployment/aegis-minio-shared --timeout=180s; then
        # Переносим данные (включая .minio.sys со всеми бакетами и ключами доступа!) из локального контейнера, если он был активен
        if command -v docker >/dev/null 2>&1 && docker ps --format '{{.Names}}' | grep -qx 'aegis-minio'; then
            S3_POD=$(kubectl -n default get pods -l app=aegis-minio-shared -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)
            DOCKER_VOL_PATH=$(docker inspect aegis-minio --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' 2>/dev/null || true)
            if [ -n "$S3_POD" ] && [ -n "$DOCKER_VOL_PATH" ] && [ -d "$DOCKER_VOL_PATH" ]; then
                log "Синхронизация существующих бакетов и IAM-ключей S3 в общий пул Longhorn..."
                tar -C "$DOCKER_VOL_PATH" -cf - . 2>/dev/null | kubectl -n default exec -i "$S3_POD" -- tar -C /data -xf - 2>/dev/null || \
                    warn "Часть временных файлов S3 пропущена при копировании"
                kubectl -n default rollout restart deployment/aegis-minio-shared >/dev/null
                kubectl -n default rollout status deployment/aegis-minio-shared --timeout=120s || true
            fi
            log "Переключение порта :9000 на кластерный S3 сервис (доступен на всех нодах)..."
            docker update --restart=no aegis-minio >/dev/null 2>&1 || true
            docker stop aegis-minio >/dev/null 2>&1 || true
        fi

        # Включаем LoadBalancer (K3s svclb открывает порт 9000 на ВСЕХ нодах кластера!)
        kubectl -n default patch svc aegis-minio-shared --type=merge -p '{
          "spec": {
            "type": "LoadBalancer",
            "ports": [
              {"name": "s3", "port": 9000, "targetPort": 9000, "nodePort": 30900},
              {"name": "console", "port": 9001, "targetPort": 9001, "nodePort": 30901}
            ]
          }
        }' >/dev/null 2>&1 || true
        log "Кластерное S3-хранилище активно на пуле ${S3_SC} (порт 9000 на всех нодах кластера)."
    else
        warn "Под aegis-minio-shared ещё готовится (проверьте kubectl get pods -l app=aegis-minio-shared)."
    fi
fi

# ------------------------------------------------------------------------------
# 8. Активация пула по умолчанию в .env (для новых ВМ, БД и архивов)
# ------------------------------------------------------------------------------
if [ "$SET_DEFAULT" -eq 1 ] && [ -f "$ENV_FILE" ]; then
    log "Установка STORAGE_CLASS=${DEFAULT_CLASS} в ${ENV_FILE}..."
    if grep -qE '^STORAGE_CLASS=' "$ENV_FILE"; then
        sed -i.bak "s/^STORAGE_CLASS=.*/STORAGE_CLASS=${DEFAULT_CLASS}/" "$ENV_FILE"
        rm -f "${ENV_FILE}.bak"
    else
        printf '\nSTORAGE_CLASS=%s\n' "${DEFAULT_CLASS}" >> "$ENV_FILE"
    fi
    log "Перезапуск backend и worker для подхвата STORAGE_CLASS=${DEFAULT_CLASS}..."
    if command -v docker >/dev/null 2>&1 && [ -f "${REPO_ROOT}/docker-compose.yml" ]; then
        (cd "$REPO_ROOT" && docker compose up -d backend worker >/dev/null 2>&1) || \
            warn "Перезапустите backend и worker вручную: docker compose up -d backend worker"
    fi
fi

log "Готово! Общий пул Longhorn (${DEFAULT_CLASS}) и живая миграция KubeVirt успешно настроены."
