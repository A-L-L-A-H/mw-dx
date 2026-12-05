import { describe, expect, test } from "bun:test";

import {
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OPENAI_BASE_URL,
  DirectChatClient,
  ChatError,
  createOllamaChat,
  createOpenAIChat,
  type ChatMessage,
  type ChatResponse,
  type FetchLike,
} from "../src/chat.ts";

type FetchCall = { url: string; init: RequestInit };

const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

const captureFetch = (response: Response | (() => Response | Promise<Response>), calls: FetchCall[]): FetchLike =>
  async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return typeof response === "function" ? await response() : response;
  };

const messages: ChatMessage[] = [
  { role: "system", content: "Be concise." },
  { role: "user", content: [{ type: "text", text: "Hello" }], name: "rocksoul", tool_call_id: "call-1" },
];

describe("@moonwitness/chat-basic direct chat provider", () => {
  test("exports loopback-safe provider defaults and factories", () => {
    expect(DEFAULT_OLLAMA_BASE_URL).toBe("http://127.0.0.1:11434");
    expect(DEFAULT_OPENAI_BASE_URL).toBe("http://127.0.0.1:11434/v1");

    const ollama = createOllamaChat({ fetch: async () => jsonResponse({}) });
    const openai = createOpenAIChat({ fetch: async () => jsonResponse({}) });
    expect(ollama.config.provider).toBe("ollama");
    expect(ollama.config.baseUrl).toBe(DEFAULT_OLLAMA_BASE_URL);
    expect(openai.config.provider).toBe("openai");
    expect(openai.config.baseUrl).toBe(DEFAULT_OPENAI_BASE_URL);
  });

  test("rejects remote endpoints unless explicitly allowed", () => {
    expect(() => new DirectChatClient({ baseUrl: "https://api.example.com/v1" })).toThrow(/Remote endpoint rejected/);
    expect(() => new DirectChatClient({ baseUrl: "file:///tmp/model" })).toThrow(/Invalid chat base URL protocol/);
    expect(() => new DirectChatClient({ baseUrl: "not a url" })).toThrow(/Invalid chat base URL/);

    const allowed = new DirectChatClient({
      provider: "openai",
      baseUrl: "https://api.example.com/v1",
      allowRemoteEndpoints: true,
      fetch: async () => jsonResponse({}),
    });
    expect(allowed.config.allowRemoteEndpoints).toBe(true);
  });

  test("recognizes loopback aliases and rejects credentials-by-userinfo", () => {
    for (const url of [
      "http://127.0.0.1:11434",
      "http://localhost:11434",
      "http://localhost.:11434",
      "http://api.localhost:11434",
      "http://[::1]:11434",
      "http://[::ffff:7f00:1]:11434",
    ]) {
      expect(DirectChatClient.isLoopbackUrl(url)).toBe(true);
    }
    expect(DirectChatClient.isLoopbackUrl("http://127.1.2.3:11434")).toBe(false);
    expect(DirectChatClient.isLoopbackUrl("http://[::ffff:127.0.0.2]:11434")).toBe(false);
    expect(DirectChatClient.isLoopbackUrl("http://127.0.0.1@evil.example:11434")).toBe(false);
    expect(DirectChatClient.isLoopbackUrl("http://evil.example:11434")).toBe(false);
  });

  test("posts an Ollama-compatible request and normalizes the response", async () => {
    const calls: FetchCall[] = [];
    const client = new DirectChatClient({
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      model: "llama3",
      timeoutMs: 500,
      defaultOptions: { temperature: 0.2, format: "json" },
      fetch: captureFetch(jsonResponse({
        model: "llama3:8b",
        message: { role: "assistant", content: "pong", tool_calls: ["x"] },
        done: true,
      }), calls),
    });

    const response = await client.chat(messages, { temperature: 0.7, topP: 0.9, maxTokens: 128 });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/api/chat");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]!.init.headers).toMatchObject({ "content-type": "application/json" });

    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toMatchObject({
      model: "llama3",
      stream: false,
      format: "json",
      options: { temperature: 0.7, top_p: 0.9, num_predict: 128 },
    });
    expect(body.messages).toEqual([
      { role: "system", content: "Be concise." },
      { role: "user", content: "Hello", name: "rocksoul", tool_call_id: "call-1" },
    ]);

    expect(response).toMatchObject({
      provider: "ollama",
      model: "llama3:8b",
      content: "pong",
      finishReason: "stop",
    });
    expect(response.message).toMatchObject({ role: "assistant", content: "pong", tool_calls: ["x"] });
  });

  test("posts an OpenAI-compatible request and normalizes the response", async () => {
    const calls: FetchCall[] = [];
    const usage = { prompt_tokens: 4, completion_tokens: 2 };
    const client = createOpenAIChat({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "gpt-4o-mini",
      apiKey: "local-test-key",
      fetch: captureFetch(() => jsonResponse({
        id: "chatcmpl-1",
        model: "gpt-4o-mini-preview",
        choices: [{ message: { role: "assistant", content: "world" }, finish_reason: "stop" }],
        usage,
      }), calls),
    });

    const response = await client.complete("hello", { temperature: 0.1 });

    expect(response).toBe("world");
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(calls[0]!.init.headers).toMatchObject({
      "content-type": "application/json",
      authorization: "Bearer local-test-key",
    });
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({
      model: "gpt-4o-mini",
      stream: false,
      temperature: 0.1,
      messages: [{ role: "user", content: "hello" }],
    });

    const full = await client.send([{ role: "user", content: "again" }]);
    expect(full).toMatchObject({
      provider: "openai",
      model: "gpt-4o-mini-preview",
      id: "chatcmpl-1",
      usage,
    });
  });

  test("keeps path and provider overrides explicit", async () => {
    const calls: FetchCall[] = [];
    const client = new DirectChatClient({
      provider: "ollama",
      fetch: captureFetch(jsonResponse({ model: "m", message: { content: "ok" } }), calls),
    });

    await client.chat({ messages: [{ role: "user", content: "x" }], provider: "openai", baseUrl: "http://127.0.0.1:8080/v1" });
    expect(calls[0]!.url).toBe("http://127.0.0.1:8080/v1/chat/completions");
  });

  test("surfaces structured errors for malformed responses and bad messages", async () => {
    const badJson = new DirectChatClient({
      fetch: async () => new Response("not json", { status: 200 }),
    });
    await expect(badJson.complete("x")).rejects.toMatchObject({ code: "invalid_response" });

    const missingContent = new DirectChatClient({
      fetch: async () => jsonResponse({ model: "llama3", done: true }),
    });
    await expect(missingContent.complete("x")).rejects.toMatchObject({ code: "invalid_response" });

    const badRole = new DirectChatClient({ fetch: async () => jsonResponse({}) });
    await expect(badRole.chat([{ role: "root" as never, content: "x" }])).rejects.toMatchObject({
      code: "configuration_error",
    });

    const failed = new DirectChatClient({
      fetch: async () => new Response("boom", { status: 503 }),
    });
    await expect(failed.complete("x")).rejects.toMatchObject({ code: "request_failed", status: 503 });
  });

  test("maps caller abort and timeout to typed ChatError codes", async () => {
    const never = new DirectChatClient({
      fetch: () => new Promise<Response>(() => {}),
    });

    const controller = new AbortController();
    const aborted = never.complete("x", { signal: controller.signal });
    queueMicrotask(() => controller.abort());
    await expect(aborted).rejects.toMatchObject({ code: "aborted", name: "AbortError" });

    const timedOut = new DirectChatClient({
      timeoutMs: 5,
      fetch: () => new Promise<Response>(() => {}),
    });
    await expect(timedOut.complete("x")).rejects.toMatchObject({ code: "timeout" });
  });

  test("never persists credentials in source-owned config snapshots", () => {
    const client = createOpenAIChat({ apiKey: "secret", defaultOptions: { apiKey: "fallback" } });
    expect(client.config.apiKey).toBe("secret");
    expect(JSON.stringify(client.config)).not.toContain("fallback");
    expect(ChatError.name).toBe("ChatError");
  });

  test("response helper aliases remain stable", () => {
    const response: ChatResponse = {
      provider: "ollama",
      model: "m",
      message: { role: "assistant", content: "a" },
      content: "a",
      text: "a",
      raw: {},
    };
    expect(response.text).toBe(response.content);
  });
});
