import type { QuickPhrase } from "./core";
import { httpFetch } from "./platform-core";

type PromptVaultPromptResponse = {
  prompt?: {
    latestVersion?: {
      body?: string | null;
    };
  };
};

function getPromptVaultBaseUrl(): string {
  const viteEnv =
    typeof import.meta !== "undefined" && "env" in import.meta
      ? (import.meta as unknown as { env?: Record<string, string | undefined> })
          .env
      : undefined;

  return (
    viteEnv?.VITE_PROMPT_VAULT_BASE_URL ||
    (typeof process !== "undefined"
      ? process.env.PROMPT_VAULT_BASE_URL
      : undefined) ||
    "http://localhost:3001"
  );
}

export async function resolveQuickPhraseValue(
  phrase: QuickPhrase,
): Promise<string> {
  if (phrase.valueType !== "pv_prompt_id") return phrase.value;

  const baseUrl = getPromptVaultBaseUrl();
  const url = `${baseUrl.replace(/\/$/, "")}/api/prompts/${encodeURIComponent(phrase.value)}`;

  const res = await httpFetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
  });

  if (!res.ok) {
    throw new Error(`Prompt Vault request failed (${res.status})`);
  }

  const json = (await res.json()) as PromptVaultPromptResponse;
  const body = json?.prompt?.latestVersion?.body;
  return typeof body === "string" ? body : "";
}
