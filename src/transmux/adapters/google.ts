import type {
  AdapterContext,
  EntryStreamState,
  IRMessage,
  IRRequest,
  IRResponse,
  IRStreamEvent,
  StreamState,
  TransmuxAdapter,
} from '../types.js';

const MAX_SIG_CACHE = 5000;
const thoughtSignatureCache = new Map<string, string>();

function cacheThoughtSignature(id: string | undefined, name: string, argsStr: string, sig: string | undefined) {
  if (!sig) return;
  if (thoughtSignatureCache.size >= MAX_SIG_CACHE) {
    const firstKey = thoughtSignatureCache.keys().next().value;
    if (firstKey !== undefined) thoughtSignatureCache.delete(firstKey);
  }
  if (id) thoughtSignatureCache.set(id, sig);
  thoughtSignatureCache.set(`${name}:${argsStr}`, sig);
}

function resolveThoughtSignature(id: string | undefined, name: string, argsStr: string, explicit?: string): string {
  if (explicit) return explicit;
  if (id && thoughtSignatureCache.has(id)) return thoughtSignatureCache.get(id)!;
  const fallbackKey = `${name}:${argsStr}`;
  if (thoughtSignatureCache.has(fallbackKey)) return thoughtSignatureCache.get(fallbackKey)!;
  return 'skip_thought_signature_validator';
}

function isPlainObject(v: unknown): v is Record<string, any> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// ==================== 入口：Gemini body -> IR ====================

function parseGoogleRequest(
  body: any,
  ctx: { requestedModel: string; forwardModel: string; stream: boolean }
): IRRequest {
  const messages: IRMessage[] = [];

  if (body?.systemInstruction) {
    const text = extractPartsText(body.systemInstruction.parts);
    if (text) messages.push({ role: 'system', content: text });
  }

  for (const item of body?.contents ?? []) {
    const role: IRMessage['role'] = item.role === 'model' ? 'assistant' : item.role === 'system' ? 'system' : 'user';
    const parts: IRMessage['parts'] = [];
    for (const part of item.parts ?? []) {
      if (!isPlainObject(part)) continue;
      if (typeof part.text === 'string' && part.text) {
        parts.push({ type: 'text', text: part.text });
      } else if (part.inlineData && part.inlineData.data) {
        parts.push({
          type: 'image',
          data: part.inlineData.data,
          media_type: part.inlineData.mimeType,
        });
      } else if (part.inline_data && part.inline_data.data) {
        parts.push({
          type: 'image',
          data: part.inline_data.data,
          media_type: part.inline_data.mime_type,
        });
      } else if (part.fileData && part.fileData.fileUri) {
        parts.push({ type: 'image', url: part.fileData.fileUri });
      } else if (part.functionCall && part.functionCall.name) {
        parts.push({
          type: 'tool-call',
          name: part.functionCall.name,
          arguments: JSON.stringify(part.functionCall.args ?? {}),
        });
      } else if (part.functionResponse && part.functionResponse.name) {
        parts.push({
          type: 'tool-result',
          name: part.functionResponse.name,
          content: JSON.stringify(part.functionResponse.response ?? ''),
        });
      }
    }
    if (parts.length === 0) continue;
    // 纯文本 parts 归一化为 content
    if (parts.every(p => p.type === 'text')) {
      messages.push({ role, content: parts.map(p => (p as any).text).join('\n') });
    } else {
      messages.push({ role, parts });
    }
  }

  const tools: IRRequest['tools'] = [];
  for (const tool of body?.tools ?? []) {
    for (const fn of tool?.functionDeclarations ?? []) {
      tools.push({
        type: 'function',
        function: {
          name: fn.name ?? '',
          ...(fn.description ? { description: fn.description } : {}),
          ...(fn.parameters ? { parameters: fn.parameters } : {}),
          ...(typeof fn.thought_signature === 'string' ? { thought_signature: fn.thought_signature } : {}),
        },
      });
    }
  }

  const gc = body?.generationConfig ?? {};
  const params: IRRequest['params'] = {};
  if (gc.temperature !== undefined) params.temperature = gc.temperature;
  if (gc.topP !== undefined) params.top_p = gc.topP;
  if (gc.maxOutputTokens !== undefined) params.max_tokens = gc.maxOutputTokens;
  if (gc.stopSequences !== undefined) params.stop = gc.stopSequences;
  if (gc.responseMimeType !== undefined) {
    params.response_format = { type: gc.responseMimeType === 'application/json' ? 'json_object' : 'text' };
  }

  return {
    model: ctx.requestedModel,
    forwardModel: ctx.forwardModel,
    messages,
    ...(tools.length > 0 ? { tools } : {}),
    params,
    stream: ctx.stream,
  };
}

function extractPartsText(parts: any[]): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p: any) => p && typeof p.text === 'string')
    .map((p: any) => p.text)
    .join('\n');
}

// ==================== 上游：IR -> Gemini body ====================

const GEMINI_UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  '$defs',
  '$comment',
  'definitions',
  '$ref',
  '$id',
  'additionalProperties',
  'unevaluatedProperties',
  'patternProperties',
  'propertyNames',
  'default',
  'const',
  'examples',
  'title',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'strict',
  'not',
  'if',
  'then',
  'else',
  'dependentRequired',
  'prefixItems',
  'readOnly',
  'writeOnly',
  'deprecated',
]);

function sanitizeGeminiSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);

  // Unwrap anyOf / oneOf (common from Zod .nullable() / .optional())
  const union = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
  if (union && union.length > 0) {
    const hasNull = union.some((u: any) => u?.type === 'null');
    const nonNull = union.find((u: any) => u?.type !== 'null') || union[0];
    const merged = {
      ...nonNull,
      ...(schema.description && !nonNull?.description ? { description: schema.description } : {}),
      ...(hasNull ? { nullable: true } : {}),
    };
    return sanitizeGeminiSchema(merged);
  }

  // Resolve effective type first so we know how to sanitize `enum`
  let resolvedType: string | undefined;
  let nullableFromType = false;
  if (Array.isArray(schema.type)) {
    resolvedType = String(schema.type.find((t: any) => t !== 'null') || 'string');
    nullableFromType = schema.type.includes('null');
  } else if (typeof schema.type === 'string') {
    resolvedType = schema.type;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (GEMINI_UNSUPPORTED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'type') {
      if (resolvedType) out.type = resolvedType;
      if (nullableFromType) out.nullable = true;
      continue;
    }
    if (k === 'format' && v !== 'enum' && v !== 'date-time') {
      continue;
    }
    if (k === 'enum' && Array.isArray(v)) {
      const hasNull = v.some((item) => item === null);
      if (hasNull) out.nullable = true;
      const nonNullValues = v.filter((item) => item !== null && item !== undefined);
      const lowerType = (resolvedType || '').toLowerCase();
      if (!lowerType || lowerType === 'string') {
        // Vertex AI / Gemini Schema.enum is `repeated string` — every value MUST be TYPE_STRING
        if (nonNullValues.length > 0) {
          out.type = resolvedType || 'string';
          out.enum = nonNullValues.map((item) => String(item));
        }
      } else if (nonNullValues.length > 0 && lowerType !== 'boolean') {
        // Non-string enums (e.g. integer/number) are rejected by Vertex AI Protobuf; preserve hint in description
        const hint = `Allowed values: ${nonNullValues.join(', ')}`;
        out.description = out.description ? `${out.description} (${hint})` : hint;
      }
      continue;
    }
    out[k] = sanitizeGeminiSchema(v);
  }

  // Preserve description hint if description came after enum in key order
  if (
    Array.isArray(schema.enum) &&
    resolvedType &&
    !['string', 'boolean'].includes(resolvedType.toLowerCase()) &&
    typeof schema.description === 'string'
  ) {
    const nonNullValues = schema.enum.filter((item: any) => item !== null && item !== undefined);
    if (nonNullValues.length > 0) {
      const hint = `Allowed values: ${nonNullValues.join(', ')}`;
      out.description = schema.description.includes(hint)
        ? schema.description
        : `${schema.description} (${hint})`;
    }
  }

  // Ensure `required` only references existing keys in `properties`
  if (Array.isArray(out.required) && out.properties && typeof out.properties === 'object') {
    const propKeys = new Set(Object.keys(out.properties as Record<string, unknown>));
    const filteredReq = (out.required as unknown[]).filter(
      (r): r is string => typeof r === 'string' && propKeys.has(r)
    );
    if (filteredReq.length > 0) {
      out.required = filteredReq;
    } else {
      delete out.required;
    }
  }

  return out;
}

function toGoogleRequest(ir: IRRequest): any {
  // Build tool_call_id -> function name map so OpenAI tool results (which lack name) resolve properly
  const toolCallIdToName = new Map<string, string>();
  for (const m of ir.messages) {
    for (const p of m.parts ?? []) {
      if (p.type === 'tool-call' && p.id && p.name) {
        toolCallIdToName.set(p.id, p.name);
      }
    }
  }

  const systemMessages = ir.messages.filter(m => m.role === 'system');
  const rawContents = ir.messages
    .filter(m => m.role !== 'system')
    .map(m => {
      const role = m.role === 'assistant' ? 'model' : 'user';
      const parts: any[] = [];
      const msgParts = m.parts ?? (m.content ? [{ type: 'text' as const, text: m.content }] : []);
      for (const p of msgParts) {
        if (p.type === 'text') {
          if (p.text) parts.push({ text: p.text });
        } else if (p.type === 'image') {
          if (p.data) {
            parts.push({ inlineData: { mimeType: p.media_type ?? 'image/png', data: p.data } });
          } else if (p.url) {
            if (p.url.startsWith('gs://') || p.url.startsWith('http')) {
              parts.push({ fileData: { mimeType: p.media_type ?? 'image/png', fileUri: p.url } });
            } else {
              parts.push({ text: `[Image: ${p.url}]` });
            }
          }
        } else if (p.type === 'tool-call') {
          const fcPart: any = {
            functionCall: { name: p.name, args: safeJsonParse(p.arguments, {}) },
            thoughtSignature: resolveThoughtSignature(p.id, p.name, p.arguments || '{}', (p as any).thought_signature),
          };
          parts.push(fcPart);
        } else if (p.type === 'tool-result') {
          const resolvedName = p.name || (p.tool_call_id ? toolCallIdToName.get(p.tool_call_id) : undefined) || 'tool';
          const parsedResp = safeJsonParse(p.content, null);
          const responseObj = isPlainObject(parsedResp)
            ? parsedResp
            : { result: parsedResp !== null ? parsedResp : (p.content ?? '') };
          parts.push({ functionResponse: { name: resolvedName, response: responseObj } });
        }
      }
      return { role, parts, isToolResult: m.role === 'tool' };
    })
    .filter(c => c.parts.length > 0);

  // Merge consecutive turns with the same role (e.g. multiple OpenAI `role: "tool"` messages
  // after a multi-tool assistant turn MUST be combined into a single `user` turn for Gemini/Vertex).
  // However, NEVER merge a `functionResponse` turn with a regular `user` text/image turn:
  // Vertex AI (e.g. gemini-4-hydrogen) rejects `[functionResponse, text]` in the same `user` turn
  // with `Requests ending with a model turn are not supported.`. Separate them with a `model` ack.
  const contents: Array<{ role: string; parts: any[]; isToolResult?: boolean }> = [];
  for (const c of rawContents) {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === c.role) {
      if (Boolean(prev.isToolResult) === Boolean(c.isToolResult)) {
        prev.parts.push(...c.parts);
      } else {
        if (c.role === 'user') {
          contents.push({ role: 'model', parts: [{ text: 'OK.' }] });
        }
        contents.push(c);
      }
    } else {
      contents.push(c);
    }
  }

  // Gemini / Vertex AI strictly requires:
  // 1. Every `model` turn containing `functionCall` parts MUST be immediately followed by a `user` turn
  //    with the exact same number of `functionResponse` parts.
  // 2. `contents` MUST NOT be empty and MUST NOT end with a `model` turn.
  for (let i = 0; i < contents.length; i++) {
    const turn = contents[i];
    if (turn.role !== 'model') continue;
    const fcParts = turn.parts.filter((p: any) => p?.functionCall?.name);
    if (fcParts.length === 0) continue;

    const next = contents[i + 1];
    if (!next || next.role !== 'user') {
      const syntheticResponses = fcParts.map((p: any) => ({
        functionResponse: {
          name: p.functionCall.name,
          response: { error: 'Tool call was interrupted or no result was provided.' },
        },
      }));
      contents.splice(i + 1, 0, { role: 'user', parts: syntheticResponses });
    } else {
      const frCount = next.parts.filter((p: any) => p?.functionResponse).length;
      if (frCount < fcParts.length) {
        const missing = fcParts.slice(frCount).map((p: any) => ({
          functionResponse: {
            name: p.functionCall.name,
            response: { error: 'Tool call was interrupted or no result was provided.' },
          },
        }));
        next.parts.unshift(...missing);
      }
    }
  }

  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Hello.' }] });
  } else if (contents[contents.length - 1].role === 'model') {
    contents.push({ role: 'user', parts: [{ text: 'Continue.' }] });
  }

  const body: any = {};
  if (systemMessages.length > 0) {
    const sysParts = systemMessages
      .flatMap(m => m.parts ? m.parts.filter(p => p.type === 'text').map(p => ({ text: (p as any).text })) : (m.content ? [{ text: m.content }] : []))
      .filter(p => p.text);
    if (sysParts.length > 0) {
      body.systemInstruction = { parts: sysParts };
    }
  }
  body.contents = contents.map(({ role, parts }) => ({ role, parts }));

  const gc: Record<string, unknown> = {};
  if (ir.params.temperature !== undefined) gc.temperature = ir.params.temperature;
  if (ir.params.top_p !== undefined) gc.topP = ir.params.top_p;
  if (ir.params.max_tokens !== undefined) gc.maxOutputTokens = ir.params.max_tokens;
  if (ir.params.stop !== undefined) {
    gc.stopSequences = Array.isArray(ir.params.stop) ? ir.params.stop : [ir.params.stop];
  }
  if (ir.params.response_format !== undefined) {
    gc.responseMimeType = (ir.params.response_format as any)?.type === 'json_object' ? 'application/json' : 'text/plain';
  }
  const targetModelName = ir.forwardModel || ir.model || '';
  const isThinkingModel = /gemini-(2\.5|3|4)|thinking/i.test(targetModelName);
  const usesThinkingLevel = /gemini-(3|4)/i.test(targetModelName);

  const resolveGeminiThinkingLevel = (effort?: string, budget?: number): string | undefined => {
    if (effort) {
      const e = effort.toLowerCase();
      if (e === 'minimal') return 'MINIMAL';
      if (e === 'low') return 'LOW';
      if (e === 'medium') return 'MEDIUM';
      if (e === 'high') return 'HIGH';
      if (e === 'xhigh' || e === 'max') return 'XHIGH';
    }
    if (budget && budget > 0) {
      if (budget <= 1024) return 'MINIMAL';
      if (budget <= 4096) return 'LOW';
      if (budget <= 12288) return 'MEDIUM';
      return 'HIGH';
    }
    return undefined;
  };

  if (ir.params.thinking?.type === 'enabled') {
    if (usesThinkingLevel) {
      const level = resolveGeminiThinkingLevel(ir.params.thinking.effort, ir.params.thinking.budget_tokens);
      gc.thinkingConfig = {
        includeThoughts: true,
        ...(level ? { thinkingLevel: level } : {}),
      };
    } else {
      gc.thinkingConfig = {
        includeThoughts: true,
        ...(ir.params.thinking.budget_tokens ? { thinkingBudget: ir.params.thinking.budget_tokens } : {}),
      };
    }
  } else if (ir.params.thinking?.type !== 'disabled' && isThinkingModel) {
    gc.thinkingConfig = { includeThoughts: true };
  }
  if (Object.keys(gc).length > 0) body.generationConfig = gc;

  if (ir.tools && ir.tools.length > 0) {
    body.tools = [{
      functionDeclarations: ir.tools.map(t => {
        const fd: Record<string, unknown> = {
          name: t.function.name,
          ...(t.function.description ? { description: t.function.description } : {}),
          ...(t.function.parameters ? { parameters: sanitizeGeminiSchema(t.function.parameters) } : {}),
        };
        if (t.function.thought_signature) fd.thought_signature = t.function.thought_signature;
        return fd;
      }),
    }];
  }

  return body;
}

function safeJsonParse(s: string, fallback: unknown): unknown {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

// ==================== 上游：Gemini 非流式响应 -> IR ====================

function fromGoogleResponse(body: any, ctx: AdapterContext): IRResponse {
  const candidate = body?.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  let content = '';
  let reasoning = '';
  const toolCalls: IRResponse['tool_calls'] = [];
  for (const part of parts) {
    if (part?.text) {
      if (part.thought === true) {
        reasoning += part.text;
      } else {
        content += part.text;
      }
    } else if (part?.functionCall && part.functionCall.name) {
      const callId = part.functionCall.id ?? `call_${Date.now()}_${toolCalls.length}`;
      const argsStr = JSON.stringify(part.functionCall.args ?? {});
      const sig =
        typeof part.thoughtSignature === 'string' ? part.thoughtSignature
        : typeof part.thought_signature === 'string' ? part.thought_signature
        : typeof part.functionCall.thoughtSignature === 'string' ? part.functionCall.thoughtSignature
        : typeof part.functionCall.thought_signature === 'string' ? part.functionCall.thought_signature
        : undefined;
      cacheThoughtSignature(callId, part.functionCall.name, argsStr, sig);
      toolCalls.push({
        id: callId,
        name: part.functionCall.name,
        arguments: argsStr,
        extra_content: sig,
      });
    }
  }
  const usage = body?.usageMetadata;
  return {
    id: `chatcmpl-${Date.now()}`,
    model: ctx.model,
    content,
    ...(reasoning ? { reasoning } : {}),
    tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
    finish_reason: candidate?.finishReason === 'STOP' ? 'stop'
      : candidate?.finishReason === 'MAX_TOKENS' ? 'length'
      : candidate?.finishReason ?? null,
    usage: usage
      ? {
          input_tokens: usage.promptTokenCount ?? 0,
          output_tokens: usage.candidatesTokenCount ?? 0,
          total_tokens: usage.totalTokenCount ?? 0,
          ...(usage.cachedContentTokenCount ? { cache_read_tokens: usage.cachedContentTokenCount } : {}),
        }
      : undefined,
  };
}

// ==================== 上游：Gemini 流式 -> IR ====================

function createGoogleStreamState(): StreamState {
  return { contentBlockIndex: 0, toolArgs: {}, toolNames: {}, toolIds: {} };
}

function fromGoogleStreamEvent(payload: any, state: StreamState, ctx: AdapterContext): IRStreamEvent[] {
  if (!payload) return [];
  const events: IRStreamEvent[] = [];
  const candidates = payload.candidates ?? [];
  const parts = candidates[0]?.content?.parts ?? [];
  for (const part of parts) {
    if (part?.text) {
      if (part.thought === true) {
        events.push({ type: 'reasoning', text: part.text });
      } else {
        events.push({ type: 'text', text: part.text });
      }
    } else if (part?.functionCall && part.functionCall.name) {
      const fc = part.functionCall;
      const callIdx = state.contentBlockIndex++;
      const callId = fc.id ?? `call_${Date.now()}_${callIdx}`;
      const argsStr = JSON.stringify(fc.args ?? {});
      const sig =
        typeof part.thoughtSignature === 'string' ? part.thoughtSignature
        : typeof part.thought_signature === 'string' ? part.thought_signature
        : typeof fc.thoughtSignature === 'string' ? fc.thoughtSignature
        : typeof fc.thought_signature === 'string' ? fc.thought_signature
        : undefined;
      cacheThoughtSignature(callId, fc.name, argsStr, sig);
      events.push({
        type: 'tool-call',
        index: callIdx,
        id: callId,
        name: fc.name,
        arguments: argsStr,
        ...(sig ? { thought_signature: sig } : {}),
      } as any);
    }
  }
  const finishRaw = candidates[0]?.finishReason ?? payload.finishReason;
  if (finishRaw) {
    const finish = finishRaw === 'STOP' ? 'stop'
      : finishRaw === 'MAX_TOKENS' ? 'length'
      : finishRaw;
    events.push({ type: 'done', finish_reason: finish });
  }
  if (payload.usageMetadata) {
    const usage = payload.usageMetadata;
    events.push({
      type: 'usage',
      usage: {
        input_tokens: usage.promptTokenCount ?? 0,
        output_tokens: usage.candidatesTokenCount ?? 0,
        total_tokens: usage.totalTokenCount ?? 0,
        ...(usage.cachedContentTokenCount ? { cache_read_tokens: usage.cachedContentTokenCount } : {}),
      },
      finish_reason: candidates[0]?.finishReason ?? null,
    });
  }
  return events;
}

// ==================== 入口：IR -> Gemini 响应 ====================

function serializeGoogleResponse(ir: IRResponse, requestedModel: string): any {
  const parts: any[] = [];
  if (ir.content) parts.push({ text: ir.content });
  if (ir.tool_calls && ir.tool_calls.length > 0) {
    for (const tc of ir.tool_calls) {
      parts.push({ functionCall: { name: tc.name, args: safeJsonParse(tc.arguments, {}) } });
    }
  }
  return {
    candidates: [{
      content: { parts, role: 'model' },
      finishReason: ir.finish_reason === 'stop' ? 'STOP'
        : ir.finish_reason === 'length' ? 'MAX_TOKENS'
        : ir.finish_reason === 'tool_calls' ? 'STOP'
        : 'STOP',
      safetyRatings: [],
    }],
    modelVersion: requestedModel,
    usageMetadata: ir.usage
      ? {
          promptTokenCount: ir.usage.input_tokens,
          candidatesTokenCount: ir.usage.output_tokens,
          totalTokenCount: ir.usage.total_tokens,
        }
      : undefined,
  };
}

function createGoogleEntryState(): EntryStreamState {
  return { started: false, contentBlockStarted: false, contentBlockIndex: 0 };
}

function serializeGoogleStreamEvent(
  evt: IRStreamEvent,
  requestedModel: string,
  state: EntryStreamState,
): string | null {
  if (evt.type === 'error') {
    return `data: ${JSON.stringify({
      candidates: [],
      error: { message: evt.message, code: evt.code ?? 'transmux_error' },
    })}\n\n`;
  }
  const parts: any[] = [];
  let finishReason: string | null = null;
  if (evt.type === 'text') {
    parts.push({ text: evt.text });
  } else if (evt.type === 'tool-call') {
    parts.push({
      functionCall: {
        name: evt.name,
        args: evt.arguments ? safeJsonParse(evt.arguments, {}) : {},
      },
    });
  } else if (evt.type === 'reasoning') {
    parts.push({ text: `[thinking: ${evt.text}]` });
  } else if (evt.type === 'done') {
    finishReason = evt.finish_reason === 'stop' ? 'STOP'
      : evt.finish_reason === 'length' ? 'MAX_TOKENS'
      : (evt.finish_reason ?? null);
  } else if (evt.type === 'usage') {
    if (evt.finish_reason) {
      finishReason = evt.finish_reason === 'stop' ? 'STOP'
        : evt.finish_reason === 'length' ? 'MAX_TOKENS'
        : evt.finish_reason;
    }
  }
  if (parts.length === 0 && !finishReason && evt.type !== 'usage') return null;
  const payload: any = {
    candidates: [{
      content: { parts, role: 'model' },
      ...(finishReason ? { finishReason } : {}),
    }],
  };
  if (evt.type === 'usage' && evt.usage) {
    payload.usageMetadata = {
      promptTokenCount: evt.usage.input_tokens,
      candidatesTokenCount: evt.usage.output_tokens,
      totalTokenCount: evt.usage.total_tokens,
    };
  }
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function googleStreamDone(): string {
  return '';
}

export const googleAdapter: TransmuxAdapter = {
  protocol: 'google',
  variants: ['generate-content', 'stream-generate-content'],

  parseRequest: parseGoogleRequest,
  toRequest: toGoogleRequest,
  fromResponse: fromGoogleResponse,
  createStreamState: createGoogleStreamState,
  fromStreamEvent: fromGoogleStreamEvent,
  serializeResponse: serializeGoogleResponse,
  createEntryState: createGoogleEntryState,
  serializeStreamEvent: serializeGoogleStreamEvent,
  streamDone: googleStreamDone,

  // ---------- 嵌入（Gemini embedContent） ----------
  parseEmbeddingRequest(body: any, ctx: { requestedModel: string; forwardModel: string }): any {
    const inputs = Array.isArray(body?.input) ? body.input : [body?.input ?? ''];
    return {
      model: ctx.requestedModel,
      forwardModel: ctx.forwardModel,
      input: inputs,
      encoding_format: body?.encoding_format,
    };
  },
  toEmbeddingRequest(ir: any): any {
    const inputs = Array.isArray(ir.input) ? ir.input : [ir.input];
    const content = { parts: [{ text: String(inputs[0] ?? '') }] };
    return { model: `models/${ir.forwardModel}`, content };
  },
  fromEmbeddingResponse(body: any, requestedModel: string): any {
    const values = body?.embedding?.values ?? body?.values ?? [];
    return {
      object: 'list',
      data: [{ object: 'embedding', embedding: values, index: 0 }],
      model: requestedModel,
      usage: { prompt_tokens: 0, total_tokens: 0 },
    };
  },
  serializeEmbeddingResponse(ir: any, _requestedModel: string): any {
    return ir;
  },
};
