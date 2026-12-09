import type {
  HostingResourceRef,
  ResourceKind,
  SlaHealthState,
  TicketCategory,
  TicketPriority,
  TicketStatus,
  UserRole,
} from '../types/helpdesk.ts';

export interface StatusMeta {
  readonly label: string;
  readonly shortHint: string;
  readonly tone: 'info' | 'warning' | 'success' | 'danger' | 'neutral';
  readonly isTerminal: boolean;
}

export const STATUS_META: Readonly<Record<TicketStatus, StatusMeta>> = {
  new: {
    label: 'Новое',
    shortHint: 'Ожидает принятия инженером поддержки',
    tone: 'info',
    isTerminal: false,
  },
  in_progress: {
    label: 'В работе',
    shortHint: 'Инженер диагностирует или устраняет проблему',
    tone: 'warning',
    isTerminal: false,
  },
  waiting_customer: {
    label: 'Ожидает клиента',
    shortHint: 'Запрошены детали у автора — таймер SLA на паузе',
    tone: 'neutral',
    isTerminal: false,
  },
  resolved: {
    label: 'Решено',
    shortHint: 'Предложено решение, ожидает подтверждения',
    tone: 'success',
    isTerminal: false,
  },
  closed: {
    label: 'Закрыто',
    shortHint: 'Обращение завершено и отправлено в архив',
    tone: 'neutral',
    isTerminal: true,
  },
  cancelled: {
    label: 'Отменено',
    shortHint: 'Отозвано автором до завершения работ',
    tone: 'neutral',
    isTerminal: true,
  },
};

export interface PriorityMeta {
  readonly label: string;
  readonly weight: number;
  /** Базовое окно решения по SLA (в минутах) */
  readonly slaTargetMinutes: number;
  readonly tone: 'neutral' | 'info' | 'warning' | 'danger';
}

export const PRIORITY_META: Readonly<Record<TicketPriority, PriorityMeta>> = {
  low: {
    label: 'Низкий',
    weight: 1,
    slaTargetMinutes: 24 * 60, // 24 часа
    tone: 'neutral',
  },
  normal: {
    label: 'Обычный',
    weight: 2,
    slaTargetMinutes: 12 * 60, // 12 часов
    tone: 'info',
  },
  high: {
    label: 'Высокий',
    weight: 3,
    slaTargetMinutes: 4 * 60, // 4 часа
    tone: 'warning',
  },
  critical: {
    label: 'Критический',
    weight: 4,
    slaTargetMinutes: 60, // 1 час
    tone: 'danger',
  },
};

export interface CategoryMeta {
  readonly label: string;
  /** Коэффициент жёсткости SLA (например, для проблем безопасности и отказов ВМ окно короче) */
  readonly slaMultiplier: number;
}

export const CATEGORY_META: Readonly<Record<TicketCategory, CategoryMeta>> = {
  vm_compute: {
    label: 'Виртуальные машины и KubeVirt',
    slaMultiplier: 0.85,
  },
  network_dns_tls: {
    label: 'Сеть, домены, DNS и TLS',
    slaMultiplier: 1.0,
  },
  database_storage: {
    label: 'Базы данных, S3 и LVM-диски',
    slaMultiplier: 0.85,
  },
  quota_billing: {
    label: 'Квоты ресурсов и доступы проектов',
    slaMultiplier: 1.25,
  },
  deployment_ci: {
    label: 'Деплой приложений и реестр',
    slaMultiplier: 1.0,
  },
  security_access: {
    label: 'Безопасность, SSH/VNC и 2FA',
    slaMultiplier: 0.75,
  },
};

export const RESOURCE_KIND_LABELS: Readonly<Record<ResourceKind, string>> = {
  vm: 'Виртуальная машина',
  deployment: 'Деплой приложения',
  database: 'База данных',
  s3: 'S3-бакет',
  volume: 'Сетевой LVM-диск',
  cluster: 'Кластер ВМ',
  domain: 'Домен и TLS',
  mail: 'Почтовый ящик',
  external_server: 'Внешний сервер',
  quota: 'Квота аккаунта',
  general: 'Без привязки к сервису',
};

export const SLA_STATE_LABELS: Readonly<Record<SlaHealthState, string>> = {
  within_sla: 'В норме SLA',
  at_risk: 'Риск срыва SLA',
  paused: 'SLA на паузе',
  breached: 'SLA нарушен',
  met: 'SLA выполнен',
  met_late: 'Решено с просрочкой',
  exempt: 'Без SLA (отменено)',
};

/** Форматирует краткое описание привязанного ресурса с учётом его ветви Discriminated Union */
export function formatResourceSummary(resource: HostingResourceRef): string {
  switch (resource.kind) {
    case 'vm': {
      const specs =
        resource.vcpus && resource.ramMb
          ? ` · ${resource.vcpus} vCPU / ${Math.round(resource.ramMb / 1024)} ГБ`
          : '';
      return `ВМ ${resource.name}${specs}`;
    }
    case 'deployment':
      return `Деплой ${resource.name} (${resource.stack})`;
    case 'database':
      return `БД ${resource.engine.toUpperCase()} · ${resource.name}`;
    case 's3':
      return `S3 · ${resource.name}`;
    case 'volume':
      return `Диск ${resource.name} · ${resource.sizeGb} ГБ`;
    case 'cluster':
      return `Кластер ${resource.name}`;
    case 'domain':
      return `Домен · ${resource.name}`;
    case 'mail':
      return `Почта · ${resource.name}`;
    case 'external_server':
      return `Сервер · ${resource.name}`;
    case 'quota':
      return `Запрос квоты · ${resource.requestedDelta}`;
    case 'general':
      return resource.name;
  }
}

/** Детальная подпись состояния живого сервиса для выпадающего списка и карточки инженера */
export function formatResourceLiveSublabel(resource: HostingResourceRef): string {
  switch (resource.kind) {
    case 'vm': {
      const parts = [
        RESOURCE_KIND_LABELS.vm,
        resource.vmStatus ? `Статус: ${resource.vmStatus}` : '',
        resource.ipAddress ? `IP: ${resource.ipAddress}` : '',
      ].filter(Boolean);
      return parts.join(' · ');
    }
    case 'deployment': {
      const parts = [
        RESOURCE_KIND_LABELS.deployment,
        resource.deployStatus ? `Статус: ${resource.deployStatus}` : '',
        resource.vmName ? `ВМ: ${resource.vmName}` : '',
        resource.appPort ? `порт :${resource.appPort}` : '',
      ].filter(Boolean);
      return parts.join(' · ');
    }
    case 'database': {
      const parts = [
        `${RESOURCE_KIND_LABELS.database} ${resource.engine.toUpperCase()}`,
        resource.dbStatus ? `Статус: ${resource.dbStatus}` : '',
        resource.boundVmName ? `ВМ: ${resource.boundVmName}` : '',
      ].filter(Boolean);
      return parts.join(' · ');
    }
    case 's3':
      return 'Объектное хранилище S3 (MinIO)';
    case 'volume': {
      const parts = [
        `${RESOURCE_KIND_LABELS.volume} (${resource.sizeGb} ГБ)`,
        resource.volumeStatus ?? '',
        resource.attachedVmName ? `подключён к ${resource.attachedVmName}` : '',
      ].filter(Boolean);
      return parts.join(' · ');
    }
    case 'cluster':
      return `${RESOURCE_KIND_LABELS.cluster}${resource.clusterStatus ? ` · ${resource.clusterStatus}` : ''}`;
    case 'domain':
      return `${RESOURCE_KIND_LABELS.domain}${resource.tlsStatus ? ` · TLS: ${resource.tlsStatus}` : ''}`;
    case 'mail':
      return `${RESOURCE_KIND_LABELS.mail}${resource.quotaMb ? ` · ${resource.quotaMb} МБ` : ''}`;
    case 'external_server':
      return `${RESOURCE_KIND_LABELS.external_server}${resource.ipAddress ? ` · ${resource.ipAddress}` : ''}${resource.nodeStatus ? ` · ${resource.nodeStatus}` : ''}`;
    case 'quota':
      return resource.name;
    case 'general':
      return 'Вопрос без привязки к конкретному инстансу';
  }
}

/** Название вкладки хостинга, соответствующей категории обращения */
export function getCategoryTabLabel(
  category: TicketCategory,
  viewerRole: UserRole = 'admin'
): string {
  switch (category) {
    case 'vm_compute':
    case 'security_access':
      return 'Виртуальные машины';
    case 'deployment_ci':
      return 'Деплой приложений';
    case 'database_storage':
      return 'Базы данных';
    case 'network_dns_tls':
      return 'Домены и TLS';
    case 'quota_billing':
      return viewerRole === 'admin' ? 'Пользователи' : 'Виртуальные машины';
  }
}

/** Текст кнопки мгновенного перехода администратора к привязанному сервису */
export function getAdminJumpLabel(resource: HostingResourceRef, authorUsername: string): string | null {
  switch (resource.kind) {
    case 'vm':
      return `Открыть ВМ «${resource.name}»`;
    case 'deployment':
      return `Открыть деплой «${resource.name}»`;
    case 'database':
      return `Открыть БД «${resource.name}»`;
    case 's3':
      return `Открыть бакет «${resource.name}»`;
    case 'volume':
      return `К диску «${resource.name}»`;
    case 'cluster':
      return `К кластеру «${resource.name}»`;
    case 'domain':
      return `К домену «${resource.name}»`;
    case 'mail':
      return `К почте «${resource.name}»`;
    case 'external_server':
      return `К серверу «${resource.name}»`;
    case 'quota':
      return `Изменить квоты «${authorUsername}»`;
    case 'general':
      return null;
  }
}

/** Всегда возвращает понятную подпись перехода к конкретному сервису либо во вкладку его раздела */
export function getServiceNavigationLabel(
  resource: HostingResourceRef,
  category: TicketCategory,
  authorUsername: string,
  viewerRole: UserRole = 'admin'
): string {
  if (resource.kind === 'quota' && viewerRole !== 'admin') {
    return 'Открыть вкладку «Виртуальные машины»';
  }
  const direct = getAdminJumpLabel(resource, authorUsername);
  if (direct) {
    return direct;
  }
  return `Открыть вкладку «${getCategoryTabLabel(category, viewerRole)}»`;
}
