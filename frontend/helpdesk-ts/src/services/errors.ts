import type {
  FieldValidationError,
  HelpDeskErrorCode,
} from '../types/helpdesk.ts';

/**
 * Типизированное исключение сервисного и сетевого слоя HelpDesk.
 * Позволяет единообразно различать ошибки бизнес-валидации, прав доступа и сбои сети.
 */
export class HelpDeskServiceError extends Error {
  public readonly code: HelpDeskErrorCode;
  public readonly retryable: boolean;
  public readonly fieldErrors: readonly FieldValidationError[];

  public constructor(options: {
    readonly code: HelpDeskErrorCode;
    readonly message: string;
    readonly retryable?: boolean;
    readonly fieldErrors?: readonly FieldValidationError[];
  }) {
    super(options.message);
    this.name = 'HelpDeskServiceError';
    this.code = options.code;
    this.retryable = options.retryable ?? false;
    this.fieldErrors = options.fieldErrors ?? [];
  }
}

/** Приводит произвольное пойманное исключение (`unknown`) к строгому описанию ошибки без `any` */
export function normalizeUnknownError(error: unknown): {
  readonly code: HelpDeskErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly fieldErrors: readonly FieldValidationError[];
} {
  if (error instanceof HelpDeskServiceError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      fieldErrors: error.fieldErrors,
    };
  }

  if (error instanceof Error) {
    return {
      code: 'NETWORK_FAILURE',
      message: error.message || 'Непредвиденная ошибка при обращении к источнику данных.',
      retryable: true,
      fieldErrors: [],
    };
  }

  return {
    code: 'NETWORK_FAILURE',
    message: 'Неизвестный сбой асинхронной операции.',
    retryable: true,
    fieldErrors: [],
  };
}
