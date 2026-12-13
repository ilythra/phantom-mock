import { Router, Request, Response } from 'express';
import { AuthRequest } from '../middleware.js';
import { buildResponse, buildStreamChunk, buildStreamDone, generateRequestId } from '../responseBuilder.js';
import { addPendingRequest, removePendingRequest, type PendingRequest } from '../requestStore.js';
import { broadcastRequest, getConnectedClientsCount } from '../websocket.js';
import { hasReverseClients, broadcastRequestToReverseClients } from '../reverseWebSocket.js';
import { getModel, getUserById, updateUser, createUsageRecord, getAllModels, getNodeById, selectProviderKeyRoundRobin, getProviderById, getSettings, getUpstreamTimeoutMs } from '../storage.js';
import { calculateCost, calculateTokens } from '../billing.js';
import { isModelForwardingConfigured, shouldUseNodeForwarding, hideKey, resolveForwardUrl, getForwardModelName, getEffectiveApiKey, mergeHeaders } from '../forwarder.js';
import { transmuxForward, transmuxForwardStream, transmuxImageForward } from '../transmux/connect.js';
import { selectModelTarget, applyModelTarget } from '../forwarding/targets.js';
import { buildForwardHeaders, endpointForTarget, resolveEndpointUrl } from '../forwarding/urlAndHeaders.js';
import { getAdapter } from '../transmux/registry.js';
import { openaiAdapter } from '../transmux/adapters/openai.js';
import type { AdapterContext, TransmuxProtocol } from '../transmux/types.js';
import { sendRequestToNode, isNodeConnected } from '../reverseWebSocket.js';
import { ActiveChatRun, activeRuns, estimateServerTokens } from '../chatRunManager.js';

// 存储流式响应的内容（用于会话自动更新）
const streamContentMap = new Map<string, string>();
import { getContentString, extractApiKey } from '../routes/v1/utils.js';
import type { Message } from '../types.js';
import { BUILTIN_TOOLS, BUILTIN_TOOL_NAMES, executeBuiltinTool, hasBuiltinTools } from '../tools/builtin.js';
import {
  createChatSession,
  getChatSessionById,
  updateChatSession,
  deleteChatSession,
  getUserChatSessions
} from '../db/chatSessions.js';

const router: Router = Router();

// 节点请求超时时间（30秒）
const NODE_REQUEST_TIMEOUT = 30000;

/**
 * POST /api/chat - 用户聊天接口（使用 JWT 认证）
 * 这个接口专门用于前端 chatui，使用 JWT 令牌而不是 API Key
 */
router.post('/', async (req: AuthRequest, res: Response) => {
  try {
    const body = req.body;

    if (!body.model || !body.messages || !Array.isArray(body.messages)) {
      return res.status(400).json({
        error: {
          message: 'Invalid request: model and messages are required',
          type: 'invalid_request_error',
        }
      });
    }

    // 从 JWT 认证中间件获取用户信息
    const userId = req.userId;
    const user = req.user;

    if (!userId) {
      return res.status(401).json({
        error: {
          message: 'Authentication required',
          type: 'authentication_error',
        }
      });
    }

    // 自动会话更新：如果提供了sessionId，由后端统一持久化用户消息与标题（支持回滚重发/编辑）
    const sessionId = body.sessionId;
    const baseMessageCount = typeof body.baseMessageCount === 'number' ? body.baseMessageCount : undefined;
    const userFiles = Array.isArray(body.userFiles) ? body.userFiles : undefined;
    const userDisplayText = typeof body.userDisplayText === 'string' ? body.userDisplayText : undefined;
    delete body.baseMessageCount;
    delete body.userFiles;
    delete body.userDisplayText;

    if (sessionId) {
      try {
        const session = await getChatSessionById(sessionId);

        if (session && session.ownerId === userId) {
          const userMessage = body.messages[body.messages.length - 1];
          if (userMessage && userMessage.role === 'user') {
            const baseMsgs =
              baseMessageCount !== undefined && baseMessageCount >= 0
                ? session.messages.slice(0, baseMessageCount)
                : session.messages;
            const rawText =
              userDisplayText !== undefined
                ? userDisplayText
                : typeof userMessage.content === 'string'
                ? userMessage.content
                : getContentString(userMessage.content);
            const newMessages = [
              ...baseMsgs,
              {
                role: userMessage.role,
                content: rawText,
                timestamp: Date.now(),
                ...(userFiles && userFiles.length > 0 ? { files: userFiles } : {}),
              },
            ];

            const updates: any = {
              messages: newMessages,
              model: body.model,
              updatedAt: Date.now(),
            };
            if (baseMsgs.length === 0 && rawText.trim() && (!session.title || session.title === '新对话')) {
              updates.title = rawText.trim().slice(0, 32) + (rawText.trim().length > 32 ? '...' : '');
            }

            await updateChatSession(sessionId, updates);
          }
        }
      } catch (error) {
        console.error('[User Chat] Failed to update session with user message:', error);
      }
    }

    // 检查模型是否存在
    const model = getModel(body.model);
    if (!model) {
      return res.status(400).json({
        error: {
          message: `Model '${body.model}' not found. Available models: ${getAllModels().map(m => m.id).join(', ')}`,
          type: 'invalid_request_error',
          code: 'model_not_found',
        }
      });
    }

    // 验证模型类型
    const supportedTypes = ['text', 'embedding', 'rerank', 'responses', 'image'];
    if (!supportedTypes.includes(model.type)) {
      return res.status(400).json({
        error: {
          message: `Model '${body.model}' (type: ${model.type}) does not support chat completions`,
          type: 'invalid_request_error',
          code: 'model_type_not_supported',
        }
      });
    }

    // 获取用户的 API Key（如果有）
    const userData = getUserById(userId);
    let apiKeyId = '';

    // 如果用户有 API Key，使用第一个可用的
    // 这里简化处理，实际应用中可能需要让用户选择
    if (userData && userData.apiKeys && userData.apiKeys.length > 0) {
      apiKeyId = userData.apiKeys[0].id;
    }

    const requestId = generateRequestId();
    const isStream = body.stream === true;

    console.log('[User Chat] Chat request from user:', userId, 'model:', body.model, 'stream:', isStream);

    // 添加内部 headers，让 completions 路由知道这是内部调用
    req.headers['x-internal-user-id'] = userId;
    req.headers['x-internal-api-key-id'] = apiKeyId;

    // 为 ChatUI 注入内置工具（仅当未显式关闭时）
    if (body.enableBuiltinTools !== false) {
      if (!body.tools) body.tools = [];
      const existingNames = new Set(body.tools.map((t: any) => t.function?.name));
      for (const tool of BUILTIN_TOOLS) {
        if (!existingNames.has(tool.function.name)) {
          body.tools.push(tool);
        }
      }
    }

    // 处理聊天请求
    await handleUserChatRequest(body, requestId, isStream, res, userId, apiKeyId, model);

  } catch (error: any) {
    console.error('[User Chat] Error:', error);
    res.status(500).json({
      error: {
        message: error.message || 'Internal server error',
        type: 'server_error',
      }
    });
  }
});

function buildToolProgressChunk(
  requestId: string,
  model: string,
  toolCallId: string,
  name: string,
  status: 'executing' | 'completed',
  result?: string,
): string {
  const delta: any = {
    tool_progress: {
      tool_call_id: toolCallId,
      name,
      status,
    },
  };
  if (result !== undefined) {
    delta.tool_progress.result = result;
  }
  const choices = [{
    index: 0,
    delta,
    finish_reason: null,
  }];
  return `data: ${JSON.stringify({
    id: requestId,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices,
  })}\n\n`;
}

/**
 * 流式转发 + 内置工具拦截
 * 1. 透传 text delta 给客户端
 * 2. 检测到 tool_calls 时 buffering，不转发 finish_reason
 * 3. stream 结束后执行工具，自动发起 follow-up 请求
 * 4. follow-up 的结果继续流式输出给客户端
 */
function resolveEntryVariantFromApiType(
  apiType?: string,
  isStream = true
): 'chat-completions' | 'responses' | 'messages' | 'generate-content' | 'stream-generate-content' {
  switch (apiType) {
    case 'openai-responses':
      return 'responses';
    case 'anthropic-messages':
      return 'messages';
    case 'gemini':
      return isStream ? 'stream-generate-content' : 'generate-content';
    case 'openai-chat':
    default:
      return 'chat-completions';
  }
}

async function streamWithBuiltinTools(
  runtimeModel: any,
  body: any,
  res: any,
  requestId: string,
  sessionId?: string,
  abortSignal?: AbortSignal,
): Promise<string> {
  const { default: axios } = await import('axios');
  const agentTimeoutMs = Math.max(getUpstreamTimeoutMs(), 120000);

  let allContent = '';
  let currentBody: any = { ...body, stream: true };

  const maxRounds = Math.min(Math.max(Number(body.maxRounds) || 25, 1), 30);
  let lastTextRound = 0;
  let lastToolSignature = '';
  let repeatedToolCount = 0;
  let consecutiveErrors = 0;

  const emitChunk = (delta: Record<string, any>, finish_reason: string | null = null) => {
    res.write(`data: ${JSON.stringify({
      id: requestId,
      object: 'chat.completion.chunk',
      created: Math.floor(Date.now() / 1000),
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
  };

  for (let round = 0; round < maxRounds; round++) {
    if (abortSignal?.aborted) {
      return allContent;
    }
    const isStream = currentBody.stream !== false;
    const entryVariant = resolveEntryVariantFromApiType(body.apiType, isStream);
    const initialProvider = runtimeModel.providerId ? getProviderById(runtimeModel.providerId) : undefined;
    const selectedTarget = selectModelTarget(runtimeModel, entryVariant, isStream ? 'stream' : 'request', initialProvider?.api_type);
    const targetModel = applyModelTarget(runtimeModel, selectedTarget.variant as any, isStream ? 'stream' : 'request', initialProvider?.api_type);
    const effectiveProvider = targetModel.providerId ? getProviderById(targetModel.providerId) : initialProvider;

    const protocol = (selectedTarget.protocol as TransmuxProtocol) || (effectiveProvider?.api_type as TransmuxProtocol) || 'openai';
    const variant = selectedTarget.variant;
    const forwardModel = getForwardModelName(targetModel, body.model);
    const endpoint = endpointForTarget(protocol, variant);
    const apiKey = getEffectiveApiKey(targetModel);

    const baseUrl = effectiveProvider?.api_base_url || targetModel.api_base_url || '';
    const customPath = (endpoint === 'imageEdits' || endpoint === 'geminiStreamGenerateContent')
      ? (targetModel.api_url_path_2 || targetModel.api_url_path)
      : targetModel.api_url_path;

    const url = resolveEndpointUrl({
      baseUrl,
      endpoint,
      forwardModel,
      requestedModel: body.model,
      apiKey,
      customPath,
      authMode: selectedTarget.authMode || targetModel.authMode,
    });

    const headers = buildForwardHeaders({
      protocol,
      apiKey,
      authMode: selectedTarget.authMode || targetModel.authMode,
      providerHeaders: effectiveProvider?.defaultHeaders,
      modelHeaders: runtimeModel.defaultHeaders,
      targetHeaders: selectedTarget.headers,
    });

    const upstreamAdapter = getAdapter(protocol);
    const irReq = openaiAdapter.parseRequest(
      { ...currentBody, model: forwardModel },
      { requestedModel: body.model, forwardModel, stream: isStream, variant: 'chat-completions' },
    );
    const upstreamBody = upstreamAdapter.toRequest(irReq, { variant });
    const ctx: AdapterContext = { protocol, variant, model: forwardModel, stream: isStream };

    const toolCallBuffers = new Map<number, { id: string; name: string; args: string; extra?: any; thought_signature?: string }>();
    let roundContent = '';
    let currentReasoning = '';

    try {
      if (isStream) {
        const axiosResp = await axios.post(url, upstreamBody, {
          headers,
          timeout: agentTimeoutMs,
          responseType: 'stream',
          signal: abortSignal,
          validateStatus: () => true,
        });

        if (axiosResp.status !== 200) {
          const safeUrl = url.replace(/([?&]key=)[^&]+/gi, '$1***');
          const errDetail = await new Promise<string>((resolve) => {
            if (!axiosResp.data || typeof axiosResp.data.on !== 'function') {
              resolve(typeof axiosResp.data === 'string' ? axiosResp.data : JSON.stringify(axiosResp.data || ''));
              return;
            }
            const chunks: Buffer[] = [];
            axiosResp.data.on('data', (c: Buffer) => chunks.push(c));
            axiosResp.data.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
            axiosResp.data.on('error', () => resolve(''));
          });
          console.error(`[streamWithBuiltinTools] Upstream returned ${axiosResp.status} for ${protocol} ${safeUrl}:`, errDetail.slice(0, 1000));
          currentBody = { ...currentBody, stream: false };
          round--;
          consecutiveErrors++;
          if (consecutiveErrors >= 3) {
            emitChunk({ content: `\n\n[工具调用失败: HTTP ${axiosResp.status}] ${errDetail.slice(0, 300)}` });
            return allContent;
          }
          continue;
        }

        const streamState = upstreamAdapter.createStreamState();
        await new Promise<void>((resolveStream, rejectStream) => {
          let buffer = '';
          axiosResp.data.on('data', (chunk: Buffer) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || trimmed === 'data: [DONE]') continue;
              const payloadStr = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
              if (!payloadStr.startsWith('{') && !payloadStr.startsWith('[')) continue;

              try {
                const payload = JSON.parse(payloadStr);
                const events = upstreamAdapter.fromStreamEvent(payload, streamState, ctx);
                for (const evt of events) {
                  if (evt.type === 'reasoning' && evt.text) {
                    currentReasoning += evt.text;
                    emitChunk({ reasoning_content: evt.text });
                  } else if (evt.type === 'text' && evt.text) {
                    roundContent += evt.text;
                    allContent += evt.text;
                    emitChunk({ content: evt.text });
                  } else if (evt.type === 'tool-call') {
                    const idx = evt.index ?? 0;
                    if (!toolCallBuffers.has(idx)) {
                      toolCallBuffers.set(idx, {
                        id: evt.id || `call_${Date.now()}_${idx}`,
                        name: evt.name || '',
                        args: '',
                      });
                    }
                    const buf = toolCallBuffers.get(idx)!;
                    if (evt.id) buf.id = evt.id;
                    if (evt.name) buf.name = evt.name;
                    if (evt.arguments) buf.args += evt.arguments;
                    if ((evt as any).thought_signature) buf.thought_signature = (evt as any).thought_signature;

                    emitChunk({
                      tool_calls: [{
                        index: idx,
                        ...(evt.id ? { id: evt.id, type: 'function' } : {}),
                        function: {
                          ...(evt.name ? { name: evt.name } : {}),
                          ...(evt.arguments ? { arguments: evt.arguments } : {}),
                        },
                      }],
                    });
                  }
                }
              } catch { /* incomplete json chunk */ }
            }
          });
          axiosResp.data.on('end', () => resolveStream());
          axiosResp.data.on('error', (err: Error) => rejectStream(err));
        });
      } else {
        const axiosResp = await axios.post(url, upstreamBody, {
          headers,
          timeout: agentTimeoutMs,
          signal: abortSignal,
          validateStatus: () => true,
        });

        if (axiosResp.status !== 200) {
          emitChunk({ content: `\n\n[工具调用失败: HTTP ${axiosResp.status}]` });
          return allContent;
        }

        const irResp = upstreamAdapter.fromResponse(axiosResp.data, ctx);
        if (irResp.content) {
          roundContent += irResp.content;
          allContent += irResp.content;
          emitChunk({ role: 'assistant', content: irResp.content });
        }
        if (irResp.tool_calls && irResp.tool_calls.length > 0) {
          irResp.tool_calls.forEach((tc, idx) => {
            toolCallBuffers.set(idx, {
              id: tc.id || `call_${Date.now()}_${idx}`,
              name: tc.name,
              args: tc.arguments || '{}',
              extra: tc.extra_content,
            });
          });
          emitChunk({
            tool_calls: irResp.tool_calls.map((tc, idx) => ({
              index: idx,
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: tc.arguments },
            })),
          });
        }
      }
      consecutiveErrors = 0;
    } catch (e: any) {
      console.error('[streamWithBuiltinTools] error:', e.message);
      consecutiveErrors++;
      if (isStream && consecutiveErrors < 2) {
        currentBody = { ...currentBody, stream: false };
        round--;
        continue;
      }
      emitChunk({ content: `\n\n[请求中断: ${e.message}]` });
      return allContent;
    }

    if (toolCallBuffers.size === 0) {
      return allContent;
    }

    const toolCalls = Array.from(toolCallBuffers.values()).filter(tc => BUILTIN_TOOL_NAMES.has(tc.name));
    if (toolCalls.length === 0) {
      return allContent;
    }

    // Loop protection: detect repeated identical tool calls across consecutive rounds
    const sig = toolCalls.map(t => `${t.name}:${t.args}`).join('|');
    if (sig === lastToolSignature) {
      repeatedToolCount++;
    } else {
      lastToolSignature = sig;
      repeatedToolCount = 1;
    }
    if (repeatedToolCount >= 3) {
      const guardMsg = '\n\n[已自动中止：检测到模型连续重复相同的工具调用，请补充更明确的指令或更换模型]';
      allContent += guardMsg;
      emitChunk({ content: guardMsg });
      return allContent;
    }

    // Execute all builtin tool calls in this round
    const toolResults: Array<{ role: string; tool_call_id: string; name: string; content: string }> = [];
    for (const tc of toolCalls) {
      res.write(buildToolProgressChunk(requestId, body.model, tc.id, tc.name, 'executing'));
      let result: { role: string; tool_call_id: string; content: string };
      try {
        result = await executeBuiltinTool({ name: tc.name, arguments: tc.args, tool_call_id: tc.id }, sessionId);
      } catch (e: any) {
        result = { role: 'tool', tool_call_id: tc.id, content: `Error: ${e.message}` };
      }
      res.write(buildToolProgressChunk(requestId, body.model, tc.id, tc.name, 'completed', result.content));
      toolResults.push({ ...result, name: tc.name });
    }

    // Per-round text check (fixed: previously checked accumulated allContent.length)
    if (roundContent.trim().length > 0) {
      lastTextRound = round;
    }

    const newMessages = [...(currentBody.messages || [])];
    if (round - lastTextRound >= 8 && round < maxRounds - 1) {
      newMessages.push({
        role: 'system',
        content: 'You have executed multiple tool rounds without replying to the user. Please summarize your progress and answer the user now.',
      });
    }

    newMessages.push({
      role: 'assistant',
      content: roundContent || null,
      ...(currentReasoning ? { reasoning_content: currentReasoning } : {}),
      tool_calls: toolCalls.map(tc => ({
        id: tc.id,
        type: 'function',
        function: {
          name: tc.name,
          arguments: tc.args,
          ...(tc.thought_signature ? { thought_signature: tc.thought_signature } : {}),
        },
        ...(tc.extra ? { extra_content: tc.extra } : {}),
      })),
    });
    for (const tr of toolResults) {
      newMessages.push(tr);
    }

    currentBody = { ...currentBody, messages: newMessages, stream: true };
  }

  const limitMsg = '\n\n[已达到单次对话最大工具调用轮数限制，已停止继续执行]';
  allContent += limitMsg;
  emitChunk({ content: limitMsg });
  return allContent;
}

async function handleUserChatRequest(
  body: any,
  requestId: string,
  isStream: boolean,
  res: Response,
  userId: string,
  apiKeyId: string,
  model: any
) {
  const sessionId = body.sessionId; // 获取sessionId用于会话更新
  const requestParams = {
    temperature: body.temperature,
    top_p: body.top_p,
    max_tokens: body.max_tokens,
    presence_penalty: body.presence_penalty,
    frequency_penalty: body.frequency_penalty,
    stop: body.stop,
    n: body.n,
    user: body.user,
  };

  // 图片生成模型处理
  if (model.type === 'image') {
    const lastMsg = body.messages?.[body.messages.length - 1];
    const prompt = getContentString(lastMsg?.content || '').trim();
    if (!prompt) {
      return res.status(400).json({
        error: { message: 'Prompt is required for image generation', type: 'invalid_request_error' }
      });
    }

    // 尝试通过上游转发
    const runtimeModel = model as any;
    if (isModelForwardingConfigured(runtimeModel)) {
      try {
        const result = await transmuxImageForward({ model: runtimeModel, entryVariant: 'image-generations', body: { model: body.model, prompt, n: 1 }, requestedModel: body.model });
        if (result.success) {
          const images = result.response?.data || [];
          const imageUrl = images[0]?.url || images[0]?.b64_json || '';
          const content = imageUrl ? `![generated image](${imageUrl})` : 'No image generated';
          if (isStream) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.write(buildStreamChunk(requestId, body.model, content, true));
            res.write(buildStreamChunk(requestId, body.model, '', false, true));
            res.write(buildStreamDone());
            res.end();
          } else {
            return res.json(buildResponse(content, body.model, requestId, prompt));
          }
        }
        console.error('[User Chat] Image forward failed:', (result as any).error);
      } catch (e) {
        console.error('[User Chat] Image forward error:', e);
      }
    }

    // 转发失败或未配置转发，走管理员手动处理
    const imageRequest = {
      model: body.model,
      prompt,
      n: 1,
      size: body.size || '1024x1024',
      quality: body.quality || 'standard',
      style: body.style || 'vivid',
      response_format: body.response_format || 'url',
      user: body.user,
    };

    if (isStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
    }

    const pending: PendingRequest = {
      requestId,
      request: { model: body.model, messages: [] },
      isStream: false,
      createdAt: Date.now(),
      resolve: (data: string) => {
        try {
          const images = JSON.parse(data);
          const imageUrl = Array.isArray(images) ? (images[0]?.url || images[0]?.b64_json || '') : '';
          const content = imageUrl ? `![generated image](${imageUrl})` : 'No image generated';
          if (isStream) {
            res.write(buildStreamChunk(requestId, body.model, content, true));
            res.write(buildStreamChunk(requestId, body.model, '', false, true));
            res.write(buildStreamDone());
            res.end();
          } else {
            res.json(buildResponse(content, body.model, requestId, prompt));
          }
        } catch {
          res.status(500).json({ error: { message: 'Failed to parse image response', type: 'server_error' } });
        }
      },
      requestType: 'image',
      imageRequest,
    };

    addPendingRequest(pending);
    broadcastRequest(pending);

    const timeout = setTimeout(() => {
      removePendingRequest(requestId);
      if (isStream) {
        res.write(buildStreamChunk(requestId, body.model, '', false, true));
        res.write(buildStreamDone());
        res.end();
      } else {
        res.json(buildResponse('Image generation timeout', body.model, requestId, prompt));
      }
    }, 10 * 60 * 1000);

    res.on('close', () => {
      clearTimeout(timeout);
      removePendingRequest(requestId);
    });
    return;
  }

  // 检查是否应该通过节点转发
  if (shouldUseNodeForwarding(model)) {
    const node = getNodeById(model.nodeId!);
    console.log('[User Chat] Using node forwarding, node:', model.nodeId);
    if (node) {
      console.log('[User Chat] Node key:', hideKey(node.key));
    }

    if (!isNodeConnected(model.nodeId!)) {
      return res.status(503).json({
        error: {
          message: `Node ${model.nodeId} is not connected`,
          type: 'node_error',
          code: 'node_offline',
        }
      });
    }

    // 计算预估 token 数（用于计费）
    const promptContent = body.messages.map((m: Message) => getContentString(m.content)).join('\n');
    const estimatedPromptTokens = calculateTokens(promptContent);

    if (isStream) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      // ===== 服务器托管流：立即创建AI消息到DB =====
      let streamEnded = false;
      let totalContent = '';
      let completionTokens = 0;
      let lastDbFlush = 0;
      let nodeAiMsgCreated = false;

      if (sessionId) {
        try {
          const session = await getChatSessionById(sessionId);
          if (session && session.ownerId === userId) {
            const newMessages = [...session.messages, {
              role: 'assistant',
              content: '',
              timestamp: Date.now(),
              model: body.model,
              _isStreaming: true,
            }];
            await updateChatSession(sessionId, { messages: newMessages, updatedAt: Date.now() });
            nodeAiMsgCreated = true;
          }
        } catch (e) {
          console.error('[User Chat] Failed to create AI message for node stream:', e);
        }
      }

      const flushNodeToDb = async (content: string) => {
        if (!sessionId || !nodeAiMsgCreated || streamEnded) return;
        try {
          const s = await getChatSessionById(sessionId);
          if (!s || s.ownerId !== userId) return;
          const msgs = [...s.messages];
          const idx = msgs.findIndex((m: any) => m.role === 'assistant' && m._isStreaming);
          if (idx === -1) return;
          msgs[idx] = { ...msgs[idx], content };
          await updateChatSession(sessionId, { messages: msgs, updatedAt: Date.now() });
        } catch {}
      };

      const finalizeNodeStream = async () => {
        if (!sessionId || !nodeAiMsgCreated) return;
        try {
          const s = await getChatSessionById(sessionId);
          if (!s || s.ownerId !== userId) return;
          const msgs = [...s.messages];
          const idx = msgs.findIndex((m: any) => m.role === 'assistant' && m._isStreaming);
          if (idx === -1) return;
          msgs[idx] = {
            ...msgs[idx],
            content: totalContent,
            _isStreaming: false,
          };
          await updateChatSession(sessionId, { messages: msgs, updatedAt: Date.now() });
          console.log(`[User Chat] Node stream finalized, session=${sessionId}`);
        } catch {}
      };

      const pending: PendingRequest = {
        requestId,
        request: body,
        isStream: true,
        createdAt: Date.now(),
        resolve: () => {},
        streamController: {
          enqueue: (content: string) => {
            if (!streamEnded) {
              totalContent += content;
              completionTokens = calculateTokens(totalContent);
              res.write(buildStreamChunk(requestId, body.model, content, false));
              
              const now = Date.now();
              if (sessionId && nodeAiMsgCreated && now - lastDbFlush > 300) {
                lastDbFlush = now;
                flushNodeToDb(totalContent).catch(() => {});
              }
            }
          },
          writeRaw: (sseChunk: string) => {
            if (!streamEnded) {
              res.write(sseChunk);
            }
          },
          close: () => {
            if (!streamEnded) {
              streamEnded = true;
              
              // 记录使用情况
              const totalTokens = estimatedPromptTokens + completionTokens;
              const cost = calculateCost(estimatedPromptTokens, completionTokens, model);
              
              createUsageRecord({
                userId,
                apiKeyId: 'chat-ui',
                model: body.model,
                modelId: model.id,
                endpoint: 'chat',
                promptTokens: estimatedPromptTokens,
                completionTokens,
                totalTokens,
                cost,
                timestamp: Date.now(),
                requestId,
              }).catch(err => console.error('[User Chat] Failed to create usage record:', err));
              
              const user = getUserById(userId);
              if (user) {
                updateUser(userId, {
                  balance: user.balance - cost,
                  totalUsage: user.totalUsage + totalTokens,
                }).catch(err => console.error('[User Chat] Failed to update user balance:', err));
              }
              
              finalizeNodeStream().catch(() => {});
              
              res.write(buildStreamChunk(requestId, body.model, '', false, true));
              res.write(buildStreamDone());
              res.end();
            }
          }
        },
        requestParams,
        requestType: 'chat',
      };

      addPendingRequest(pending);
      sendRequestToNode(model.nodeId!, pending);

      const timeout = setTimeout(() => {
        if (!streamEnded) {
          streamEnded = true;
          removePendingRequest(requestId);
          finalizeNodeStream().catch(() => {});
          console.log('[User Chat] 节点请求超时:', requestId);
          res.write(buildStreamChunk(requestId, body.model, '请求超时，请重试', false, true));
          res.write(buildStreamDone());
          res.end();
        }
      }, NODE_REQUEST_TIMEOUT);

      res.on('close', () => {
        clearTimeout(timeout);
        removePendingRequest(requestId);
      });
      return;
    } else {
      const pending: PendingRequest = {
        requestId,
        request: body,
        isStream: false,
        createdAt: Date.now(),
        resolve: () => {},
        requestParams,
        requestType: 'chat',
      };

      const responsePromise = new Promise<string>((resolve) => {
        pending.resolve = resolve;
      });

      addPendingRequest(pending);
      sendRequestToNode(model.nodeId!, pending);

      try {
        const content = await responsePromise;
        const promptContent = body.messages.map((m: Message) => getContentString(m.content)).join('\n');
        const response = buildResponse(content, body.model, requestId, promptContent);
        
        // 记录使用情况（非流式）
        const completionTokens = calculateTokens(content);
        const totalTokens = estimatedPromptTokens + completionTokens;
        const cost = calculateCost(estimatedPromptTokens, completionTokens, model);
        
        await createUsageRecord({
          userId,
          apiKeyId: 'chat-ui',
          model: body.model,
          modelId: model.id,
          endpoint: 'chat',
          promptTokens: estimatedPromptTokens,
          completionTokens,
          totalTokens,
          cost,
          timestamp: Date.now(),
          requestId,
        });
        
        // 更新用户余额
        const user = getUserById(userId);
        if (user) {
          await updateUser(userId, {
            balance: user.balance - cost,
            totalUsage: user.totalUsage + totalTokens,
          });
        }
        
        // 自动更新会话：添加AI消息
        if (sessionId) {
          try {
            const { getChatSessionById, updateChatSession } = await import('../db/chatSessions.js');
            const session = await getChatSessionById(sessionId);
            
            if (session && session.ownerId === userId) {
              const newMessages = [...session.messages, {
                role: 'assistant' as const,
                content: content,
                timestamp: Date.now(),
                model: body.model,
              }];
              
              await updateChatSession(sessionId, { 
                messages: newMessages,
                updatedAt: Date.now(),
              });
              
              console.log(`[User Chat] Updated session ${sessionId} with AI message`);
            }
          } catch (error) {
            console.error('[User Chat] Failed to update session with AI message:', error);
          }
        }
        
        res.json(response);
      } catch (error) {
        res.status(500).json({
          error: { message: 'Node request failed', type: 'server_error' }
        });
      }
      return;
    }
  }

  // 处理 provider 模式：选择 key 并构建 runtimeModel
  let runtimeModel = model;

  if (model.forwardingMode === 'provider' && model.providerId) {
    const selected = await selectProviderKeyRoundRobin(model.providerId);
    if (!selected) {
      return res.status(502).json({
        error: {
          message: `No enabled API key available for provider '${model.providerId}'`,
          type: 'forwarding_error',
          code: 'provider_key_unavailable',
        }
      });
    }

    runtimeModel = {
      ...model,
      api_key: selected.key.key,
      api_base_url: selected.provider.api_base_url,
      api_type: selected.provider.api_type,
    };
  }

  // 思考模式：通过 body.thinking 控制是否启用思考（仅对非节点转发生效）
  // 根据模型配置的 thinkingModelType（或模型 ID 自动推断）决定注入的参数
  if (body.thinking === false && runtimeModel.forwardingMode !== 'node') {
    (body as any).thinking = { type: 'disabled' };
  } else if (body.thinking && runtimeModel.forwardingMode !== 'node') {
    const modelIdLower = (runtimeModel.id || body.model || '').toLowerCase();
    const thinkingType =
      (runtimeModel as any).thinkingModelType ||
      (modelIdLower.includes('gemini')
        ? 'gemini'
        : modelIdLower.includes('claude')
        ? 'claude'
        : modelIdLower.includes('grok')
        ? 'grok'
        : modelIdLower.includes('deepseek')
        ? 'deepseek'
        : /^(o1|o3|o4|gpt-5|gpt-4)/.test(modelIdLower)
        ? 'openai'
        : '');
    const effort = String((body as any).reasoningEffort || 'medium').toLowerCase();
    if (effort === 'none') {
      (body as any).thinking = { type: 'disabled' };
      if (thinkingType === 'openai' || thinkingType === 'grok') {
        (body as any).reasoning_effort = 'none';
      }
    } else {
      switch (thinkingType) {
        case 'openai': {
          const valid = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
          (body as any).reasoning_effort = valid.includes(effort) ? effort : 'medium';
          if ((body as any).max_tokens !== undefined) {
            (body as any).max_completion_tokens = (body as any).max_tokens;
            delete (body as any).max_tokens;
          }
          break;
        }
        case 'grok': {
          const valid = ['low', 'medium', 'high', 'xhigh'];
          (body as any).reasoning_effort = valid.includes(effort) ? effort : 'medium';
          break;
        }
        case 'deepseek': {
          (body as any).reasoning_effort = effort === 'max' || effort === 'high' ? effort : 'high';
          break;
        }
        case 'claude': {
          const claudeBudgets: Record<string, number> = {
            low: 4096,
            medium: 10240,
            high: 20480,
            xhigh: 28672,
            max: 32768,
          };
          const budgetTokens = Number((body as any).thinkingBudgetTokens) || claudeBudgets[effort] || 10240;
          (body as any).thinking = { type: 'enabled', effort, budget_tokens: budgetTokens };
          if ((body as any).max_tokens !== undefined && (body as any).max_tokens <= budgetTokens) {
            (body as any).max_tokens = budgetTokens + 2048;
          }
          break;
        }
        case 'gemini': {
          const isGeminiLevelModel = /gemini-(3|4)/i.test(modelIdLower);
          if (isGeminiLevelModel) {
            // Gemini 3 / 4 使用 thinkingLevel（禁止传 thinkingBudget）
            const level = ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort) ? effort : 'medium';
            (body as any).thinking = { type: 'enabled', effort: level };
          } else {
            // Gemini 2.5 使用 thinkingBudget
            const geminiBudgets: Record<string, number> = {
              minimal: 512,
              low: 2048,
              medium: 8192,
              high: 24576,
              xhigh: 24576,
            };
            const budgetTokens = Number((body as any).thinkingBudgetTokens) || geminiBudgets[effort] || 8192;
            (body as any).thinking = { type: 'enabled', effort, budget_tokens: budgetTokens };
          }
          break;
        }
        default:
          (body as any).reasoning_effort = effort;
          runtimeModel = {
            ...runtimeModel,
            defaultHeaders: {
              ...(runtimeModel.defaultHeaders || {}),
              'thinking_mode': 'true',
            },
          };
          break;
      }
    }
  }
  // 清理前端透传的临时字段（仅删除布尔值 thinking，保留结构化的 { type, budget_tokens }）
  if (typeof (body as any).thinking === 'boolean') {
    delete (body as any).thinking;
  }
  delete (body as any).reasoningEffort;
  delete (body as any).thinkingBudgetTokens;

  const hasForwarding = isModelForwardingConfigured(runtimeModel);

      if (hasForwarding) {
    if (isStream) {
      // ===== 后台持久化流：断网/刷新页面不中断，重连可恢复 =====
      if (sessionId) {
        const existingRun = activeRuns.get(sessionId);
        if (existingRun && existingRun.status === 'running') {
          existingRun.stopByUser();
        }

        const promptTokensEstimate = (body.messages || [])
          .map((m: Message) => estimateServerTokens(getContentString(m.content)) + 4)
          .reduce((a: number, b: number) => a + b, 0);
        const requestedApiType = (body as any).apiType || 'openai-chat';

        const run = new ActiveChatRun({
          sessionId,
          userId,
          requestId,
          model: body.model,
          apiType: requestedApiType,
          promptTokensEstimate,
        });
        activeRuns.set(sessionId, run);

        try {
          const session = await getChatSessionById(sessionId);
          if (session && session.ownerId === userId) {
            const cleanedMessages = session.messages.map((m: any) =>
              m._isStreaming ? { ...m, _isStreaming: undefined } : m
            );
            const newMessages = [
              ...cleanedMessages,
              {
                role: 'assistant',
                content: '',
                timestamp: run.startedAt,
                model: body.model,
                apiType: requestedApiType,
                _isStreaming: true,
              },
            ];
            await updateChatSession(sessionId, { messages: newMessages, updatedAt: Date.now() });
          }
        } catch (e) {
          console.error('[User Chat] Failed to create AI message in DB:', e);
        }

        // 挂载当前 HTTP SSE 响应，但浏览器断开时不中止 run
        run.addSubscriber(res, false);

        const vRes = run.createVirtualResponse();
        const useToolLoop = hasBuiltinTools(body.tools);

        // 异步执行，不随单个 HTTP 连接生命周期中断
        (async () => {
          try {
            if (useToolLoop) {
              await streamWithBuiltinTools(
                runtimeModel,
                body,
                vRes,
                requestId,
                sessionId,
                run.abortController.signal
              );
              await run.finish('completed');
            } else {
              await transmuxForwardStream(
                {
                  model: runtimeModel,
                  entryVariant: 'chat-completions',
                  body,
                  requestedModel: body.model,
                  stream: true,
                },
                vRes,
                (info) => {
                  if (info.usage) {
                    run.setUsage(info.usage);
                  }
                }
              );
              await run.finish('completed');
            }
          } catch (err: any) {
            if (run.abortController.signal.aborted) {
              await run.finish('aborted');
            } else {
              console.error('[User Chat] Background stream failed:', err?.message);
              await run.finish('error', `请求失败: ${err?.message || 'Unknown error'}`);
            }
          }
        })();

        return;
      }

      // 无 sessionId 时的兜底直连流
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      const useToolLoop = hasBuiltinTools(body.tools);
      if (useToolLoop) {
        try {
          await streamWithBuiltinTools(runtimeModel, body, res, requestId, sessionId);
        } catch (error: any) {
          console.error('[User Chat] Stream with tools failed:', error.message);
          res.write(buildStreamChunk(requestId, body.model, '系统错误: ' + error.message, false));
        }
        res.write(buildStreamChunk(requestId, body.model, '', false, true));
        res.write(buildStreamDone());
        res.end();
      } else {
        try {
          await transmuxForwardStream({
            model: runtimeModel,
            entryVariant: 'chat-completions',
            body,
            requestedModel: body.model,
            stream: true,
          }, res);
        } catch (error: any) {
          console.error('[User Chat] Stream forwarding failed:', error.message);
          if (!res.headersSent) {
            return res.status(502).json({
              error: {
                message: `Forwarding failed: ${error.message}`,
                type: 'forwarding_error',
                code: 'forwarding_failed',
              }
            });
          }
        }
      }
      return;
    } else {
      // 内置工具执行循环（非流式转发）
      let currentBody = body;
      let finalResponse: any = null;
      const maxToolRounds = 5;
      let toolRound = 0;

      while (toolRound < maxToolRounds) {
        const forwardResult = await transmuxForward({
          model: runtimeModel,
          entryVariant: 'chat-completions',
          body: currentBody,
          requestedModel: body.model,
          stream: false,
        });

        if (!forwardResult.success) {
          const errObj = forwardResult.error?.error ?? forwardResult.error;
          const errMsg = typeof errObj === 'string' ? errObj : errObj?.message ?? 'Forwarding failed';
          console.error('[User Chat] Forwarding failed:', errMsg);
          return res.status(502).json({
            error: {
              message: errMsg,
              type: 'forwarding_error',
              code: 'forwarding_failed',
            }
          });
        }

        const response = forwardResult.response;
        const choice = response.choices?.[0];
        const message = choice?.message;

        // 检查是否有内置工具调用
        const toolCalls = message?.tool_calls || [];
        const builtinToolCalls = toolCalls.filter((tc: any) =>
          BUILTIN_TOOLS.some(t => t.function.name === tc.function?.name)
        );

        if (builtinToolCalls.length === 0) {
          finalResponse = response;
          break;
        }

        toolRound++;
        console.log(`[User Chat] Built-in tool round ${toolRound}: ${builtinToolCalls.map((tc: any) => tc.function?.name).join(', ')}`);

        // 执行内置工具
        const toolResults = await Promise.all(
          builtinToolCalls.map((tc: any) =>
            executeBuiltinTool({ name: tc.function.name, arguments: tc.function.arguments, tool_call_id: tc.id })
          )
        );

        // 构建新的消息列表
        const newMessages = [...(currentBody.messages || [])];
        newMessages.push({
          role: 'assistant',
          content: message.content || null,
          tool_calls: toolCalls,
        });
        for (const result of toolResults) {
          newMessages.push(result);
        }

        currentBody = { ...currentBody, messages: newMessages };
      }

      if (!finalResponse) {
        finalResponse = { choices: [{ message: { role: 'assistant', content: 'Tool execution exceeded maximum rounds' } }] };
      }

      // 记录使用情况（JWT认证用户也要计费）
      if (userId) {
        const cost = calculateCost(
          finalResponse.usage?.prompt_tokens || 0,
          finalResponse.usage?.completion_tokens || 0,
          model
        );

        await createUsageRecord({
          userId,
          apiKeyId: apiKeyId || 'jwt-auth',
          model: body.model,
          endpoint: 'chat',
          promptTokens: finalResponse.usage?.prompt_tokens || 0,
          completionTokens: finalResponse.usage?.completion_tokens || 0,
          totalTokens: finalResponse.usage?.total_tokens || 0,
          cost,
          timestamp: Date.now(),
          requestId,
        });

        const user = getUserById(userId);
        if (user) {
          await updateUser(userId, {
            balance: user.balance - cost,
            totalUsage: user.totalUsage + (finalResponse.usage?.total_tokens || 0),
          });
        }
      }

      // 自动更新会话：添加AI回复与后端计算的指标
      const nonStreamEndAt = Date.now();
      if (sessionId) {
        try {
          const session = await getChatSessionById(sessionId);

          if (session && session.ownerId === userId) {
            if (finalResponse.choices && finalResponse.choices[0]?.message) {
              const aiMessage = finalResponse.choices[0].message;
              const contentStr =
                typeof aiMessage.content === 'string'
                  ? aiMessage.content
                  : JSON.stringify(aiMessage.content);
              const reasoningStr = aiMessage.reasoning_content || '';
              const estOut = estimateServerTokens(contentStr + reasoningStr);
              const promptToks = finalResponse.usage?.prompt_tokens || 0;
              const completionToks = finalResponse.usage?.completion_tokens || estOut;
              const totalToks = finalResponse.usage?.total_tokens || promptToks + completionToks;
              const lastUserTs = session.messages[session.messages.length - 1]?.timestamp || nonStreamEndAt;
              const durationMs = Math.max(nonStreamEndAt - lastUserTs, 100);
              const avgTokPerSec =
                completionToks > 0 ? Number((completionToks / Math.max(durationMs / 1000, 0.15)).toFixed(1)) : undefined;

              const newMessage: any = {
                role: aiMessage.role,
                content: contentStr,
                timestamp: nonStreamEndAt,
                model: body.model,
                apiType: (body as any).apiType || 'openai-chat',
                tokensPerSecond: avgTokPerSec,
                avgTokensPerSecond: avgTokPerSec,
                contextTokens: totalToks,
                durationMs,
                usage: {
                  prompt_tokens: promptToks,
                  completion_tokens: completionToks,
                  total_tokens: totalToks,
                },
              };
              if (reasoningStr) {
                newMessage.reasoning_content = reasoningStr;
              }
              finalResponse.server_metrics = {
                status: 'completed',
                avgTokensPerSecond: avgTokPerSec,
                contextTokens: totalToks,
                durationMs,
                usage: newMessage.usage,
              };

              const newMessages = [...session.messages, newMessage];
              await updateChatSession(sessionId, {
                messages: newMessages,
                updatedAt: nonStreamEndAt,
              });
            }
          }
        } catch (error) {
          console.error('[User Chat] Failed to update session with AI response:', error);
        }
      }

      return res.json(finalResponse);
    }
  }

  // 手动模拟模式
  console.log('[User Chat] Manual simulation mode');

  if (isStream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    // ===== 服务器托管流：立即创建AI消息到DB =====
    let streamEnded = false;
    let streamingMessageContent = '';
    let manualAiMsgCreated = false;
    let lastDbFlush = 0;

    if (sessionId) {
      try {
        const session = await getChatSessionById(sessionId);
        if (session && session.ownerId === userId) {
          const newMessages = [...session.messages, {
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            model: body.model,
            _isStreaming: true,
          }];
          await updateChatSession(sessionId, { messages: newMessages, updatedAt: Date.now() });
          manualAiMsgCreated = true;
        }
      } catch (e) {
        console.error('[User Chat] Failed to create AI message for manual stream:', e);
      }
    }

    const flushManualToDb = async (content: string) => {
      if (!sessionId || !manualAiMsgCreated || streamEnded) return;
      try {
        const s = await getChatSessionById(sessionId);
        if (!s || s.ownerId !== userId) return;
        const msgs = [...s.messages];
        const idx = msgs.findIndex((m: any) => m.role === 'assistant' && m._isStreaming);
        if (idx === -1) return;
        msgs[idx] = { ...msgs[idx], content };
        await updateChatSession(sessionId, { messages: msgs, updatedAt: Date.now() });
      } catch {}
    };

    const finalizeManualStream = async () => {
      if (!sessionId || !manualAiMsgCreated) return;
      try {
        const s = await getChatSessionById(sessionId);
        if (!s || s.ownerId !== userId) return;
        const msgs = [...s.messages];
        const idx = msgs.findIndex((m: any) => m.role === 'assistant' && m._isStreaming);
        if (idx === -1) return;
        msgs[idx] = {
          ...msgs[idx],
          content: streamingMessageContent,
          _isStreaming: false,
        };
        await updateChatSession(sessionId, { messages: msgs, updatedAt: Date.now() });
        console.log(`[User Chat] Manual stream finalized, session=${sessionId}, length=${streamingMessageContent.length}`);
      } catch (e) {
        console.error('[User Chat] Failed to finalize manual stream:', e);
      }
    };

    const pending: PendingRequest = {
      requestId,
      request: body,
      isStream: true,
      createdAt: Date.now(),
      resolve: () => {},
      streamController: {
        enqueue: async (content: string) => {
          if (!streamEnded) {
            res.write(buildStreamChunk(requestId, body.model, content, false));
            streamingMessageContent += content;

            const now = Date.now();
            if (sessionId && manualAiMsgCreated && now - lastDbFlush > 300) {
              lastDbFlush = now;
              flushManualToDb(streamingMessageContent).catch(() => {});
            }
          }
        },
        writeRaw: (sseChunk: string) => {
          if (!streamEnded) {
            res.write(sseChunk);
          }
        },
        close: async () => {
          if (!streamEnded) {
            streamEnded = true;
            await finalizeManualStream().catch(() => {});
            res.write(buildStreamChunk(requestId, body.model, '', false, true));
            res.write(buildStreamDone());
            res.end();
          }
        }
      },
      requestParams,
        requestType: 'chat',
    };

    addPendingRequest(pending);

    if (hasReverseClients()) {
      const sentCount = broadcastRequestToReverseClients(pending);
      if (sentCount > 0) {
        console.log(`[User Chat] Request ${requestId} sent to ${sentCount} reverse clients`);
      } else {
        broadcastRequest(pending);
      }
    } else {
      broadcastRequest(pending);
    }

    const timeout = setTimeout(() => {
      if (!streamEnded) {
        streamEnded = true;
        removePendingRequest(requestId);
        finalizeManualStream().catch(() => {});
        res.write(buildStreamDone());
        res.end();
      }
    }, 10 * 60 * 1000);

    res.on('close', () => {
      clearTimeout(timeout);
      removePendingRequest(requestId);
    });
  } else {
    const pending: PendingRequest = {
      requestId,
      request: body,
      isStream: false,
      createdAt: Date.now(),
      resolve: () => {},
      requestParams,
        requestType: 'chat',
    };

    const responsePromise = new Promise<string>((resolve) => {
      pending.resolve = resolve;
    });

    addPendingRequest(pending);

    // 优先使用反向 WebSocket 客户端
    if (hasReverseClients()) {
      const sentCount = broadcastRequestToReverseClients(pending);
      if (sentCount > 0) {
        console.log(`[User Chat] Request ${requestId} sent to ${sentCount} reverse clients`);
      } else {
        broadcastRequest(pending);
      }
    } else {
      broadcastRequest(pending);
    }

    const timeout = setTimeout(() => {
      removePendingRequest(requestId);
      const promptContent = body.messages.map((m: Message) => getContentString(m.content)).join('\n');
      res.json(buildResponse('请求超时，请重试', body.model, requestId, promptContent));
    }, 10 * 60 * 1000);

    try {
      const content = await responsePromise;
      clearTimeout(timeout);
      const promptContent = body.messages.map((m: Message) => getContentString(m.content)).join('\n');
      const response = buildResponse(content, body.model, requestId, promptContent);

      // 记录使用情况（JWT认证用户也要计费）
      if (userId) {
        const cost = calculateCost(
          response.usage.prompt_tokens,
          response.usage.completion_tokens,
          model
        );

        await createUsageRecord({
          userId,
          apiKeyId: apiKeyId || 'jwt-auth', // JWT认证使用虚拟ID
          model: body.model,
          endpoint: 'chat',
          promptTokens: response.usage.prompt_tokens,
          completionTokens: response.usage.completion_tokens,
          totalTokens: response.usage.total_tokens,
          cost,
          timestamp: Date.now(),
          requestId,
        });

        const user = getUserById(userId);
        if (user) {
          await updateUser(userId, {
            balance: user.balance - cost,
            totalUsage: user.totalUsage + response.usage.total_tokens,
          });
        }
      }

      res.json(response);
    } catch (error) {
      clearTimeout(timeout);
      res.status(500).json({
        error: { message: 'Internal server error', type: 'server_error' }
      });
    }
  }
}

/**
 * POST /api/chat/sessions - 创建新会话
 */
router.post('/sessions', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;
    const user = req.user;
    const body = req.body;

    if (!userId) {
      return res.status(401).json({
        error: {
          message: 'Authentication required',
          type: 'authentication_error',
        }
      });
    }

    const newSession = {
      id: Date.now().toString(),
      title: body.title || '新对话',
      model: body.model || '',
      systemPrompt: body.systemPrompt || 'You are a helpful AI assistant.',
      apiType: body.apiType || 'openai-chat',
      stream: body.stream !== false,
      timeout: body.timeout || 60,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      isPublic: false,
      ownerId: user?.id || 'anonymous',
    };

    await createChatSession(newSession);
    return res.status(201).json(newSession);
  } catch (error) {
    console.error('Error creating chat session:', error);
    res.status(500).json({
      error: {
        message: 'Internal server error',
        type: 'server_error'
      }
    });
  }
});

/**
 * GET /api/chat/sessions/:id/stream - 断网/刷新重连正在进行中的后台会话流
 */
router.get('/sessions/:id/stream', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;
    const sessionId = req.params.id as string;
    if (!userId) {
      return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    }
    const session = await getChatSessionById(sessionId);
    if (!session || session.ownerId !== userId) {
      return res.status(404).json({ error: { message: 'Chat session not found', type: 'not_found_error' } });
    }
    const run = activeRuns.get(sessionId);
    if (!run) {
      return res.status(204).end();
    }
    run.addSubscriber(res, true);
  } catch (error) {
    console.error('Error reconnecting chat stream:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: { message: 'Internal server error', type: 'server_error' } });
    }
  }
});

/**
 * POST /api/chat/sessions/:id/stop - 主动中止会话中的生成任务
 */
router.post('/sessions/:id/stop', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;
    const sessionId = req.params.id as string;
    if (!userId) {
      return res.status(401).json({ error: { message: 'Authentication required', type: 'authentication_error' } });
    }
    const session = await getChatSessionById(sessionId);
    if (!session || session.ownerId !== userId) {
      return res.status(404).json({ error: { message: 'Chat session not found', type: 'not_found_error' } });
    }
    const run = activeRuns.get(sessionId);
    if (run && run.status === 'running') {
      run.stopByUser();
    }
    return res.json({ stopped: true });
  } catch (error) {
    console.error('Error stopping chat run:', error);
    res.status(500).json({ error: { message: 'Internal server error', type: 'server_error' } });
  }
});

/**
 * GET /api/chat/sessions - 获取用户的所有会话
 */
router.get('/sessions', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;

    if (!userId) {
      return res.status(401).json({
        error: {
          message: ' authentication required',
          type: 'authentication_error',
        }
      });
    }

    const sessions = await getUserChatSessions(userId);
    return res.json(sessions);
  } catch (error) {
    console.error('Error fetching chat sessions:', error);
    res.status(500).json({
      error: {
        message: 'Internal server error',
        type: 'server_error'
      }
    });
  }
});

/**
 * PUT /api/chat/sessions/:id - 更新会话
 */
router.put('/sessions/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;
    const { id } = req.params;
    const sessionId = id as string;
    const updates = req.body;

    if (!userId) {
      return res.status(401).json({
        error: {
          message: 'Authentication required',
          type: 'authentication_error',
        }
      });
    }

    const session = await getChatSessionById(sessionId);
    
    if (!session) {
      return res.status(404).json({
        error: {
          message: 'Chat session not found',
          type: 'not_found_error'
        }
      });
    }

    // 检查权限
    if (session.ownerId !== userId) {
      return res.status(403).json({
        error: {
          message: 'You do not have permission to modify this session',
          type: 'permission_error'
        }
      });
    }

    const success = await updateChatSession(sessionId, updates);
    
    if (success) {
      const updatedSession = await getChatSessionById(sessionId);
      return res.json(updatedSession);
    } else {
      return res.status(500).json({
        error: {
          message: 'Failed to update session',
          type: 'internal_error'
        }
      });
    }
  } catch (error) {
    console.error('Error updating chat session:', error);
    res.status(500).json({
      error: {
        message: 'Internal server error',
        type: 'server_error'
      }
    });
  }
});

/**
 * DELETE /api/chat/sessions/:id - 删除会话
 */
router.delete('/sessions/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.userId;
    const { id } = req.params;
    const sessionId = id as string;

    if (!userId) {
      return res.status(401).json({
        error: {
          message: 'Authentication required',
          type: 'authentication_error',
        }
      });
    }

    const session = await getChatSessionById(sessionId);
    
    if (!session) {
      return res.status(404).json({
        error: {
          message: 'Chat session not found',
          type: 'not_found_error'
        }
      });
    }

    // 检查权限
    if (session.ownerId !== userId) {
      return res.status(403).json({
        error: {
          message: 'You do not have permission to delete this session',
          type: 'permission_error'
        }
      });
    }

    const success = await deleteChatSession(sessionId);
    
    if (success) {
      return res.json({ success: true });
    } else {
      return res.status(500).json({
        error: {
          message: 'Failed to delete session',
          type: 'internal_error'
        }
      });
    }
  } catch (error) {
    console.error('Error deleting chat session:', error);
    res.status(500).json({
      error: {
        message: 'Internal server error',
        type: 'server_error'
      }
    });
  }
});

export default router;