// Direct Ollama and OpenAI-compatible HTTP chat provider.
// No daemon is required. Credentials remain in memory only and are never written here or by this package.

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ContentPart {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface ChatMessage {
  role: ChatRole;
  content: string | ContentPart[];
  name?: string;
  tool_call_id?: string;
  [key: string]: unknown;
}

export interface ChatOptions {
  model?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  timeout?: number;
  temperature?: number;
  top_p?: number;
  topP?: number;
  max_tokens?: number;
  maxTokens?: number;
  stream?: boolean;
  baseURL?: string;
  baseUrl?: string;
  endpoint?: string;
  host?: string;
  url?: string;
  format?: string;
  options?: Record<string, unknown>;
  provider?: ChatProvider;
  apiKey?: string;
  headers?: Record<string, string>;
  allowRemoteEndpoints?: boolean;
}

export interface ChatRequest extends ChatOptions {
  messages: ChatMessage[];
}

export interface ChatResponse {
  provider: ChatProvider;
  model: string;
  message: ChatMessage;
  content: string;
  text?: string;
  finishReason?: string;
  finish_reason?: string;
  usage?: unknown;
  id?: string;
  raw: unknown;
}

export type ChatProvider = 'ollama' | 'openai';

export interface ChatProviderConfig {
  provider?: ChatProvider;
  baseUrl?: string;
  baseURL?: string;
  endpoint?: string;
  host?: string;
  url?: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
  timeout?: number;
  allowRemoteEndpoints?: boolean;
  fetch?: FetchLike;
  headers?: Record<string, string>;
  defaultOptions?: ChatOptions;
}

export interface OllamaConfig extends ChatProviderConfig {
  provider?: 'ollama';
}

export interface OpenAICompatibleConfig extends ChatProviderConfig {
  provider?: 'openai';
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type ChatErrorCode =
  | 'configuration_error'
  | 'remote_endpoint_rejected'
  | 'request_failed'
  | 'invalid_response'
  | 'aborted'
  | 'timeout';

export class ChatError extends Error {
  readonly code: ChatErrorCode;
  readonly status?: number;
  override readonly cause?: unknown;

  constructor(
    message: string,
    {
      code = 'request_failed',
      status,
      cause,
    }: { code?: ChatErrorCode; status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause });
    this.name = code === 'aborted' ? 'AbortError' : 'ChatError';
    this.code = code;
    this.status = status;
  }
}

export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_OPENAI_BASE_URL = 'http://127.0.0.1:11434/v1';

const OLLAMA_ENDPOINT = '/api/chat';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);
const CHAT_ROLES = new Set<ChatRole>(['system', 'user', 'assistant', 'tool']);

function isAbortError(value: unknown): boolean {
  if (value && typeof value === 'object') {
    return (value as { name?: unknown }).name === 'AbortError';
  }
  return false;
}

function isChatRole(value: unknown): value is ChatRole {
  return typeof value === 'string' && CHAT_ROLES.has(value as ChatRole);
}

function contentToText(content: string | ContentPart[] | undefined): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((part) => typeof part?.text === 'string' ? part.text : '').join('');
}

function extractContent(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object') {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    }).join('');
  }
  return undefined;
}

function normalizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const normalized: Record<string, string> = {};
  if (!headers) return normalized;
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value !== 'string') {
      throw new ChatError('Header values must be strings', { code: 'configuration_error' });
    }
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

function endpointUrl(baseUrl: string, provider: ChatProvider): string {
  const parsed = new URL(baseUrl);
  const path = parsed.pathname.replace(/\/+$/, '');

  if (provider === 'ollama') {
    if (path.endsWith(OLLAMA_ENDPOINT)) parsed.pathname = path;
    else parsed.pathname = `${path}${OLLAMA_ENDPOINT}`.replace(/\/+/g, '/');
  } else {
    if (path.endsWith('/chat/completions')) parsed.pathname = path;
    else if (path.endsWith('/v1')) parsed.pathname = `${path}/chat/completions`;
    else parsed.pathname = path === '' ? '/v1/chat/completions' : `${path}/chat/completions`;
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function serializeMessage(message: ChatMessage): ChatMessage & Record<string, unknown> {
  const { role, content, ...rest } = message;
  return {
    ...rest,
    role,
    content: contentToText(content),
  };
}

export class DirectChatClient {
  readonly config: {
    provider: ChatProvider;
    baseUrl: string;
    model: string;
    timeoutMs: number;
    allowRemoteEndpoints: boolean;
    fetch: FetchLike;
    apiKey?: string;
    headers: Record<string, string>;
  };
  private readonly defaultOptions: ChatOptions | undefined;

  constructor(config: ChatProviderConfig | OllamaConfig | OpenAICompatibleConfig) {
    if (!config || typeof config !== 'object') {
      throw new ChatError('Chat provider configuration is required', { code: 'configuration_error' });
    }

    const provider = config.provider ?? 'ollama';
    if (provider !== 'ollama' && provider !== 'openai') {
      throw new ChatError(`Unsupported chat provider: ${String(provider)}`, { code: 'configuration_error' });
    }

    const baseUrl = config.baseUrl ?? config.baseURL ?? config.endpoint ?? config.host ?? config.url
      ?? (provider === 'ollama' ? DEFAULT_OLLAMA_BASE_URL : DEFAULT_OPENAI_BASE_URL);

    if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
      throw new ChatError('Chat base URL must be a non-empty string', { code: 'configuration_error' });
    }

    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch (error) {
      throw new ChatError(`Invalid chat base URL: ${baseUrl}`, { code: 'configuration_error', cause: error });
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ChatError(`Invalid chat base URL protocol: ${parsed.protocol}`, { code: 'configuration_error' });
    }

    if (parsed.username || parsed.password) {
      throw new ChatError('Credentials in chat base URL are not allowed', { code: 'configuration_error' });
    }

    if (typeof config.allowRemoteEndpoints !== 'undefined'
      && typeof config.allowRemoteEndpoints !== 'boolean') {
      throw new ChatError('allowRemoteEndpoints must be a boolean', { code: 'configuration_error' });
    }

    const allowRemoteEndpoints = config.allowRemoteEndpoints ?? false;
    if (!allowRemoteEndpoints && !DirectChatClient.isLoopbackUrl(baseUrl)) {
      throw new ChatError(`Remote endpoint rejected: ${baseUrl}. Set allowRemoteEndpoints=true to opt in.`, {
        code: 'remote_endpoint_rejected',
      });
    }

    if (typeof config.model !== 'undefined' && (typeof config.model !== 'string' || config.model.trim() === '')) {
      throw new ChatError('Chat model must be a non-empty string', { code: 'configuration_error' });
    }

    const timeoutMs = config.timeoutMs ?? config.timeout ?? 0;
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new ChatError('timeoutMs must be a finite, non-negative number', { code: 'configuration_error' });
    }

    if (typeof config.apiKey !== 'undefined' && typeof config.apiKey !== 'string') {
      throw new ChatError('apiKey must be a string', { code: 'configuration_error' });
    }

    if (typeof config.fetch !== 'undefined' && typeof config.fetch !== 'function') {
      throw new ChatError('fetch must be a function', { code: 'configuration_error' });
    }

    let fetchLike: FetchLike;
    try {
      fetchLike = config.fetch ?? (globalThis.fetch.bind(globalThis) as FetchLike);
    } catch (error) {
      throw new ChatError('No HTTP fetch implementation is available', { code: 'configuration_error', cause: error });
    }

    const headers = normalizeHeaders(config.headers);

    this.config = {
      provider,
      baseUrl,
      model: config.model ?? (provider === 'ollama' ? 'llama3' : 'gpt-4o-mini'),
      timeoutMs,
      allowRemoteEndpoints,
      fetch: fetchLike,
      apiKey: config.apiKey,
      headers,
    };
    this.defaultOptions = config.defaultOptions;
  }

  static isLoopbackUrl(url: string): boolean {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

    let host = parsed.hostname.toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    host = host.replace(/\.$/, '');

    if (host === '127.0.0.1' || host === '::1' || host === '::ffff:127.0.0.1' || host === '::ffff:7f00:1') return true;
    if (host === 'localhost' || host.endsWith('.localhost')) return true;
    return false;
  }

  private combineSignals(...signals: (AbortSignal | undefined)[]): AbortSignal | undefined {
    const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
    if (active.length === 0) return undefined;

    if (typeof AbortSignal.any === 'function') {
      try {
        return AbortSignal.any(active);
      } catch {
        // Fall through for runtimes whose AbortSignal.any exists but is incomplete.
      }
    }

    const alreadyAborted = active.find((signal) => signal.aborted);
    if (alreadyAborted) {
      const controller = new AbortController();
      controller.abort();
      return controller.signal;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    for (const signal of active) signal.addEventListener('abort', abort, { once: true });
    return controller.signal;
  }

  private async readResponse(res: Response): Promise<{ data: unknown; text: string }> {
    let text = '';
    const maybeResponse = res as Response & { json?: () => Promise<unknown> };

    if (typeof maybeResponse.text === 'function') {
      try {
        text = await maybeResponse.text();
      } catch {
        // Some injected fetch doubles only implement json(); fall back below.
      }
    }

    if (text !== '') {
      try {
        return { data: JSON.parse(text), text };
      } catch (error) {
        throw new ChatError('Invalid JSON response', { code: 'invalid_response', status: res.status, cause: { error, text } });
      }
    }

    if (typeof maybeResponse.json === 'function') {
      try {
        return { data: await maybeResponse.json(), text: '' };
      } catch (error) {
        throw new ChatError('Invalid JSON response', { code: 'invalid_response', status: res.status, cause: error });
      }
    }

    throw new ChatError('Invalid response body', { code: 'invalid_response', status: res.status });
  }

  private async handleResponse(res: Response, provider: ChatProvider, fallbackModel: string): Promise<ChatResponse> {
    if (!res.ok) {
      let detail = '';
      if (typeof res.text === 'function') {
        try {
          detail = await res.text();
        } catch {
          // Error details are best-effort only.
        }
      }
      throw new ChatError(`Request failed (${res.status})${detail ? `: ${detail}` : ''}`, {
        code: 'request_failed',
        status: res.status,
      });
    }

    const { data } = await this.readResponse(res);

    if (typeof data === 'string') {
      const message: ChatMessage = { role: 'assistant', content: data };
      return {
        provider,
        model: fallbackModel,
        message,
        content: data,
        text: data,
        finishReason: 'stop',
        finish_reason: 'stop',
        raw: data,
      };
    }

    if (provider === 'ollama') {
      if (!data || typeof data !== 'object') {
        throw new ChatError('Invalid Ollama chat response', { code: 'invalid_response', status: res.status });
      }
      const obj = data as {
        model?: unknown;
        message?: { role?: unknown; content?: unknown; [key: string]: unknown };
        content?: unknown;
        response?: unknown;
        done?: unknown;
      };
      const contentValue = obj.message?.content ?? obj.content ?? obj.response;
      const content = extractContent(contentValue);
      if (content === undefined) {
        throw new ChatError('Invalid Ollama chat response: missing message content', {
          code: 'invalid_response',
          status: res.status,
        });
      }
      const role = isChatRole(obj.message?.role) ? obj.message!.role as ChatRole : 'assistant';
      const finishReason = obj.done === false ? undefined : 'stop';
      const extra = obj.message && typeof obj.message === 'object' ? { ...obj.message } : {};
      delete extra.role;
      delete extra.content;
      const message: ChatMessage = { ...extra, role, content };
      return {
        provider: 'ollama',
        model: typeof obj.model === 'string' && obj.model !== '' ? obj.model : fallbackModel,
        message,
        content,
        text: content,
        finishReason,
        finish_reason: finishReason,
        raw: data,
      };
    }

    if (!data || typeof data !== 'object') {
      throw new ChatError('Invalid OpenAI-compatible chat response', { code: 'invalid_response', status: res.status });
    }

    const obj = data as {
      id?: unknown;
      model?: unknown;
      choices?: Array<{
        message?: { role?: unknown; content?: unknown; [key: string]: unknown };
        finish_reason?: unknown;
        finishReason?: unknown;
      }>;
      message?: { role?: unknown; content?: unknown; [key: string]: unknown };
      content?: unknown;
      finish_reason?: unknown;
      usage?: unknown;
    };

    const choice = Array.isArray(obj.choices) ? obj.choices[0] : undefined;
    const messageObject = choice?.message ?? obj.message;
    const contentValue = messageObject?.content ?? obj.content;
    const content = extractContent(contentValue);
    if (content === undefined) {
      throw new ChatError('Invalid OpenAI-compatible chat response: missing choices[0].message.content', {
        code: 'invalid_response',
        status: res.status,
      });
    }

    const role = isChatRole(messageObject?.role) ? messageObject!.role as ChatRole : 'assistant';
    const finishReason = typeof choice?.finish_reason === 'string'
      ? choice.finish_reason
      : typeof choice?.finishReason === 'string'
        ? choice.finishReason
        : typeof obj.finish_reason === 'string'
          ? obj.finish_reason
          : undefined;

    const extra = messageObject && typeof messageObject === 'object' ? { ...messageObject } : {};
    delete extra.role;
    delete extra.content;
    const message: ChatMessage = { ...extra, role, content };

    return {
      provider: 'openai',
      model: typeof obj.model === 'string' && obj.model !== '' ? obj.model : fallbackModel,
      message,
      content,
      text: content,
      finishReason,
      finish_reason: finishReason,
      usage: obj.usage,
      id: typeof obj.id === 'string' ? obj.id : undefined,
      raw: data,
    };
  }

  async chat(input: ChatMessage[], options?: ChatOptions): Promise<ChatResponse>;
  async chat(input: ChatRequest, options?: ChatOptions): Promise<ChatResponse>;
  async chat(input: ChatRequest | ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    if (!Array.isArray(input) && (!input || typeof input !== 'object')) {
      throw new ChatError('Chat input must be a message array or chat request', { code: 'configuration_error' });
    }

    let model: string;
    let messages: ChatMessage[];
    let requestFields: ChatOptions;

    if (Array.isArray(input)) {
      model = options?.model ?? this.defaultOptions?.model ?? this.config.model;
      messages = input;
      requestFields = {};
    } else {
      if (!Array.isArray(input.messages)) {
        throw new ChatError('Chat request messages must be an array', { code: 'configuration_error' });
      }
      model = input.model ?? options?.model ?? this.defaultOptions?.model ?? this.config.model;
      messages = input.messages;
      const { model: _model, messages: _messages, ...rest } = input;
      requestFields = rest;
    }

    const resolved: ChatOptions = { ...this.defaultOptions, ...requestFields, ...(options ?? {}) };

    const provider = resolved.provider ?? this.config.provider;
    if (provider !== 'ollama' && provider !== 'openai') {
      throw new ChatError(`Unsupported chat provider: ${String(provider)}`, { code: 'configuration_error' });
    }

    const baseUrl = resolved.baseUrl ?? resolved.baseURL ?? resolved.endpoint ?? resolved.host ?? resolved.url
      ?? this.config.baseUrl;

    if (typeof baseUrl !== 'string' || baseUrl.trim() === '') {
      throw new ChatError('Chat base URL must be a non-empty string', { code: 'configuration_error' });
    }

    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl);
    } catch (error) {
      throw new ChatError(`Invalid chat base URL: ${baseUrl}`, { code: 'configuration_error', cause: error });
    }
    if (parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') {
      throw new ChatError(`Invalid chat base URL protocol: ${parsedBaseUrl.protocol}`, { code: 'configuration_error' });
    }

    if (parsedBaseUrl.username || parsedBaseUrl.password) {
      throw new ChatError('Credentials in chat base URL are not allowed', { code: 'configuration_error' });
    }

    const allowRemoteEndpoints = resolved.allowRemoteEndpoints ?? this.config.allowRemoteEndpoints;
    if (typeof allowRemoteEndpoints !== 'boolean') {
      throw new ChatError('allowRemoteEndpoints must be a boolean', { code: 'configuration_error' });
    }
    if (!allowRemoteEndpoints && !DirectChatClient.isLoopbackUrl(baseUrl)) {
      throw new ChatError(`Remote endpoint rejected: ${baseUrl}. Set allowRemoteEndpoints=true to opt in.`, {
        code: 'remote_endpoint_rejected',
      });
    }

    if (typeof model !== 'string' || model.trim() === '') {
      throw new ChatError('model is required', { code: 'configuration_error' });
    }

    for (const message of messages) {
      if (!message || typeof message !== 'object') {
        throw new ChatError('Each chat message must be an object', { code: 'configuration_error' });
      }
      if (!isChatRole(message.role)) {
        throw new ChatError(`Invalid chat message role: ${String(message.role)}`, { code: 'configuration_error' });
      }
      if (typeof message.content !== 'string' && !Array.isArray(message.content)) {
        throw new ChatError('Chat message content must be a string or content-part array', { code: 'configuration_error' });
      }
      if (Array.isArray(message.content)) {
        for (const part of message.content) {
          if (!part || typeof part !== 'object' || typeof part.type !== 'string') {
            throw new ChatError('Each chat content part must be an object with a type', { code: 'configuration_error' });
          }
        }
      }
    }

    const temperature = resolved.temperature ?? this.defaultOptions?.temperature;
    const topP = resolved.top_p ?? resolved.topP ?? this.defaultOptions?.top_p ?? this.defaultOptions?.topP;
    const maxTokens = resolved.max_tokens ?? resolved.maxTokens ?? this.defaultOptions?.max_tokens ?? this.defaultOptions?.maxTokens;
    const format = resolved.format ?? this.defaultOptions?.format;
    const requestOptions = resolved.options ?? this.defaultOptions?.options;
    const apiKey = resolved.apiKey ?? this.config.apiKey;
    const timeoutValue = resolved.timeoutMs ?? resolved.timeout ?? this.config.timeoutMs;

    if (typeof timeoutValue !== 'number' || !Number.isFinite(timeoutValue) || timeoutValue < 0) {
      throw new ChatError('timeoutMs must be a finite, non-negative number', { code: 'configuration_error' });
    }
    const timeoutMs = timeoutValue;

    const callerSignal = resolved.signal;
    if (typeof callerSignal !== 'undefined' && !(callerSignal instanceof AbortSignal)) {
      throw new ChatError('signal must be an AbortSignal', { code: 'configuration_error' });
    }

    if (typeof apiKey !== 'undefined' && typeof apiKey !== 'string') {
      throw new ChatError('apiKey must be a string', { code: 'configuration_error' });
    }

    const timeoutController = new AbortController();
    const timeoutSignal = timeoutMs > 0 ? timeoutController.signal : undefined;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    if (callerSignal?.aborted) {
      throw new ChatError('Chat request aborted', { code: 'aborted', cause: callerSignal.reason });
    }

    const combinedSignal = this.combineSignals(callerSignal, timeoutSignal);

    let headers: Record<string, string> = {
      'content-type': 'application/json',
      ...this.config.headers,
    };

    try {
      const resolvedHeaders = normalizeHeaders(resolved.headers);
      headers = { ...headers, ...resolvedHeaders };
    } catch (error) {
      if (error instanceof ChatError) throw error;
      throw new ChatError('Invalid chat headers', { code: 'configuration_error', cause: error });
    }

    // API keys are scoped to this request and are sent only in-memory as an Authorization header.
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    let body: string;

    try {
      if (provider === 'ollama') {
        const ollamaOptions: Record<string, unknown> = requestOptions ? { ...requestOptions } : {};
        if (temperature !== undefined) ollamaOptions.temperature = temperature;
        if (topP !== undefined) ollamaOptions.top_p = topP;
        if (maxTokens !== undefined) ollamaOptions.num_predict = maxTokens;

        body = JSON.stringify({
          model,
          messages: messages.map(serializeMessage),
          stream: false,
          ...(format !== undefined ? { format } : {}),
          ...(Object.keys(ollamaOptions).length > 0 ? { options: ollamaOptions } : {}),
        });
      } else {
        const payload: Record<string, unknown> = {
          model,
          stream: false,
          messages: messages.map(serializeMessage),
        };
        if (temperature !== undefined) payload.temperature = temperature;
        if (topP !== undefined) payload.top_p = topP;
        if (maxTokens !== undefined) payload.max_tokens = maxTokens;
        body = JSON.stringify(payload);
      }
    } catch (error) {
      throw new ChatError('Failed to encode chat request', { code: 'configuration_error', cause: error });
    }

    let url: string;
    try {
      url = endpointUrl(baseUrl, provider);
    } catch (error) {
      throw new ChatError(`Invalid chat base URL: ${baseUrl}`, { code: 'configuration_error', cause: error });
    }

    const init: RequestInit = {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
    };
    if (combinedSignal) init.signal = combinedSignal;

    let removeCallerAbortListener: (() => void) | undefined;

    try {
      const fetchPromise = this.config.fetch(url, init);

      const timeoutPromise: Promise<never> | undefined = timeoutMs > 0
        ? new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            timeoutController.abort();
            reject(new ChatError('Chat request timed out', { code: 'timeout' }));
          }, timeoutMs);
        })
        : undefined;

      const callerAbortPromise: Promise<never> | undefined = callerSignal
        ? new Promise<never>((_, reject) => {
          const onAbort = () => {
            reject(new ChatError('Chat request aborted', { code: 'aborted', cause: callerSignal.reason }));
          };
          if (callerSignal.aborted) {
            onAbort();
          } else {
            callerSignal.addEventListener('abort', onAbort, { once: true });
            removeCallerAbortListener = () => callerSignal.removeEventListener('abort', onAbort);
          }
        })
        : undefined;

      const races: Promise<unknown>[] = [fetchPromise];
      if (timeoutPromise) races.push(timeoutPromise);
      if (callerAbortPromise) races.push(callerAbortPromise);

      const response = await Promise.race(races) as Response;

      if (timeoutSignal?.aborted) {
        throw new ChatError('Chat request timed out', { code: 'timeout' });
      }
      if (callerSignal?.aborted || combinedSignal?.aborted) {
        throw new ChatError('Chat request aborted', {
          code: 'aborted',
          cause: callerSignal?.reason,
        });
      }
      return await this.handleResponse(response, provider, model);
    } catch (error) {
      if (timeoutSignal?.aborted) {
        throw new ChatError('Chat request timed out', { code: 'timeout', cause: error });
      }
      if (callerSignal?.aborted || isAbortError(error)) {
        throw new ChatError('Chat request aborted', { code: 'aborted', cause: error });
      }
      if (error instanceof ChatError) throw error;
      throw new ChatError('Chat HTTP request failed', { code: 'request_failed', cause: error });
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (removeCallerAbortListener) removeCallerAbortListener();
    }
  }

  async complete(messages: ChatMessage[], options?: ChatOptions): Promise<string>;
  async complete(prompt: string, options?: ChatOptions): Promise<string>;
  async complete(input: string | ChatMessage[], options?: ChatOptions): Promise<string> {
    const messages: ChatMessage[] = typeof input === 'string' ? [{ role: 'user', content: input }] : input;
    const response = await this.chat(messages, options);
    return response.content;
  }

  async send(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResponse> {
    return this.chat(messages, options);
  }
}

export const ChatClient = DirectChatClient;
export const createChatClient = (
  config: ChatProviderConfig | OllamaConfig | OpenAICompatibleConfig,
): DirectChatClient => new DirectChatClient(config);
export const createChat = createChatClient;
export const createChatProvider = createChatClient;
export const createOllamaChat = (config: Omit<OllamaConfig, 'provider'> & { provider?: 'ollama' }): DirectChatClient =>
  createChatClient({ ...config, provider: 'ollama' });
export const createOpenAIChat = (config: Omit<OpenAICompatibleConfig, 'provider'> & { provider?: 'openai' }): DirectChatClient =>
  createChatClient({ ...config, provider: 'openai' });

export class OllamaChatClient extends DirectChatClient {
  constructor(config: Omit<OllamaConfig, 'provider'> & { provider?: 'ollama' }) {
    super({ ...config, provider: 'ollama' });
  }
}

export class OpenAIChatClient extends DirectChatClient {
  constructor(config: Omit<OpenAICompatibleConfig, 'provider'> & { provider?: 'openai' }) {
    super({ ...config, provider: 'openai' });
  }
}
