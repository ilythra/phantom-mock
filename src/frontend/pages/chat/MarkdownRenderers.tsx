import { useState, useEffect, useRef, useMemo, memo } from 'react';
import {
  Box,
  IconButton,
  Button,
  Paper,
  Typography,
  Chip,
  useTheme,
  CircularProgress,
  Tooltip,
  Fade,
  Collapse,
  Stack,
  Popover,
  LinearProgress,
  Divider,
} from '@mui/material';
import {
  Trash2,
  Edit3,
  Paperclip,
  Copy,
  RotateCcw,
  Check,
  ChevronDown,
  ChevronUp,
  Brain,
  Wrench,
  ChevronRight,
  Info,
  Zap,
  Layers,
  GitFork,
  Repeat,
  FileDown,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { ModelIcon } from '../../components/ModelIcon';
import ReactMarkdown from 'react-markdown';
import hljs from 'highlight.js';
import 'highlight.js/styles/github.css';
import 'highlight.js/styles/github-dark.css';
import remarkGfm from 'remark-gfm';
import { useAuth } from '../../contexts/AuthContext';
import { useTranslation } from 'react-i18next';
import { copyToClipboard } from '../../utils/clipboard';
import {
  type ChatMessage,
  type ToolCall,
  formatContextLength,
  estimateMessagesTokens,
  getContextUsageRatio,
  parseThinkingContent,
  formatToolLine,
} from './types';

// ==================== Context Warning Bar ====================

interface ContextWarningProps {
  messages: any[];
  contextLength?: number;
  onCompress: () => void;
  compressing: boolean;
}

export const ContextWarningBar = memo(function ContextWarningBar({
  messages,
  contextLength,
  onCompress,
  compressing,
}: ContextWarningProps) {
  const { t } = useTranslation();
  const theme = useTheme();

  if (!contextLength || contextLength <= 0 || messages.length < 4) return null;

  const ratio = getContextUsageRatio(messages, contextLength);
  const tokens = estimateMessagesTokens(messages);

  if (ratio < 0.5) return null;

  const severity = ratio >= 0.9 ? 'critical' : ratio >= 0.75 ? 'warning' : 'info';

  const colors = {
    info: { bg: 'rgba(59,130,246,0.08)', border: 'rgba(59,130,246,0.28)', text: theme.palette.primary.main, bar: theme.palette.primary.main },
    warning: { bg: 'rgba(245,158,11,0.08)', border: 'rgba(245,158,11,0.3)', text: theme.palette.warning.main, bar: theme.palette.warning.main },
    critical: { bg: 'rgba(239,68,68,0.08)', border: 'rgba(239,68,68,0.3)', text: theme.palette.error.main, bar: theme.palette.error.main },
  };

  const c = colors[severity];

  return (
    <Fade in>
      <Box
        sx={{
          mx: 2,
          mb: 1.5,
          p: 1.5,
          borderRadius: 3,
          bgcolor: c.bg,
          border: `1px solid ${c.border}`,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <Info size={14} style={{ color: c.text, flexShrink: 0 }} />
          <Typography variant="caption" sx={{ flex: 1, color: c.text, fontWeight: 500, fontSize: '0.75rem' }}>
            {severity === 'critical'
              ? t('chat.contextCritical', '上下文即将耗尽 ({{pct}}%)，建议压缩', { pct: Math.round(ratio * 100) })
              : severity === 'warning'
              ? t('chat.contextWarning', '上下文使用 {{pct}}%', { pct: Math.round(ratio * 100) })
              : t('chat.contextInfo', '上下文已使用 {{pct}}% ({{used}}/{{total}})', {
                  pct: Math.round(ratio * 100),
                  used: formatContextLength(tokens),
                  total: formatContextLength(contextLength),
                })}
          </Typography>
          <Button
            size="small"
            variant="outlined"
            disabled={compressing}
            onClick={onCompress}
            sx={{
              minWidth: 0,
              px: 1.5,
              py: 0.25,
              fontSize: '0.7rem',
              borderColor: c.bar,
              color: c.text,
            }}
          >
            {compressing ? t('chat.compressing', '压缩中...') : t('chat.compress', '压缩')}
          </Button>
        </Box>
        <Box
          sx={{
            width: '100%',
            height: 3,
            borderRadius: 2,
            bgcolor: theme.palette.surfaceContainerHigh,
            overflow: 'hidden',
          }}
        >
          <Box
            sx={{
              width: `${Math.min(ratio * 100, 100)}%`,
              height: '100%',
              borderRadius: 2,
              bgcolor: c.bar,
              transition: 'width 0.5s ease',
            }}
          />
        </Box>
      </Box>
    </Fade>
  );
});

// ==================== Code Block ====================

const CodeBlock = memo(function CodeBlock({ className, children }: { className?: string; children: React.ReactNode }) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLElement>(null);

  const language = className?.replace(/language-/, '') || 'text';
  const codeString = String(children).replace(/\n$/, '');

  useEffect(() => {
    if (codeRef.current && language !== 'text') {
      try {
        hljs.highlightElement(codeRef.current);
      } catch {
        // ignore unknown language
      }
    }
  }, [codeString, language]);

  const handleCopy = async () => {
    try {
      await copyToClipboard(codeString);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <Box
      sx={{
        my: 1.5,
        borderRadius: '12px',
        overflow: 'hidden',
        border: `1px solid ${theme.palette.outlineVariant}`,
        bgcolor: theme.palette.surfaceContainer,
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          px: 2,
          py: 0.75,
          bgcolor: theme.palette.surfaceContainerHigh,
          borderBottom: `1px solid ${theme.palette.outlineVariant}`,
        }}
      >
        <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary', fontWeight: 600 }}>
          {language}
        </Typography>
        <IconButton size="small" onClick={handleCopy} sx={{ color: 'text.secondary' }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </IconButton>
      </Box>
      <Box
        component="pre"
        sx={{
          m: 0,
          p: 2,
          overflowX: 'auto',
          fontSize: '0.84rem',
          lineHeight: 1.55,
          fontFamily: '"JetBrains Mono", "Fira Code", Consolas, monospace',
        }}
      >
        <code ref={codeRef} className={className}>
          {codeString}
        </code>
      </Box>
    </Box>
  );
});

const InlineCode = memo(function InlineCode({ children }: { children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <Box
      component="code"
      sx={{
        px: 0.75,
        py: 0.15,
        borderRadius: 1,
        bgcolor: theme.palette.surfaceContainerHigh,
        border: `1px solid ${theme.palette.outlineVariant}`,
        fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '0.85em',
      }}
    >
      {children}
    </Box>
  );
});

// ==================== Markdown Content ====================

// Normalize CJK bold markers like `**“文本”**` outside fenced/inline code blocks so CommonMark renders them as bold
function normalizeCjkBold(md: string): string {
  if (!md || !md.includes('**')) return md;
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // inside code
      return part.replace(/\*\*([^*\n]+?)\*\*/g, (match, inner: string) => {
        const trimmed = inner.trim();
        if (!trimmed) return match;
        return `**${trimmed}**`;
      }).replace(/([\u4e00-\u9fff])\*\*([“‘（《【「『])/g, '$1 **$2')
        .replace(/([”’）》】」』])\*\*([\u4e00-\u9fff])/g, '$1** $2');
    })
    .join('');
}

export const MarkdownContent = memo(function MarkdownContent({ content }: { content: string }) {
  const theme = useTheme();
  const normalized = useMemo(() => normalizeCjkBold(content), [content]);
  const components = useMemo(
    () => ({
      code({ className, children, ...props }: any) {
        const isBlock = Boolean(className) || String(children).includes('\n');
        if (isBlock) {
          return <CodeBlock className={className}>{children}</CodeBlock>;
        }
        return <InlineCode {...props}>{children}</InlineCode>;
      },
      p({ children }: any) {
        return (
          <Typography component="p" sx={{ my: 0.85, lineHeight: 1.7, fontSize: '0.9375rem', color: 'text.primary' }}>
            {children}
          </Typography>
        );
      },
      h1({ children }: any) {
        return <Typography variant="h5" sx={{ mt: 2, mb: 1, fontWeight: 700, fontSize: '1.3rem' }}>{children}</Typography>;
      },
      h2({ children }: any) {
        return <Typography variant="h6" sx={{ mt: 1.75, mb: 0.75, fontWeight: 700, fontSize: '1.12rem' }}>{children}</Typography>;
      },
      h3({ children }: any) {
        return <Typography variant="subtitle1" sx={{ mt: 1.5, mb: 0.5, fontWeight: 700, fontSize: '1rem' }}>{children}</Typography>;
      },
      ul({ children }: any) {
        return <Box component="ul" sx={{ my: 0.75, pl: 2.75, '& li': { my: 0.35, lineHeight: 1.65 } }}>{children}</Box>;
      },
      ol({ children }: any) {
        return <Box component="ol" sx={{ my: 0.75, pl: 2.75, '& li': { my: 0.35, lineHeight: 1.65 } }}>{children}</Box>;
      },
      a({ href, children }: any) {
        return (
          <Box
            component="a"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            sx={{ color: 'primary.main', textDecoration: 'underline', '&:hover': { opacity: 0.8 } }}
          >
            {children}
          </Box>
        );
      },
      table({ children }: any) {
        return (
          <Box
            sx={{
              overflowX: 'auto',
              my: 1.5,
              borderRadius: '12px',
              border: `1px solid ${theme.palette.outlineVariant}`,
            }}
          >
            <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
              {children}
            </Box>
          </Box>
        );
      },
      th({ children }: any) {
        return (
          <Box
            component="th"
            sx={{
              p: 1.25,
              textAlign: 'left',
              bgcolor: theme.palette.surfaceContainerHigh,
              borderBottom: `1px solid ${theme.palette.outlineVariant}`,
              fontWeight: 600,
            }}
          >
            {children}
          </Box>
        );
      },
      td({ children }: any) {
        return (
          <Box
            component="td"
            sx={{
              p: 1.25,
              borderBottom: `1px solid ${theme.palette.outlineVariant}`,
            }}
          >
            {children}
          </Box>
        );
      },
      blockquote({ children }: any) {
        return (
          <Box
            component="blockquote"
            sx={{
              my: 1.25,
              pl: 2,
              ml: 0,
              borderLeft: `3px solid ${theme.palette.primary.main}`,
              color: 'text.secondary',
            }}
          >
            {children}
          </Box>
        );
      },
    }),
    [theme]
  );

  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {normalized}
    </ReactMarkdown>
  );
});

// ==================== Reasoning & Thinking (RikkaHub 3-State: preview / expanded / collapsed) ====================

type ReasoningViewMode = 'preview' | 'expanded' | 'collapsed';

const ReasoningBlock = memo(function ReasoningBlock({
  content,
  isThinking,
  thinkingDurationMs,
}: {
  content: string;
  isThinking?: boolean;
  thinkingDurationMs?: number;
}) {
  const [viewMode, setViewMode] = useState<ReasoningViewMode>('preview');
  const contentRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<{ baseMs: number; at: number }>({
    baseMs: thinkingDurationMs || 0,
    at: Date.now(),
  });
  const [displaySec, setDisplaySec] = useState<number>(() =>
    typeof thinkingDurationMs === 'number' && thinkingDurationMs > 0 ? thinkingDurationMs / 1000 : 0
  );
  const theme = useTheme();

  useEffect(() => {
    const baseMs = typeof thinkingDurationMs === 'number' && thinkingDurationMs >= 0 ? thinkingDurationMs : 0;
    anchorRef.current = { baseMs, at: Date.now() };
    setDisplaySec(baseMs / 1000);
  }, [thinkingDurationMs]);

  useEffect(() => {
    if (!isThinking) return;
    const tick = () => {
      const { baseMs, at } = anchorRef.current;
      setDisplaySec(Math.max((baseMs + (Date.now() - at)) / 1000, 0));
    };
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [isThinking]);

  useEffect(() => {
    if (isThinking && viewMode === 'preview' && contentRef.current) {
      contentRef.current.scrollTop = contentRef.current.scrollHeight;
    }
  }, [content, isThinking, viewMode]);

  if (!content.trim()) return null;

  const isOpen = viewMode !== 'collapsed';
  const isPreview = viewMode === 'preview';

  return (
    <Box
      sx={{
        mb: 1.5,
        borderRadius: '12px',
        overflow: 'hidden',
        bgcolor: theme.palette.surfaceContainerLow,
        border: `1px solid ${theme.palette.outlineVariant}`,
      }}
    >
      <Box
        onClick={() => setViewMode((m) => (m === 'collapsed' ? 'preview' : 'collapsed'))}
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.75,
          py: 0.9,
          cursor: 'pointer',
          userSelect: 'none',
          transition: 'background-color 0.15s',
          '&:hover': { bgcolor: theme.palette.surfaceContainer },
        }}
      >
        <Brain size={15} style={{ color: theme.palette.primary.main, flexShrink: 0 }} />
        <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.75, flex: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.primary', fontSize: '0.8rem' }}>
            思考
          </Typography>
          {(displaySec > 0 || isThinking) && (
            <Typography
              component="span"
              sx={{
                fontSize: '0.7rem',
                color: 'text.secondary',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {displaySec.toFixed(1)}s
            </Typography>
          )}
        </Box>
        {isThinking && <CircularProgress size={11} thickness={5} sx={{ mr: 0.25 }} />}
        {isOpen && (
          <Tooltip title={isPreview ? '完整展开' : '限高预览'}>
            <IconButton
              size="small"
              onClick={(e) => {
                e.stopPropagation();
                setViewMode((m) => (m === 'preview' ? 'expanded' : 'preview'));
              }}
              sx={{ p: 0.35, color: 'text.secondary' }}
            >
              {isPreview ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
            </IconButton>
          </Tooltip>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', color: 'text.secondary' }}>
          {isOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </Box>
      </Box>
      <Collapse in={isOpen}>
        <Box
          ref={contentRef}
          sx={{
            px: 1.75,
            py: 1,
            borderTop: `1px solid ${theme.palette.outlineVariant}`,
            color: 'text.secondary',
            fontSize: '0.8125rem',
            lineHeight: 1.55,
            '& p': { my: 0.45, fontSize: '0.8125rem', lineHeight: 1.55, color: 'text.secondary' },
            '& strong': { color: 'text.primary', fontWeight: 600 },
            '& ul, & ol': { my: 0.4, pl: 2.25 },
            '& li': { my: 0.2, fontSize: '0.8125rem', lineHeight: 1.55 },
            ...(isPreview
              ? {
                  maxHeight: 'calc(1.55em * 5 + 1.4rem)',
                  overflowY: 'auto',
                  maskImage: 'linear-gradient(to bottom, black 78%, transparent 100%)',
                  WebkitMaskImage: 'linear-gradient(to bottom, black 78%, transparent 100%)',
                }
              : {
                  maxHeight: 'none',
                  overflowY: 'visible',
                }),
          }}
        >
          <MarkdownContent content={content} />
        </Box>
      </Collapse>
    </Box>
  );
});

const ThinkingBlock = memo(function ThinkingBlock({ content }: { content: string }) {
  return <ReasoningBlock content={content} isThinking={false} />;
});

// ==================== Chain of Thought Tool Timeline (RikkaHub style) ====================

const ToolCallBlock = memo(function ToolCallBlock({ toolCalls }: { toolCalls: ToolCall[] }) {
  const [showAll, setShowAll] = useState(false);
  const [openStepIds, setOpenStepIds] = useState<Record<string, boolean>>({});
  const theme = useTheme();

  if (!toolCalls || toolCalls.length === 0) return null;

  const collapsedVisibleCount = 2;
  const canCollapse = toolCalls.length > collapsedVisibleCount;
  const visibleTools = showAll || !canCollapse ? toolCalls : toolCalls.slice(-collapsedVisibleCount);
  const hiddenCount = Math.max(toolCalls.length - collapsedVisibleCount, 0);

  const toggleStep = (key: string) => {
    setOpenStepIds((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <Box
      sx={{
        mb: 1.5,
        px: 1.5,
        py: 1.1,
        borderRadius: '12px',
        bgcolor: theme.palette.surfaceContainerLow,
        border: `1px solid ${theme.palette.outlineVariant}`,
        width: showAll ? '100%' : 'fit-content',
        maxWidth: '100%',
      }}
    >
      {canCollapse && (
        <Box
          onClick={() => setShowAll((v) => !v)}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 0.75,
            mb: 0.75,
            px: 0.75,
            py: 0.35,
            borderRadius: 2,
            cursor: 'pointer',
            color: 'primary.main',
            fontSize: '0.76rem',
            fontWeight: 600,
            userSelect: 'none',
            '&:hover': { bgcolor: theme.palette.surfaceContainer },
          }}
        >
          {showAll ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          <span>{showAll ? '收起历史步骤' : `展开其余 ${hiddenCount} 个工具步骤`}</span>
        </Box>
      )}

      <Box sx={{ display: 'flex', flexDirection: 'column' }}>
        {visibleTools.map((tool, i) => {
          const stepKey = tool.id || `step_${i}`;
          const isStepOpen = Boolean(openStepIds[stepKey]);
          const isLast = i === visibleTools.length - 1;
          const isRunning = tool.status === 'executing';
          const hasDetail = Boolean(tool.arguments || tool.result);

          return (
            <Box key={stepKey} sx={{ display: 'flex', gap: 1.25 }}>
              {/* Vertical timeline rail */}
              <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 16, flexShrink: 0, pt: 0.45 }}>
                {isRunning ? (
                  <CircularProgress size={12} thickness={5} />
                ) : (
                  <Box
                    sx={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      bgcolor: theme.palette.primary.main,
                      mt: 0.25,
                    }}
                  />
                )}
                {!isLast && (
                  <Box
                    sx={{
                      width: 1.5,
                      flex: 1,
                      minHeight: 14,
                      my: 0.35,
                      bgcolor: theme.palette.outlineVariant,
                    }}
                  />
                )}
              </Box>

              {/* Step content */}
              <Box sx={{ flex: 1, minWidth: 0, pb: isLast ? 0 : 0.85 }}>
                <Box
                  onClick={() => hasDetail && toggleStep(stepKey)}
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.75,
                    cursor: hasDetail ? 'pointer' : 'default',
                    borderRadius: 1.5,
                    py: 0.15,
                    px: 0.5,
                    mx: -0.5,
                    '&:hover': hasDetail ? { bgcolor: theme.palette.surfaceContainer } : undefined,
                  }}
                >
                  <Wrench size={13} style={{ color: theme.palette.primary.main, flexShrink: 0 }} />
                  <Typography
                    variant="caption"
                    noWrap
                    sx={{
                      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                      fontSize: '0.76rem',
                      fontWeight: 500,
                      color: 'text.primary',
                      flex: 1,
                    }}
                  >
                    {formatToolLine(tool)}
                  </Typography>
                  {hasDetail && (
                    <ChevronRight
                      size={13}
                      style={{
                        color: theme.palette.text.secondary,
                        transform: isStepOpen ? 'rotate(90deg)' : 'none',
                        transition: 'transform 0.15s',
                        flexShrink: 0,
                      }}
                    />
                  )}
                </Box>
                <Collapse in={isStepOpen}>
                  <Box
                    sx={{
                      mt: 0.5,
                      p: 1,
                      borderRadius: 2,
                      bgcolor: theme.palette.surfaceContainer,
                      fontFamily: '"JetBrains Mono", ui-monospace, monospace',
                      fontSize: '0.72rem',
                      color: 'text.secondary',
                      maxHeight: 160,
                      overflowY: 'auto',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-all',
                    }}
                  >
                    {tool.arguments && (
                      <Box sx={{ mb: tool.result ? 0.75 : 0 }}>
                        <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mb: 0.25 }}>
                          Args
                        </Typography>
                        {tool.arguments}
                      </Box>
                    )}
                    {tool.result && (
                      <Box>
                        <Typography variant="caption" sx={{ fontWeight: 700, display: 'block', mb: 0.25 }}>
                          Result
                        </Typography>
                        {tool.result.slice(0, 1200)}
                      </Box>
                    )}
                  </Box>
                </Collapse>
              </Box>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
});

// ==================== Image Attachment ====================

const ImageAttachment = memo(function ImageAttachment({
  file,
  onPreview,
}: {
  file: { id: string; name: string; type: string; dataUrl?: string; attachmentId?: string };
  onPreview: (url: string) => void;
}) {
  const { token } = useAuth();
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [error, setError] = useState(false);

  useEffect(() => {
    if (file.attachmentId && token) {
      const loadBlobUrl = async () => {
        try {
          const { getAttachmentBlobUrl } = await import('../../utils/attachments');
          const url = await getAttachmentBlobUrl(token, file.attachmentId);
          setBlobUrl(url);
        } catch {
          setError(true);
        }
      };
      loadBlobUrl();
    }
    return () => {
      if (blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [file.attachmentId, token]);

  const displayUrl = blobUrl || file.dataUrl;

  if (error && !file.dataUrl) {
    return (
      <Box
        sx={{
          width: 80,
          height: 80,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 3,
          bgcolor: 'action.hover',
        }}
      >
        <Typography variant="caption" color="text.secondary">
          加载失败
        </Typography>
      </Box>
    );
  }

  if (!displayUrl) {
    return (
      <Box
        sx={{
          width: 80,
          height: 80,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 3,
          bgcolor: 'action.hover',
        }}
      >
        <CircularProgress size={20} />
      </Box>
    );
  }

  return (
    <Box
      component="img"
      src={displayUrl}
      alt={file.name}
      onClick={() => onPreview(displayUrl)}
      sx={{
        width: 80,
        height: 80,
        objectFit: 'cover',
        borderRadius: 3,
        cursor: 'pointer',
        transition: 'transform 0.2s',
        '&:hover': { transform: 'scale(1.04)' },
      }}
    />
  );
});

// ==================== Message Bubble ====================

interface MessageBubbleProps {
  message: ChatMessage;
  fallbackModel?: string;
  fallbackIcon?: string;
  contextLength?: number;
  isLoading: boolean;
  isLastMessage: boolean;
  isReadOnly: boolean;
  isPublicSession?: boolean;
  onCopy: () => void;
  onDelete: () => void;
  onEdit: () => void;
  onResend: () => void;
  onRegenerate: () => void;
  onFork?: () => void;
  onImagePreview: (url: string) => void;
  onInfo?: () => void;
}

export const MessageBubble = memo(function MessageBubble({
  message,
  fallbackModel,
  fallbackIcon,
  contextLength,
  isLoading,
  isLastMessage,
  isReadOnly,
  isPublicSession,
  onCopy,
  onDelete,
  onEdit,
  onResend,
  onRegenerate,
  onFork,
  onImagePreview,
  onInfo,
}: MessageBubbleProps) {
  const theme = useTheme();
  const isUser = message.role === 'user';
  const { t } = useTranslation();
  const [showActions, setShowActions] = useState(false);
  const [nerdAnchor, setNerdAnchor] = useState<HTMLElement | null>(null);

  if (message.role === 'system') return null;

  const { thinking, output } = useMemo(() => {
    if (!isUser && message.content) {
      return parseThinkingContent(message.content);
    }
    return { thinking: message.thinking || '', output: message.content };
  }, [message.content, message.thinking, isUser]);

  if (isUser) {
    return (
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'flex-end',
          mb: 2.25,
          px: { xs: 1.5, sm: 2.5 },
        }}
        onMouseEnter={() => setShowActions(true)}
        onMouseLeave={() => setShowActions(false)}
      >
        <Box sx={{ maxWidth: { xs: '86%', sm: '72%' }, minWidth: 0 }}>
          {message.files && message.files.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 1, justifyContent: 'flex-end' }}>
              {message.files.map((file) => (
                <Box key={file.id}>
                  {file.type.startsWith('image/') ? (
                    <ImageAttachment file={file} onPreview={onImagePreview} />
                  ) : (
                    <Chip size="small" icon={<Paperclip size={14} />} label={file.name} />
                  )}
                </Box>
              ))}
            </Box>
          )}

          <Paper
            elevation={0}
            sx={{
              px: 2.25,
              py: 1.25,
              borderRadius: '20px 20px 6px 20px',
              bgcolor: theme.palette.primaryContainer,
              color: theme.palette.onPrimaryContainer,
              wordBreak: 'break-word',
            }}
          >
            <Typography sx={{ whiteSpace: 'pre-wrap', lineHeight: 1.55, fontSize: '0.875rem' }}>
              {message.content}
            </Typography>
          </Paper>

          <Fade in={showActions}>
            <Box sx={{ display: 'flex', justifyContent: 'flex-end', gap: 0.25, mt: 0.35 }}>
              <Tooltip title="复制">
                <IconButton size="small" onClick={onCopy} sx={{ opacity: 0.65, p: 0.45 }}>
                  <Copy size={13} />
                </IconButton>
              </Tooltip>
              <Tooltip title="编辑并回滚继续">
                <span>
                  <IconButton size="small" onClick={onEdit} sx={{ opacity: isReadOnly ? 0.3 : 0.65, p: 0.45 }} disabled={isReadOnly}>
                    <Edit3 size={13} />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title="重新生成">
                <span>
                  <IconButton size="small" onClick={onResend} sx={{ opacity: isReadOnly ? 0.3 : 0.65, p: 0.45 }} disabled={isReadOnly}>
                    <RotateCcw size={13} />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip title="删除">
                <span>
                  <IconButton size="small" onClick={onDelete} sx={{ opacity: isReadOnly ? 0.3 : 0.65, p: 0.45 }} disabled={isReadOnly}>
                    <Trash2 size={13} />
                  </IconButton>
                </span>
              </Tooltip>
            </Box>
          </Fade>
        </Box>
      </Box>
    );
  }

  const displayModel = message.model || fallbackModel || 'Assistant';
  const isCurrentlyStreaming = Boolean(message._isStreaming || (isLoading && isLastMessage));
  const displayTokPerSec = isCurrentlyStreaming
    ? (message.realtimeTokensPerSecond ?? message.avgTokensPerSecond ?? message.tokensPerSecond)
    : (message.avgTokensPerSecond ?? message.tokensPerSecond);
  const speedPrefix = isCurrentlyStreaming ? '实时' : '平均';
  const totalCtxTokens = message.usage?.total_tokens ?? message.contextTokens;
  const hasTelemetry =
    (displayTokPerSec !== undefined && displayTokPerSec > 0) ||
    (totalCtxTokens !== undefined && totalCtxTokens > 0);

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        mb: 3.25,
        px: { xs: 1.5, sm: 2.5 },
      }}
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => setShowActions(false)}
    >
      {/* Material You Borderless Assistant Header */}
      <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
        <ModelIcon modelId={displayModel} icon={fallbackIcon} size={22} />
        <Typography variant="subtitle2" sx={{ fontWeight: 600, fontSize: '0.86rem', letterSpacing: '0.01em' }}>
          {displayModel}
        </Typography>
        {isCurrentlyStreaming && (
          <CircularProgress size={12} thickness={5} sx={{ ml: 0.25 }} />
        )}
      </Stack>

      {/* Material You Borderless Assistant Content (No Bubble) */}
      <Box sx={{ minWidth: 0, pl: { xs: 0, sm: 0.25 } }}>
        {message.reasoning_content ? (
          <ReasoningBlock
            content={message.reasoning_content}
            isThinking={Boolean(message.isThinking && isCurrentlyStreaming)}
            thinkingDurationMs={message.thinkingDurationMs}
          />
        ) : thinking ? (
          <ThinkingBlock content={thinking} />
        ) : null}

        {message.toolCalls && message.toolCalls.length > 0 && <ToolCallBlock toolCalls={message.toolCalls} />}

        <Box sx={{ wordBreak: 'break-word' }}>
          {output ? (
            <Box sx={{ fontSize: '0.9375rem' }}>
              <MarkdownContent content={output} />
            </Box>
          ) : isCurrentlyStreaming ? (
            <Typography variant="body2" color="text.secondary" sx={{ py: 0.5 }}>
              {t('chat.thinking', '正在生成回复...')}
            </Typography>
          ) : null}
        </Box>

        {/* Borderless MD3 Action Bar + Server-Driven Telemetry Footer */}
        {(output || hasTelemetry) && (
          <Box
            sx={{
              mt: 1,
              pt: 0.5,
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
            }}
          >
            {output ? (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, opacity: showActions ? 1 : 0.6, transition: 'opacity 0.15s' }}>
                <Tooltip title="复制">
                  <IconButton size="small" onClick={onCopy} sx={{ p: 0.55, borderRadius: 999 }}>
                    <Copy size={14} />
                  </IconButton>
                </Tooltip>
                {!isReadOnly && (
                  <Tooltip title="重新生成">
                    <IconButton size="small" onClick={onRegenerate} sx={{ p: 0.55, borderRadius: 999 }}>
                      <RotateCcw size={14} />
                    </IconButton>
                  </Tooltip>
                )}
                {(isPublicSession || isReadOnly) && onFork && (
                  <Tooltip title="Fork 会话">
                    <IconButton size="small" onClick={onFork} sx={{ p: 0.55, borderRadius: 999 }}>
                      <GitFork size={14} />
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip title="导出 Markdown">
                  <IconButton
                    size="small"
                    onClick={() => {
                      const md = [
                        message.reasoning_content ? `> **思考过程**\n>\n${message.reasoning_content.split('\n').map((l) => `> ${l}`).join('\n')}\n\n` : '',
                        output,
                      ].join('');
                      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = `${displayModel}-${message.timestamp || Date.now()}.md`;
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    sx={{ p: 0.55, borderRadius: 999 }}
                  >
                    <FileDown size={14} />
                  </IconButton>
                </Tooltip>
                {onInfo && (
                  <Tooltip title="查看详情">
                    <IconButton size="small" onClick={onInfo} sx={{ p: 0.55, borderRadius: 999 }}>
                      <Info size={14} />
                    </IconButton>
                  </Tooltip>
                )}
                {!isReadOnly && (
                  <Tooltip title="删除">
                    <IconButton size="small" onClick={onDelete} sx={{ p: 0.55, borderRadius: 999 }}>
                      <Trash2 size={14} />
                    </IconButton>
                  </Tooltip>
                )}
              </Box>
            ) : (
              <Box />
            )}

            {hasTelemetry && (
              <>
                <Stack
                  direction="row"
                  spacing={1.25}
                  alignItems="center"
                  onClick={(e) => setNerdAnchor(e.currentTarget)}
                  sx={{
                    color: 'text.secondary',
                    fontSize: '0.73rem',
                    fontVariantNumeric: 'tabular-nums',
                    px: 1,
                    py: 0.35,
                    borderRadius: 999,
                    cursor: 'pointer',
                    userSelect: 'none',
                    transition: 'background-color 0.15s',
                    '&:hover': { bgcolor: theme.palette.surfaceContainerHigh },
                  }}
                >
                  {message.toolCalls && message.toolCalls.length > 1 && (
                    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35 }}>
                      <Repeat size={12} />
                      <span>{message.toolCalls.length} 步</span>
                    </Box>
                  )}
                  {displayTokPerSec !== undefined && displayTokPerSec > 0 && (
                    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35 }}>
                      <Zap size={12} />
                      <span>{speedPrefix} {displayTokPerSec.toFixed(1)} tok/s</span>
                    </Box>
                  )}
                  {totalCtxTokens !== undefined && totalCtxTokens > 0 && (
                    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.35 }}>
                      <Layers size={12} />
                      <span>{formatContextLength(totalCtxTokens)} 上下文</span>
                    </Box>
                  )}
                </Stack>

                {/* RikkaHub-style Rich Telemetry Popover */}
                <Popover
                  open={Boolean(nerdAnchor)}
                  anchorEl={nerdAnchor}
                  onClose={() => setNerdAnchor(null)}
                  anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
                  transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                  PaperProps={{
                    sx: {
                      p: 2,
                      borderRadius: '14px',
                      minWidth: 260,
                      maxWidth: 320,
                      bgcolor: theme.palette.surfaceContainerHigh,
                      border: `1px solid ${theme.palette.outlineVariant}`,
                      boxShadow: 4,
                    },
                  }}
                >
                  <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 1, fontSize: '0.82rem' }}>
                    用量与性能统计
                  </Typography>
                  {contextLength && contextLength > 0 && totalCtxTokens !== undefined && (
                    <Box sx={{ mb: 1.25 }}>
                      <Stack direction="row" justifyContent="space-between" sx={{ mb: 0.4 }}>
                        <Typography variant="caption" color="text.secondary">
                          上下文窗口占用
                        </Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {formatContextLength(totalCtxTokens)} / {formatContextLength(contextLength)} (
                          {Math.min((totalCtxTokens / contextLength) * 100, 100).toFixed(1)}%)
                        </Typography>
                      </Stack>
                      <LinearProgress
                        variant="determinate"
                        value={Math.min((totalCtxTokens / contextLength) * 100, 100)}
                        sx={{ height: 5, borderRadius: 999, bgcolor: theme.palette.surfaceContainerHighest }}
                      />
                    </Box>
                  )}
                  <Stack spacing={0.55} sx={{ fontSize: '0.76rem', fontVariantNumeric: 'tabular-nums' }}>
                    <Stack direction="row" justifyContent="space-between">
                      <Typography variant="caption" color="text.secondary">模型</Typography>
                      <Typography variant="caption" sx={{ fontWeight: 600 }}>{displayModel}</Typography>
                    </Stack>
                    {displayTokPerSec !== undefined && displayTokPerSec > 0 && (
                      <Stack direction="row" justifyContent="space-between">
                        <Typography variant="caption" color="text.secondary">
                          {isCurrentlyStreaming ? '实时速率' : '平均速率'}
                        </Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {displayTokPerSec.toFixed(1)} tok/s
                        </Typography>
                      </Stack>
                    )}
                    {message.ttftMs !== undefined && (
                      <Stack direction="row" justifyContent="space-between">
                        <Typography variant="caption" color="text.secondary">首字延迟 (TTFT)</Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {(message.ttftMs / 1000).toFixed(2)}s
                        </Typography>
                      </Stack>
                    )}
                    {message.thinkingDurationMs !== undefined && (
                      <Stack direction="row" justifyContent="space-between">
                        <Typography variant="caption" color="text.secondary">思考耗时</Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {(message.thinkingDurationMs / 1000).toFixed(1)}s
                        </Typography>
                      </Stack>
                    )}
                    {message.durationMs !== undefined && (
                      <Stack direction="row" justifyContent="space-between">
                        <Typography variant="caption" color="text.secondary">总耗时</Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {(message.durationMs / 1000).toFixed(2)}s
                        </Typography>
                      </Stack>
                    )}
                    {message.usage && (
                      <>
                        <Divider sx={{ my: 0.5 }} />
                        <Stack direction="row" justifyContent="space-between">
                          <Typography variant="caption" color="text.secondary">输入 / 输出 Tokens</Typography>
                          <Typography variant="caption" sx={{ fontWeight: 600 }}>
                            {message.usage.prompt_tokens.toLocaleString()} / {message.usage.completion_tokens.toLocaleString()}
                          </Typography>
                        </Stack>
                      </>
                    )}
                  </Stack>
                </Popover>
              </>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );
});
