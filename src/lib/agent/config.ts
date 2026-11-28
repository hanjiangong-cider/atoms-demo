import fs from "node:fs";
import path from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export const MAX_AGENT_STEPS = 8;
export const RUN_TIMEOUT_MS = 120_000;

export interface ModelRuntimeConfig {
  baseURL: string;
  apiKey: string;
  modelId: string;
}

let cachedGuide: string | null = null;

export function getWebDevGuide(): string {
  if (cachedGuide !== null) return cachedGuide;
  const guidePath = path.join(process.cwd(), "src", "lib", "agent", "web-dev-guide.md");
  try {
    cachedGuide = fs.readFileSync(guidePath, "utf8");
  } catch {
    cachedGuide =
      "遵循 React + TypeScript + 普通 CSS 固定模板：先 read_project，再 write_files，最后 save_version，不得引入外部包。";
  }
  return cachedGuide;
}

export function getModelRuntimeConfig(): ModelRuntimeConfig | null {
  const baseURL = process.env.MODEL_BASE_URL?.trim();
  const apiKey = process.env.MODEL_API_KEY?.trim();
  const modelId = process.env.MODEL_ID?.trim();

  if (!baseURL || !apiKey || !modelId) {
    return null;
  }

  return { baseURL, apiKey, modelId };
}

export function createConfiguredLanguageModel(): LanguageModel {
  const cfg = getModelRuntimeConfig();
  if (!cfg) {
    const err = new Error("MODEL_NOT_CONFIGURED") as Error & { code: string };
    err.code = "MODEL_NOT_CONFIGURED";
    throw err;
  }

  const provider = createOpenAICompatible({
    name: "atoms-openai-compatible",
    baseURL: cfg.baseURL,
    apiKey: cfg.apiKey,
  });

  return provider.chatModel(cfg.modelId);
}

export function buildAgentSystemPrompt(guide: string): string {
  return `${guide}

## 系统运行时补充约束
- 你只能通过提供的工具读取、修改和保存虚拟项目文件，绝不能假设外部包、后端服务或环境变量可用。
- 本轮最多允许 ${MAX_AGENT_STEPS} 个模型步骤、总时限 ${Math.floor(RUN_TIMEOUT_MS / 1000)} 秒。
- 严格遵循阶段顺序：read_project -> write_files -> save_version -> 输出简洁中文摘要。
- 保存版本成功后不要再尝试调用任何写入工具，直接用简洁中文总结本次完成的功能。`;
}
