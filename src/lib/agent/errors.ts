export interface ClassifiedAgentError {
  code: string;
  message: string;
  httpStatus?: number;
  retryable: boolean;
}

export function classifyAgentError(err: unknown): ClassifiedAgentError {
  if (!err) {
    return {
      code: "UNKNOWN_ERROR",
      message: "生成过程出现未知异常，已保留上一版本，请稍后重试。",
      retryable: true,
    };
  }

  const anyErr = err as {
    name?: string;
    code?: string;
    message?: string;
    statusCode?: number;
    status?: number;
    cause?: { code?: string; message?: string; statusCode?: number; status?: number };
  };

  const name = String(anyErr.name ?? "");
  const msg = String(anyErr.message ?? "");
  const causeMsg = String(anyErr.cause?.message ?? "");
  const combined = `${name} ${msg} ${causeMsg}`.toLowerCase();
  const status = anyErr.statusCode ?? anyErr.status ?? anyErr.cause?.statusCode ?? anyErr.cause?.status;

  if (anyErr.code === "MODEL_NOT_CONFIGURED" || combined.includes("model_not_configured")) {
    return {
      code: "MODEL_NOT_CONFIGURED",
      message:
        "服务端未配置模型环境变量（MODEL_BASE_URL / MODEL_API_KEY / MODEL_ID），无法调用真实模型。请完成配置后重试。",
      httpStatus: 503,
      retryable: false,
    };
  }

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    combined.includes("aborted") ||
    combined.includes("timeout") ||
    combined.includes("timed out")
  ) {
    return {
      code: "RUN_TIMEOUT",
      message: "本轮生成超过 120 秒执行时限，已自动停止并保留上一版本，你可以直接重试。",
      httpStatus: 504,
      retryable: true,
    };
  }

  if (status === 401 || status === 403 || combined.includes("401") || combined.includes("unauthorized") || combined.includes("invalid api key")) {
    return {
      code: "MODEL_AUTH_FAILED",
      message: "模型服务鉴权失败（401/403），请检查 MODEL_API_KEY 或接口权限后重试。",
      httpStatus: 502,
      retryable: true,
    };
  }

  if (status === 429 || combined.includes("429") || combined.includes("rate limit") || combined.includes("quota")) {
    return {
      code: "MODEL_RATE_LIMITED",
      message: "模型服务触发限流或额度不足（429），请稍后重试。",
      httpStatus: 429,
      retryable: true,
    };
  }

  if (
    combined.includes("econnrefused") ||
    combined.includes("enotfound") ||
    combined.includes("fetch failed") ||
    combined.includes("network") ||
    combined.includes("socket")
  ) {
    return {
      code: "MODEL_NETWORK_ERROR",
      message: "连接模型服务失败，请检查网络或 MODEL_BASE_URL 配置后重试。",
      httpStatus: 502,
      retryable: true,
    };
  }

  if (combined.includes("save_version") || combined.includes("保存版本失败")) {
    return {
      code: "SAVE_VERSION_FAILED",
      message: "版本保存失败，当前项目仍保持上一已提交版本，请重试。",
      httpStatus: 500,
      retryable: true,
    };
  }

  return {
    code: "MODEL_EXECUTION_ERROR",
    message: "模型执行失败，已保留上一已提交版本，请点击重试。",
    httpStatus: 500,
    retryable: true,
  };
}

/**
 * Safe structured log helper: never logs API keys, tokens, or full user code.
 */
export function logSafeServerEvent(
  level: "info" | "warn" | "error",
  event: string,
  meta: Record<string, string | number | boolean | null | undefined>
) {
  const payload = {
    ts: new Date().toISOString(),
    event,
    ...meta,
  };
  const line = JSON.stringify(payload);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}
