export type ToolCall = {
  id: string;
  name: string;
  arguments: string;
  result?: string;
  status?: 'executing' | 'completed';
  _idx?: number;
};

export type UploadedFile = {
  id: string;
  name: string;
  type: string;
  size: number;
  dataUrl?: string;
  textContent?: string;
  attachmentId?: string;
  loading?: boolean;
  progress?: number;
};

export type ChatMessage = {
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: number;
  files?: Array<{
    id: string;
    name: string;
    type: string;
    size: number;
    dataUrl?: string;
    attachmentId?: string;
  }>;
  thinking?: string;
  reasoning_content?: string;
  toolCalls?: ToolCall[];
  model?: string;
  apiType?: ApiType;
  tokensPerSecond?: number;
  realtimeTokensPerSecond?: number;
  avgTokensPerSecond?: number;
  thinkingDurationMs?: number;
  isThinking?: boolean;
  durationMs?: number;
  ttftMs?: number;
  contextTokens?: number;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  _isStreaming?: boolean;
  replyTo?: {
    messageId: string;
    content: string;
    role: 'user' | 'assistant';
  };
};

export type ApiType = 'openai-chat' | 'openai-responses' | 'anthropic-messages' | 'gemini';

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ReasoningEffortOption {
  value: ReasoningEffort;
  label: string;
  shortLabel: string;
  budgetTokens?: number;
}

export interface ModelReasoningProfile {
  family: 'gemini' | 'openai' | 'grok' | 'deepseek' | 'claude' | 'generic';
  title: string;
  defaultValue: ReasoningEffort;
  options: ReasoningEffortOption[];
}

export function getReasoningProfileForModel(model?: {
  id?: string;
  thinkingModelType?: string;
}): ModelReasoningProfile {
  const explicit = model?.thinkingModelType;
  const id = (model?.id || '').toLowerCase();
  const family: ModelReasoningProfile['family'] =
    explicit === 'gemini' || (!explicit && id.includes('gemini'))
      ? 'gemini'
      : explicit === 'claude' || (!explicit && id.includes('claude'))
      ? 'claude'
      : id.includes('grok')
      ? 'grok'
      : explicit === 'deepseek' || (!explicit && id.includes('deepseek'))
      ? 'deepseek'
      : explicit === 'openai' || (!explicit && /^(o1|o3|o4|gpt-)/.test(id))
      ? 'openai'
      : 'generic';

  switch (family) {
    case 'gemini':
      return {
        family,
        title: 'Google Gemini 思考档位',
        defaultValue: 'medium',
        options: [
          { value: 'minimal', label: 'Minimal（极简）', shortLabel: 'Minimal' },
          { value: 'low', label: 'Low（轻量）', shortLabel: 'Low' },
          { value: 'medium', label: 'Medium（均衡）', shortLabel: 'Medium' },
          { value: 'high', label: 'High（深度）', shortLabel: 'High' },
          { value: 'xhigh', label: 'XHigh（最高）', shortLabel: 'XHigh' },
        ],
      };
    case 'openai':
      return {
        family,
        title: 'OpenAI GPT 思考档位',
        defaultValue: 'medium',
        options: [
          { value: 'none', label: 'None（关闭）', shortLabel: 'None' },
          { value: 'minimal', label: 'Minimal（极简）', shortLabel: 'Minimal' },
          { value: 'low', label: 'Low（轻量）', shortLabel: 'Low' },
          { value: 'medium', label: 'Medium（均衡）', shortLabel: 'Medium' },
          { value: 'high', label: 'High（深度）', shortLabel: 'High' },
          { value: 'xhigh', label: 'XHigh（超深）', shortLabel: 'XHigh' },
          { value: 'max', label: 'Max（最高）', shortLabel: 'Max' },
        ],
      };
    case 'grok':
      return {
        family,
        title: 'xAI Grok 思考档位',
        defaultValue: 'medium',
        options: [
          { value: 'none', label: 'None（关闭）', shortLabel: 'None' },
          { value: 'low', label: 'Low（轻量）', shortLabel: 'Low' },
          { value: 'medium', label: 'Medium（均衡）', shortLabel: 'Medium' },
          { value: 'high', label: 'High（深度）', shortLabel: 'High' },
          { value: 'xhigh', label: 'XHigh（最高）', shortLabel: 'XHigh' },
        ],
      };
    case 'claude':
      return {
        family,
        title: 'Anthropic Claude 思考档位',
        defaultValue: 'medium',
        options: [
          { value: 'low', label: 'Low（4K tokens）', shortLabel: 'Low', budgetTokens: 4096 },
          { value: 'medium', label: 'Medium（10K tokens）', shortLabel: 'Medium', budgetTokens: 10240 },
          { value: 'high', label: 'High（20K tokens）', shortLabel: 'High', budgetTokens: 20480 },
          { value: 'xhigh', label: 'XHigh（28K tokens）', shortLabel: 'XHigh', budgetTokens: 28672 },
          { value: 'max', label: 'Max（32K tokens）', shortLabel: 'Max', budgetTokens: 32768 },
        ],
      };
    case 'deepseek':
      return {
        family,
        title: 'DeepSeek 思考档位',
        defaultValue: 'high',
        options: [
          { value: 'high', label: 'High（标准思考）', shortLabel: 'High' },
          { value: 'max', label: 'Max（深度思考）', shortLabel: 'Max' },
        ],
      };
    default:
      return {
        family: 'generic',
        title: '思考档位',
        defaultValue: 'medium',
        options: [
          { value: 'low', label: 'Low（轻量）', shortLabel: 'Low' },
          { value: 'medium', label: 'Medium（均衡）', shortLabel: 'Medium' },
          { value: 'high', label: 'High（深度）', shortLabel: 'High' },
        ],
      };
  }
}

export type ChatSession = {
  id: string;
  title: string;
  model: string;
  systemPrompt: string;
  apiType: ApiType;
  stream: boolean;
  timeout: number;
  messages: ChatMessage[];
  createdAt: number;
  updatedAt: number;
  isPublic?: boolean;
  ownerId?: string;
  thinking?: boolean;
  reasoningEffort?: ReasoningEffort;
  thinkingBudgetTokens?: number;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  enableBuiltinTools?: boolean;
  isOwner?: boolean;
  isReadOnly?: boolean;
};

export const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant.';
export const CHAT_DRAWER_WIDTH = 272;
export const DEFAULT_TIMEOUT = 300;
export const MAX_FILE_SIZE_TEXT = 200 * 1024 * 1024;
export const MAX_FILE_SIZE_IMAGE = 10 * 1024 * 1024;
export const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const ALLOWED_CODE_TYPES = [
  '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs',
  '.py', '.py3', '.pyx',
  '.go', '.java', '.c', '.cpp', '.cs', '.rb', '.php', '.swift', '.kt',
  '.json', '.yaml', '.yml', '.xml', '.html', '.css', '.scss', '.less',
  '.sql', '.sh', '.bash', '.lua', '.rs', '.r', '.m', '.scala', '.clj',
];

export const API_TYPES: { value: ApiType; label: string }[] = [
  { value: 'openai-chat', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic-messages', label: 'Anthropic Messages' },
  { value: 'gemini', label: 'Gemini' },
];

export const TOOL_FRIENDLY_NAMES: Record<string, string> = {
  read_file: '读取文件',
  write_file: '写入文件',
  edit_file: '编辑文件',
  list_files: '列出文件',
  delete_file: '删除文件',
  search_files: '搜索文件',
  web_search: '网络搜索',
  web_fetch: '获取网页',
  execute_command: '执行命令',
};

export function formatContextLength(length: number): string {
  if (length >= 1000000) {
    return `${(length / 1000000).toFixed(length % 1000000 === 0 ? 0 : 1)}M`;
  }
  if (length >= 1000) {
    return `${Math.round(length / 1000)}K`;
  }
  return String(length);
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkCount = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const nonCjkLen = text.length - cjkCount;
  return Math.ceil(cjkCount * 1.5 + nonCjkLen / 4);
}

export function estimateMessagesTokens(messages: any[]): number {
  let total = 0;
  for (const m of messages) {
    if (typeof m.content === 'string') {
      total += estimateTokens(m.content) + 4;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === 'text' && part.text) {
          total += estimateTokens(part.text);
        } else if (part.type === 'image_url') {
          total += 85;
        }
      }
      total += 4;
    }
  }
  return total;
}

export function getContextUsageRatio(messages: any[], contextLength: number | undefined): number {
  if (!contextLength || contextLength <= 0) return 0;
  const tokens = estimateMessagesTokens(messages);
  return Math.min(tokens / contextLength, 1);
}

export function parseThinkingContent(content: string): { thinking: string; output: string } {
  const thinkingMatch = content.match(/<thinking>([\s\S]*?)<\/thinking>/);
  if (thinkingMatch) {
    const thinking = thinkingMatch[1].trim();
    const output = content.replace(/<thinking>[\s\S]*?<\/thinking>/, '').trim();
    return { thinking, output };
  }
  return { thinking: '', output: content };
}

export function isImageFile(file: File): boolean {
  return ALLOWED_IMAGE_TYPES.includes(file.type);
}

export function isCodeFile(fileName: string): boolean {
  const ext = fileName.substring(fileName.lastIndexOf('.')).toLowerCase();
  return ALLOWED_CODE_TYPES.includes(ext);
}

export function formatToolLine(tool: ToolCall): string {
  const friendlyName = TOOL_FRIENDLY_NAMES[tool.name] || tool.name;
  let detail = '';
  try {
    const args = JSON.parse(tool.arguments || '{}');
    if (args.path) detail = args.path;
    else if (args.query) detail = args.query;
    else if (args.url) detail = args.url;
    else if (args.pattern) detail = args.pattern;
    else if (args.command) detail = args.command;
  } catch {
    if (tool.arguments) detail = tool.arguments.slice(0, 60);
  }
  return detail ? `${friendlyName}: ${detail}` : friendlyName;
}
