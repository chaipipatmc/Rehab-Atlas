import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create };
  },
}));
vi.mock("@/lib/api-usage", () => ({ logClaudeUsage: vi.fn() }));

const { analyzeWithClaude } = await import("@/lib/agents/claude");

const schema = z.object({ items: z.array(z.object({ a: z.number() })) });
const call = () =>
  analyzeWithClaude({ systemPrompt: "s", userPrompt: "u", responseSchema: schema, maxTokens: 10, agentType: "data_verifier", operation: "fact_check" });

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "test-key";
  create.mockReset();
});

describe("analyzeWithClaude truncation", () => {
  it("returns null with a clear log when the answer hit max_tokens", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    // Same shape as the 2026-11-28 failure: cut off mid-array.
    create.mockResolvedValue({ stop_reason: "max_tokens", content: [{ type: "text", text: '{"items":[{"a":1},{"a":2}' }] });
    await expect(call()).resolves.toBeNull();
    expect(err.mock.calls[0][0]).toContain("truncated at max_tokens=10 (data_verifier/fact_check)");
    expect(String(err.mock.calls[0][0])).not.toContain("SyntaxError");
    err.mockRestore();
  });

  it("parses a complete answer", async () => {
    create.mockResolvedValue({ stop_reason: "end_turn", content: [{ type: "text", text: '```json\n{"items":[{"a":1}]}\n```' }] });
    await expect(call()).resolves.toEqual({ items: [{ a: 1 }] });
  });
});
