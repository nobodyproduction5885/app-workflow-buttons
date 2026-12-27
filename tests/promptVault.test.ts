import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  httpFetch: vi.fn(),
}));

vi.mock("../src/lib/platform-core", () => ({
  httpFetch: mocks.httpFetch,
}));

import { resolveQuickPhraseValue } from "../src/lib/prompt-vault";

describe("resolveQuickPhraseValue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PROMPT_VAULT_BASE_URL;
  });

  it("returns an inline value without contacting Prompt Vault", async () => {
    await expect(
      resolveQuickPhraseValue({
        valueType: "text",
        value: "literal phrase",
      } as never),
    ).resolves.toBe("literal phrase");
    expect(mocks.httpFetch).not.toHaveBeenCalled();
  });

  it("loads an encoded prompt ID from the configured base URL", async () => {
    process.env.PROMPT_VAULT_BASE_URL = "https://vault.example.test/";
    mocks.httpFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        prompt: { latestVersion: { body: "resolved phrase" } },
      }),
    });

    await expect(
      resolveQuickPhraseValue({
        valueType: "pv_prompt_id",
        value: "folder/a prompt",
      } as never),
    ).resolves.toBe("resolved phrase");

    expect(mocks.httpFetch).toHaveBeenCalledWith(
      "https://vault.example.test/api/prompts/folder%2Fa%20prompt",
      {
        method: "GET",
        headers: { Accept: "application/json" },
      },
    );
  });

  it("maps a missing body to an empty string", async () => {
    mocks.httpFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ prompt: { latestVersion: { body: null } } }),
    });

    await expect(
      resolveQuickPhraseValue({
        valueType: "pv_prompt_id",
        value: "empty",
      } as never),
    ).resolves.toBe("");
  });

  it("returns a bounded request failure without parsing a response body", async () => {
    mocks.httpFetch.mockResolvedValue({
      ok: false,
      status: 503,
      json: vi.fn(),
    });

    await expect(
      resolveQuickPhraseValue({
        valueType: "pv_prompt_id",
        value: "unavailable",
      } as never),
    ).rejects.toThrow("Prompt Vault request failed (503)");
  });
});
