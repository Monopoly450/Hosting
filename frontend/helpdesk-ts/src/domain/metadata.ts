import type {
  HostingResourceRef,
  ResourceKind,
  SlaHealthState,
  TicketCategory,
  TicketPriority,
  TicketStatus,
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
  database: 'База данных',
  s3: 'S3-бакет',
  domain: 'Домен / TLS',
  quota: 'Квота аккаунта',
  general: 'Общий вопрос панели',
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
    case 'database':
      return `БД ${resource.engine.toUpperCase()} · ${resource.name}`;
    case 's3':
      return `S3 · ${resource.name}`;
    case 'domain':
      return `Домен · ${resource.name}`;
    case 'quota': {
      const cleanBase = resource.name.replace(/^квота\s*:?\s*/i, '').trim();
      return cleanBase
        ? `Квота: ${resource.requestedDelta} (${cleanBase})`
        : `Квота: ${resource.requestedDelta}`;
    }
    case 'general':
      return resource.name;
  }
}
