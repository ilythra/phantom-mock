import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Box,
  Drawer,
  IconButton,
  Typography,
  Chip,
  Menu,
  MenuItem,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  useTheme,
  useMediaQuery,
  Alert,
  Snackbar,
  GlobalStyles,
  Tooltip,
  Stack,
  Divider,
  CircularProgress,
} from '@mui/material';
import {
  Plus,
  Settings,
  Trash2,
  Edit3,
  MessageSquare,
  Sparkles,
  Globe2,
  Lock,
  Link2,
  PanelRight,
  PanelRightClose,
  PanelLeftClose,
  PanelLeftOpen,
  ListTree,
  ArrowDown,
  GitFork,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useServer } from '../contexts/ServerContext';
import { useChat } from '../contexts/ChatContext';
import { useTranslation } from 'react-i18next';
import { useParams, useNavigate } from 'react-router-dom';
import { copyToClipboard } from '../utils/clipboard';
import { WorkspacePanel } from '../components/WorkspacePanel';
import { ChatSettingsDialog, type ChatSessionParams } from '../components/chat/ChatSettingsDialog';
import { ModelIcon } from '../components/ModelIcon';
import { ChatSidebar } from './chat/ChatSidebar';
import { ChatComposer } from './chat/ChatComposer';
import { ContextWarningBar, MessageBubble } from './chat/MarkdownRenderers';
import { consumeChatSseStream, applyStreamStateToMessage } from './chat/streamConsumer';
import {
  type ChatMessage,
  type ChatSession,
  type UploadedFile,
  API_TYPES,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_TIMEOUT,
  MAX_FILE_SIZE_IMAGE,
  MAX_FILE_SIZE_TEXT,
  isImageFile,
  isCodeFile,
  getReasoningProfileForModel,
} from './chat/types';

export function UserChatPage() {
  const { t } = useTranslation();
  const { token, user } = useAuth();
  const { models } = useServer();
  const {
    sessions,
    currentSessionId,
    setCurrentSessionId,
    createNewSession,
    deleteSession,
    updateSession,
    setSessions,
    loadSessionFromServer,
  } = useChat();

  const currentSession = useMemo(
    () => (sessions.find((s) => s.id === currentSessionId) || null) as ChatSession | null,
    [sessions, currentSessionId]
  );

  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const { id: sessionIdFromUrl } = useParams<{ id?: string }>();
  const navigate = useNavigate();

  // Core UI state
  const [input, setInput] = useState('');
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('chat_sidebar_collapsed') === 'true';
  });
  const [quickJumpAnchor, setQuickJumpAnchor] = useState<null | HTMLElement>(null);
  const [workspaceOpen, setWorkspaceOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState('');
  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [modelAnchor, setModelAnchor] = useState<null | HTMLElement>(null);
  const [apiTypeAnchor, setApiTypeAnchor] = useState<null | HTMLElement>(null);
  const [reasoningAnchor, setReasoningAnchor] = useState<null | HTMLElement>(null);
  const [snackbar, setSnackbar] = useState({ open: false, message: '' });
  const [messageQueue, setMessageQueue] = useState<Array<{ input: string; files: UploadedFile[] }>>([]);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [messageInfo, setMessageInfo] = useState<ChatMessage | null>(null);
  const [editMessageState, setEditMessageState] = useState<{ index: number; content: string } | null>(null);
  const [isUserNearBottom, setIsUserNearBottom] = useState(true);
  const [sessionFetching, setSessionFetching] = useState(false);
  const [sessionNotFound, setSessionNotFound] = useState(false);
  const [forking, setForking] = useState(false);
  const [togglingPublic, setTogglingPublic] = useState(false);

  const [sessionParams, setSessionParams] = useState<ChatSessionParams>({
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    temperature: 0.7,
    topP: 1,
    maxTokens: 0,
    stream: true,
    thinking: false,
    reasoningEffort: 'medium',
    enableBuiltinTools: true,
  });

  // Workspace resize
  const [workspaceWidth, setWorkspaceWidth] = useState(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('workspaceWidth') : null;
    return saved ? parseInt(saved, 10) : 400;
  });
  const workspaceWidthRef = useRef(workspaceWidth);
  workspaceWidthRef.current = workspaceWidth;
  const workspaceResizeRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const messageContainerRef = useRef<HTMLDivElement | null>(null);
  const reconnectingSessionRef = useRef<string | null>(null);
  const isReadOnly = Boolean(currentSession?.isReadOnly);

  const currentModelObj = useMemo(
    () => models.find((m) => m.id === currentSession?.model) || models[0],
    [models, currentSession?.model]
  );

  const reasoningProfile = useMemo(
    () => getReasoningProfileForModel(currentModelObj),
    [currentModelObj]
  );

  // Normalize reasoningEffort whenever switching to a model with different supported tiers
  useEffect(() => {
    const supported = reasoningProfile.options.some((o) => o.value === sessionParams.reasoningEffort);
    if (!supported) {
      setSessionParams((prev) => ({ ...prev, reasoningEffort: reasoningProfile.defaultValue }));
    }
  }, [reasoningProfile, sessionParams.reasoningEffort]);

  const activeReasoningOption = useMemo(
    () =>
      reasoningProfile.options.find((o) => o.value === sessionParams.reasoningEffort) ||
      reasoningProfile.options[0],
    [reasoningProfile, sessionParams.reasoningEffort]
  );

  const hasFileTree = Boolean(
    currentSession && (currentSession as any).fileTree && (currentSession as any).fileTree.length > 0
  );

  const userTurnAnchors = useMemo(() => {
    if (!currentSession?.messages) return [];
    return currentSession.messages
      .map((m, idx) => ({ idx, role: m.role, text: (m.content || '').trim() }))
      .filter((m) => m.role === 'user' && m.text.length > 0);
  }, [currentSession?.messages]);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('chat_sidebar_collapsed', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const showToast = useCallback((message: string) => {
    setSnackbar({ open: true, message });
  }, []);

  // Sync URL session id
  useEffect(() => {
    if (!sessionIdFromUrl) {
      setSessionNotFound(false);
      return;
    }
    const existing = sessions.find((s) => s.id === sessionIdFromUrl);
    if (existing) {
      setSessionNotFound(false);
      if (currentSessionId !== sessionIdFromUrl) {
        setCurrentSessionId(sessionIdFromUrl);
      }
      return;
    }

    let cancelled = false;
    setSessionFetching(true);
    setSessionNotFound(false);
    loadSessionFromServer(sessionIdFromUrl)
      .then((loaded) => {
        if (cancelled) return;
        if (loaded) {
          setSessions((prev) => (prev.some((s) => s.id === loaded.id) ? prev : [loaded, ...prev]));
          setCurrentSessionId(loaded.id);
        } else {
          setSessionNotFound(true);
        }
      })
      .finally(() => {
        if (!cancelled) setSessionFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionIdFromUrl, currentSessionId, sessions, setCurrentSessionId, loadSessionFromServer, setSessions]);

  // Sync sessionParams when switching session
  useEffect(() => {
    if (!currentSession) return;
    let savedExtras: Partial<ChatSessionParams> = {};
    try {
      const raw = localStorage.getItem(`chat_params_${currentSession.id}`);
      if (raw) savedExtras = JSON.parse(raw);
    } catch {
      // ignore
    }
    setSessionParams({
      systemPrompt: currentSession.systemPrompt || DEFAULT_SYSTEM_PROMPT,
      temperature: savedExtras.temperature ?? 0.7,
      topP: savedExtras.topP ?? 1,
      maxTokens: savedExtras.maxTokens ?? 0,
      stream: currentSession.stream ?? true,
      thinking: currentSession.thinking ?? false,
      reasoningEffort: currentSession.reasoningEffort || 'medium',
      enableBuiltinTools: savedExtras.enableBuiltinTools ?? true,
    });
  }, [currentSession?.id]);

  // Reconnect to active server-side run if page was refreshed / reopened mid-generation
  useEffect(() => {
    if (!currentSession || !token || loading) return;
    const lastMsg = currentSession.messages[currentSession.messages.length - 1];
    if (!lastMsg || lastMsg.role !== 'assistant' || !lastMsg._isStreaming) return;
    if (reconnectingSessionRef.current === currentSession.id) return;

    const sessionId = currentSession.id;
    reconnectingSessionRef.current = sessionId;
    const controller = new AbortController();
    setAbortController(controller);
    setLoading(true);

    (async () => {
      try {
        const res = await fetch(`/api/chat/sessions/${sessionId}/stream`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });

        if (res.status === 204 || !res.ok || !res.body) {
          // Run already finished while user was away — fetch authoritative persisted session
          const fresh = await loadSessionFromServer(sessionId);
          if (fresh) {
            setSessions((prev) => prev.map((s) => (s.id === sessionId ? fresh : s)));
          }
          return;
        }

        await consumeChatSseStream(
          res.body,
          {
            content: lastMsg.content || '',
            reasoning_content: lastMsg.reasoning_content || '',
            toolCalls: lastMsg.toolCalls || [],
            metrics: {
              realtimeTokensPerSecond: lastMsg.realtimeTokensPerSecond,
              avgTokensPerSecond: lastMsg.avgTokensPerSecond ?? lastMsg.tokensPerSecond,
              thinkingDurationMs: lastMsg.thinkingDurationMs,
              isThinking: lastMsg.isThinking,
              contextTokens: lastMsg.contextTokens,
              durationMs: lastMsg.durationMs,
              ttftMs: lastMsg.ttftMs,
              usage: lastMsg.usage,
            },
          },
          (streamState) => {
            setSessions((prev) =>
              prev.map((s) => {
                if (s.id !== sessionId) return s;
                const messages = [...s.messages];
                const lastIdx = messages.length - 1;
                if (lastIdx >= 0 && messages[lastIdx]?.role === 'assistant') {
                  messages[lastIdx] = applyStreamStateToMessage(messages[lastIdx], streamState);
                }
                return { ...s, messages };
              })
            );
          }
        );

        // Sync final server state (including any workspace fileTree updates)
        const fresh = await loadSessionFromServer(sessionId);
        if (fresh) {
          setSessions((prev) => prev.map((s) => (s.id === sessionId ? fresh : s)));
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          const fresh = await loadSessionFromServer(sessionId);
          if (fresh) {
            setSessions((prev) => prev.map((s) => (s.id === sessionId ? fresh : s)));
          }
        }
      } finally {
        setLoading(false);
        setAbortController(null);
        if (reconnectingSessionRef.current === sessionId) {
          reconnectingSessionRef.current = null;
        }
      }
    })();
  }, [currentSession?.id, currentSession?.messages?.length, token, loading, loadSessionFromServer, setSessions]);

  // Auto-scroll when near bottom
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = messageContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    if (isUserNearBottom) {
      scrollToBottom('auto');
    }
  }, [currentSession?.messages, isUserNearBottom, scrollToBottom]);

  const handleScrollMessages = useCallback(() => {
    const el = messageContainerRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsUserNearBottom(dist < 100);
  }, []);

  // Workspace resize handlers
  const handleWorkspaceResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    workspaceResizeRef.current = { startX: e.clientX, startWidth: workspaceWidthRef.current };
    const onMove = (ev: MouseEvent) => {
      if (!workspaceResizeRef.current) return;
      const delta = workspaceResizeRef.current.startX - ev.clientX;
      const next = Math.min(Math.max(workspaceResizeRef.current.startWidth + delta, 260), 760);
      setWorkspaceWidth(next);
    };
    const onUp = () => {
      localStorage.setItem('workspaceWidth', String(workspaceWidthRef.current));
      workspaceResizeRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  // Session actions
  const handleCreateNewSession = useCallback(async () => {
    const created = await createNewSession();
    if (created) {
      setCurrentSessionId(created.id);
      navigate(`/chat/session/${created.id}`, { replace: true });
      setMobileDrawerOpen(false);
    }
  }, [createNewSession, setCurrentSessionId, navigate]);

  const handleDeleteSession = useCallback(
    async (id: string) => {
      await deleteSession(id);
      if (currentSessionId === id) {
        navigate('/chat', { replace: true });
      }
    },
    [deleteSession, currentSessionId, navigate]
  );

  const handleTogglePublic = useCallback(async () => {
    if (!currentSession || isReadOnly || togglingPublic) return;
    setTogglingPublic(true);
    try {
      const nextPublic = !currentSession.isPublic;
      const ok = await updateSession(currentSession.id, { isPublic: nextPublic });
      if (ok) {
        if (nextPublic) {
          const shareUrl = `${window.location.origin}/chat/session/${currentSession.id}`;
          try {
            await copyToClipboard(shareUrl);
            showToast('会话已公开，分享链接已复制到剪贴板');
          } catch {
            showToast('会话已公开');
          }
        } else {
          showToast('会话已设为私密');
        }
      }
    } finally {
      setTogglingPublic(false);
    }
  }, [currentSession, isReadOnly, togglingPublic, updateSession, showToast]);

  const handleCopyShareLink = useCallback(async () => {
    if (!currentSession) return;
    const shareUrl = `${window.location.origin}/chat/session/${currentSession.id}`;
    try {
      await copyToClipboard(shareUrl);
      showToast('分享链接已复制');
    } catch {
      showToast('复制失败，请手动复制地址栏链接');
    }
  }, [currentSession, showToast]);

  const handleUpdateParams = useCallback(
    (next: ChatSessionParams) => {
      setSessionParams(next);
      if (!currentSession) return;
      try {
        localStorage.setItem(`chat_params_${currentSession.id}`, JSON.stringify(next));
      } catch {
        // ignore
      }
      updateSession(currentSession.id, {
        systemPrompt: next.systemPrompt,
        stream: next.stream,
        thinking: next.thinking,
        reasoningEffort: next.reasoningEffort,
      } as any);
    },
    [currentSession, updateSession]
  );

  // File upload helpers
  const processFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const arr = Array.from(fileList);
      for (const file of arr) {
        const isImg = isImageFile(file);
        const isText = isCodeFile(file.name) || file.type.startsWith('text/');
        if (isImg && file.size > MAX_FILE_SIZE_IMAGE) {
          setError(`图片 ${file.name} 超过 10MB 限制`);
          continue;
        }
        if (!isImg && file.size > MAX_FILE_SIZE_TEXT) {
          setError(`文件 ${file.name} 超过大小限制`);
          continue;
        }
        const fileId = `f_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        if (isImg) {
          const reader = new FileReader();
          reader.onload = async () => {
            const dataUrl = reader.result as string;
            let attachmentId: string | undefined;
            if (token) {
              try {
                const { uploadAttachment } = await import('../utils/attachments');
                const uploaded = await uploadAttachment(token, file);
                attachmentId = uploaded?.id;
              } catch {
                // fallback to inline dataUrl
              }
            }
            setFiles((prev) => [
              ...prev,
              { id: fileId, name: file.name, type: file.type, size: file.size, dataUrl, attachmentId },
            ]);
          };
          reader.readAsDataURL(file);
        } else if (isText) {
          const textContent = await file.text();
          setFiles((prev) => [
            ...prev,
            { id: fileId, name: file.name, type: file.type || 'text/plain', size: file.size, textContent },
          ]);
        } else {
          setError(`暂不支持的文件类型: ${file.name}`);
        }
      }
    },
    [token]
  );

  const handleChooseFiles = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      if (e.target.files && e.target.files.length > 0) {
        void processFiles(e.target.files);
      }
      e.target.value = '';
    },
    [processFiles]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pastedFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
      if (pastedFiles.length > 0) {
        void processFiles(pastedFiles);
      }
    },
    [processFiles]
  );

  // Fork public session
  const handleForkSession = useCallback(
    async (upToIndex?: number) => {
      if (!currentSession) return;
      if (!token) {
        navigate(`/login?redirect=${encodeURIComponent(window.location.pathname)}`);
        return;
      }
      if (forking) return;
      setForking(true);
      showToast('正在 Fork 会话（包含工作区文件），这可能需要一些时间…');
      try {
        const res = await fetch(`/api/session/${currentSession.id}/fork`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(upToIndex !== undefined ? { upToIndex } : {}),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error?.message || 'Fork 会话失败');
        }
        setSessions((prev) => [data, ...prev.filter((s) => s.id !== data.id)]);
        setCurrentSessionId(data.id);
        showToast('Fork 成功，已切换到你的新会话');
        navigate(`/chat/session/${data.id}`, { replace: true });
      } catch (err: any) {
        setError(err.message || 'Fork 会话失败');
      } finally {
        setForking(false);
      }
    },
    [currentSession, token, forking, navigate, setSessions, setCurrentSessionId, showToast]
  );

  // Pause / Stop server-side generation
  const handlePauseStream = useCallback(() => {
    if (currentSessionId && token) {
      fetch(`/api/chat/sessions/${currentSessionId}/stop`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    if (abortController) {
      abortController.abort();
      setAbortController(null);
      setLoading(false);
    }
  }, [abortController, currentSessionId, token]);

  const handleAddToQueue = useCallback(() => {
    if (!input.trim() && files.length === 0) return;
    setMessageQueue((prev) => [...prev, { input, files }]);
    setInput('');
    setFiles([]);
  }, [input, files]);

  // Send message (server computes and persists ALL metrics & messages)
  const sendMessage = useCallback(
    async (overrideInput?: string, overrideFiles?: UploadedFile[], overrideBaseMessages?: ChatMessage[]) => {
      const textToSend = overrideInput !== undefined ? overrideInput : input;
      const filesToSend = overrideFiles !== undefined ? overrideFiles : files;
      if ((!textToSend.trim() && filesToSend.length === 0) || !token) return;

      let targetSession = currentSession;
      if (!targetSession) {
        const created = await createNewSession();
        if (!created) return;
        targetSession = created as ChatSession;
        navigate(`/chat/session/${created.id}`, { replace: true });
      }

      const activeModelId = targetSession.model || models[0]?.id;
      if (!activeModelId) {
        setError('请先选择一个可用模型');
        return;
      }

      const baseMessages = overrideBaseMessages !== undefined ? overrideBaseMessages : (targetSession.messages || []);
      const userFilesMeta = filesToSend.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        size: f.size,
        dataUrl: f.dataUrl,
        attachmentId: f.attachmentId,
      }));
      const userMessage: ChatMessage = {
        role: 'user',
        content: textToSend.trim(),
        timestamp: Date.now(),
        files: userFilesMeta.length > 0 ? userFilesMeta : undefined,
      };

      const sessionId = targetSession.id;
      const allMessages = [...baseMessages, userMessage];

      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const updated: any = {
            ...s,
            model: activeModelId,
            messages: [
              ...allMessages,
              {
                role: 'assistant' as const,
                content: '',
                timestamp: Date.now(),
                model: activeModelId,
                apiType: targetSession!.apiType || 'openai-chat',
                _isStreaming: true,
              },
            ],
            updatedAt: Date.now(),
          };
          if (baseMessages.length === 0 && textToSend.trim() && (!s.title || s.title === '新对话')) {
            updated.title = textToSend.trim().slice(0, 32) + (textToSend.trim().length > 32 ? '...' : '');
          }
          return updated;
        })
      );

      if (overrideInput === undefined) setInput('');
      if (overrideFiles === undefined) setFiles([]);
      setError('');
      setLoading(true);
      setIsUserNearBottom(true);

      const controller = new AbortController();
      setAbortController(controller);
      const timeoutSec = targetSession.timeout || DEFAULT_TIMEOUT;
      const timeoutId = window.setTimeout(() => controller.abort(), timeoutSec * 1000);

      try {
        const historyMessages = baseMessages
          .filter((m) => !m._isStreaming && (m.content?.trim() || (m.toolCalls && m.toolCalls.length > 0)))
          .map((m) => {
            if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
              const toolSummary = m.toolCalls
                .map((tc) => `[Tool ${tc.name}]: ${tc.result ? tc.result.slice(0, 300) : 'executed'}`)
                .join('\n');
              return {
                role: m.role,
                content: m.content ? `${m.content}\n\n${toolSummary}` : toolSummary,
              };
            }
            return { role: m.role, content: m.content };
          });

        // Build current user payload (with images / text files)
        const imageFiles = filesToSend.filter((f) => f.type.startsWith('image/') && f.dataUrl);
        const textFiles = filesToSend.filter((f) => f.textContent !== undefined);
        let finalUserText = textToSend.trim();
        if (textFiles.length > 0) {
          const attached = textFiles
            .map((f) => `\n\n--- File: ${f.name} ---\n\`\`\`\n${f.textContent}\n\`\`\``)
            .join('');
          finalUserText = `${finalUserText}${attached}`.trim();
        }
        const userPayloadContent: any =
          imageFiles.length > 0
            ? [
                ...(finalUserText ? [{ type: 'text', text: finalUserText }] : []),
                ...imageFiles.map((f) => ({ type: 'image_url', image_url: { url: f.dataUrl } })),
              ]
            : finalUserText;

        const apiMessages: any[] = [];
        if (sessionParams.systemPrompt?.trim()) {
          apiMessages.push({ role: 'system', content: sessionParams.systemPrompt.trim() });
        }
        apiMessages.push(...historyMessages, { role: 'user', content: userPayloadContent });

        const reqBody: any = {
          model: activeModelId,
          messages: apiMessages,
          stream: sessionParams.stream,
          sessionId,
          baseMessageCount: baseMessages.length,
          userDisplayText: textToSend.trim(),
          userFiles: userFilesMeta.length > 0 ? userFilesMeta : undefined,
          apiType: targetSession.apiType || 'openai-chat',
          temperature: sessionParams.temperature,
          top_p: sessionParams.topP,
          enableBuiltinTools: sessionParams.enableBuiltinTools,
          thinking: sessionParams.thinking,
          reasoningEffort: sessionParams.reasoningEffort,
          ...(sessionParams.thinking && activeReasoningOption?.budgetTokens
            ? { thinkingBudgetTokens: activeReasoningOption.budgetTokens }
            : {}),
        };
        if (sessionParams.maxTokens > 0) {
          reqBody.max_tokens = sessionParams.maxTokens;
        }

        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(reqBody),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.error?.message || `HTTP ${res.status}`);
        }

        if (sessionParams.stream && res.body) {
          await consumeChatSseStream(res.body, {}, (streamState) => {
            setSessions((prev) =>
              prev.map((s) => {
                if (s.id !== sessionId) return s;
                const messages = [...s.messages];
                const lastIdx = messages.length - 1;
                if (lastIdx >= 0 && messages[lastIdx]?.role === 'assistant') {
                  messages[lastIdx] = applyStreamStateToMessage(messages[lastIdx], streamState);
                }
                return { ...s, messages };
              })
            );
          });

          // Sync authoritative persisted session from server (includes final metrics & workspace fileTree)
          const fresh = await loadSessionFromServer(sessionId);
          if (fresh) {
            setSessions((prev) => prev.map((s) => (s.id === sessionId ? fresh : s)));
          }
        } else {
          const data = await res.json();
          const msg = data.choices?.[0]?.message;
          const sm = data.server_metrics;
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              const messages = [...s.messages];
              const lastIdx = messages.length - 1;
              if (lastIdx >= 0 && messages[lastIdx]?.role === 'assistant') {
                messages[lastIdx] = {
                  ...messages[lastIdx],
                  content: typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content || ''),
                  reasoning_content: msg?.reasoning_content || undefined,
                  avgTokensPerSecond: sm?.avgTokensPerSecond,
                  tokensPerSecond: sm?.avgTokensPerSecond,
                  contextTokens: sm?.contextTokens ?? data.usage?.total_tokens,
                  durationMs: sm?.durationMs,
                  usage: sm?.usage ?? data.usage,
                  _isStreaming: undefined,
                };
              }
              return { ...s, messages };
            })
          );
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setError(err?.message || '发送消息失败');
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== sessionId) return s;
              const messages = [...s.messages];
              const lastIdx = messages.length - 1;
              if (lastIdx >= 0 && messages[lastIdx]?._isStreaming) {
                messages[lastIdx] = {
                  ...messages[lastIdx],
                  content: messages[lastIdx].content || `❌ ${err?.message || '请求失败'}`,
                  _isStreaming: undefined,
                };
              }
              return { ...s, messages };
            })
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        setLoading(false);
        setAbortController(null);
      }
    },
    [
      input,
      files,
      token,
      currentSession,
      createNewSession,
      navigate,
      models,
      setSessions,
      sessionParams,
      loadSessionFromServer,
    ]
  );

  // Drain message queue when stream completes
  useEffect(() => {
    if (!loading && messageQueue.length > 0) {
      const [next, ...rest] = messageQueue;
      setMessageQueue(rest);
      void sendMessage(next.input, next.files);
    }
  }, [loading, messageQueue, sendMessage]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (loading) {
          handleAddToQueue();
        } else {
          void sendMessage();
        }
      }
    },
    [loading, handleAddToQueue, sendMessage]
  );

  // Message actions
  const handleCopyMessage = useCallback(
    async (content: string) => {
      try {
        await copyToClipboard(content);
        showToast('已复制到剪贴板');
      } catch {
        // ignore
      }
    },
    [showToast]
  );

  const handleDeleteMessage = useCallback(
    async (index: number) => {
      if (!currentSession || isReadOnly) return;
      const next = currentSession.messages.filter((_, i) => i !== index);
      await updateSession(currentSession.id, { messages: next });
    },
    [currentSession, isReadOnly, updateSession]
  );

  const handleResendMessage = useCallback(
    (msg: ChatMessage, index: number) => {
      if (!currentSession || isReadOnly || loading) return;
      const baseMessages = currentSession.messages.slice(0, index);
      void sendMessage(msg.content, (msg.files as any) || [], baseMessages);
    },
    [currentSession, isReadOnly, loading, sendMessage]
  );

  const handleRegenerateAssistant = useCallback(
    (assistantIndex: number) => {
      if (!currentSession || isReadOnly || loading) return;
      for (let i = assistantIndex - 1; i >= 0; i--) {
        if (currentSession.messages[i].role === 'user') {
          const userMsg = currentSession.messages[i];
          const baseMessages = currentSession.messages.slice(0, i);
          void sendMessage(userMsg.content, (userMsg.files as any) || [], baseMessages);
          return;
        }
      }
    },
    [currentSession, isReadOnly, loading, sendMessage]
  );

  const handleSaveEditedMessage = useCallback(async () => {
    if (!editMessageState || !currentSession || isReadOnly) return;
    const { index, content } = editMessageState;
    const trimmed = content.trim();
    if (!trimmed) return;
    setEditMessageState(null);
    const targetMsg = currentSession.messages[index];
    if (targetMsg?.role === 'user') {
      const baseMessages = currentSession.messages.slice(0, index);
      void sendMessage(trimmed, (targetMsg.files as any) || [], baseMessages);
    } else {
      const next = currentSession.messages.map((m, i) => (i === index ? { ...m, content: trimmed } : m));
      await updateSession(currentSession.id, { messages: next });
    }
  }, [editMessageState, currentSession, isReadOnly, sendMessage, updateSession]);

  const handleCompress = useCallback(async () => {
    if (!currentSession || !token) return;
    setCompressing(true);
    try {
      if (currentSession.messages.length < 4) return;
      const keepCount = 4;
      const toCompress = currentSession.messages.slice(0, -keepCount);
      const toKeep = currentSession.messages.slice(-keepCount);
      const compressedContent = toCompress
        .filter((m) => m.role !== 'system')
        .map((m) => `${m.role === 'user' ? '用户' : 'AI'}: ${m.content.substring(0, 500)}`)
        .join('\n---\n');

      const summaryMessage: ChatMessage = {
        role: 'system',
        content: `以下是该对话前 ${toCompress.length} 条消息的摘要，供 AI 参考上下文（无需回应，仅作上下文提示）：\n\n${compressedContent}`,
        timestamp: Date.now(),
      };
      await updateSession(currentSession.id, { messages: [summaryMessage, ...toKeep] });
      showToast(t('chat.compressed', '上下文已压缩'));
    } catch (err) {
      console.error('Failed to compress:', err);
    } finally {
      setCompressing(false);
    }
  }, [currentSession, token, updateSession, showToast, t]);

  return (
    <>
      <GlobalStyles
        styles={{
          ...(theme.palette.mode === 'light'
            ? { '.hljs': { color: '#24292e', background: 'transparent' } }
            : { '.hljs': { background: 'transparent' } }),
        }}
      />

      <Box
        sx={{
          display: 'flex',
          flex: 1,
          minHeight: 0,
          width: '100%',
          overflow: 'hidden',
          bgcolor: theme.palette.background.default,
        }}
      >
        {/* Material You MD3 Collapsible Left Navigation Drawer on Desktop */}
        {!isMobile && (
          <Box
            sx={{
              width: sidebarCollapsed ? 0 : 276,
              flexShrink: 0,
              overflow: 'hidden',
              borderRight: sidebarCollapsed ? 'none' : `1px solid ${theme.palette.outlineVariant}`,
              bgcolor: theme.palette.surfaceContainerLow,
              height: '100%',
              transition: 'width 0.22s cubic-bezier(0.2, 0, 0, 1)',
            }}
          >
            <Box sx={{ width: 276, height: '100%' }}>
              <ChatSidebar
                sessions={sessions as ChatSession[]}
                currentSessionId={currentSessionId}
                onSelectSession={(id) => {
                  setCurrentSessionId(id);
                  navigate(`/chat/session/${id}`, { replace: true });
                }}
                onCreateSession={handleCreateNewSession}
                onDeleteSession={handleDeleteSession}
                onOpenMenu={(id, anchor) => {
                  setSelectedSessionId(id);
                  setMenuAnchor(anchor);
                }}
                onOpenSettings={() => setSettingsOpen(true)}
                settingsDisabled={!currentSession || isReadOnly}
              />
            </Box>
          </Box>
        )}

        {/* Main Chat Area */}
        <Box
          sx={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
            position: 'relative',
          }}
        >
          {/* MD3 Top App Bar */}
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1.5,
              px: { xs: 1.5, sm: 2.5 },
              minHeight: 56,
              borderBottom: `1px solid ${theme.palette.outlineVariant}`,
              bgcolor: theme.palette.background.default,
              flexShrink: 0,
            }}
          >
            <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
              {isMobile ? (
                <IconButton
                  size="small"
                  onClick={() => setMobileDrawerOpen(true)}
                  sx={{ borderRadius: 999, '&:hover': { bgcolor: theme.palette.surfaceContainerHigh } }}
                >
                  <MessageSquare size={18} />
                </IconButton>
              ) : (
                <Tooltip title={sidebarCollapsed ? '展开对话列表' : '折叠对话列表'}>
                  <IconButton
                    size="small"
                    onClick={toggleSidebarCollapsed}
                    sx={{ borderRadius: 999, '&:hover': { bgcolor: theme.palette.surfaceContainerHigh } }}
                  >
                    {sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
                  </IconButton>
                </Tooltip>
              )}
              <Typography
                variant="subtitle1"
                noWrap
                sx={{ fontWeight: 600, color: 'text.primary', fontSize: '0.95rem' }}
              >
                {currentSession?.title || t('chat.newSession', '新对话')}
              </Typography>
              {currentSession?.isPublic && isReadOnly && (
                <Chip
                  size="small"
                  icon={<Globe2 size={12} />}
                  label="公开只读"
                  sx={{
                    borderRadius: 999,
                    bgcolor: theme.palette.secondaryContainer,
                    color: theme.palette.onSecondaryContainer,
                    fontWeight: 600,
                    fontSize: '0.72rem',
                  }}
                />
              )}
            </Stack>

            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ flexShrink: 0 }}>
              {/* Owner Public / Share Controls */}
              {currentSession && !isReadOnly && (
                <>
                  <Tooltip title={currentSession.isPublic ? '点击设为私密' : '点击公开此会话并复制分享链接'}>
                    <Button
                      size="small"
                      variant={currentSession.isPublic ? 'contained' : 'outlined'}
                      disabled={togglingPublic}
                      startIcon={currentSession.isPublic ? <Globe2 size={14} /> : <Lock size={14} />}
                      onClick={handleTogglePublic}
                      sx={{
                        borderRadius: 999,
                        px: 1.5,
                        height: 32,
                        fontSize: '0.76rem',
                        fontWeight: 600,
                        boxShadow: 'none',
                        ...(currentSession.isPublic
                          ? {
                              bgcolor: theme.palette.secondaryContainer,
                              color: theme.palette.onSecondaryContainer,
                              '&:hover': { bgcolor: theme.palette.secondaryContainer, filter: 'brightness(0.95)', boxShadow: 'none' },
                            }
                          : {
                              borderColor: theme.palette.outlineVariant,
                              color: 'text.secondary',
                              '&:hover': { bgcolor: theme.palette.surfaceContainerHigh, borderColor: theme.palette.outline },
                            }),
                      }}
                    >
                      {currentSession.isPublic ? '已公开' : '公开分享'}
                    </Button>
                  </Tooltip>

                  {currentSession.isPublic && (
                    <Tooltip title="复制分享链接">
                      <IconButton
                        size="small"
                        onClick={handleCopyShareLink}
                        sx={{ borderRadius: 999, '&:hover': { bgcolor: theme.palette.surfaceContainerHigh } }}
                      >
                        <Link2 size={16} />
                      </IconButton>
                    </Tooltip>
                  )}
                </>
              )}

              {/* Read-Only Visitor Fork Button */}
              {currentSession && isReadOnly && (
                <Button
                  size="small"
                  variant="contained"
                  disabled={forking}
                  startIcon={<GitFork size={14} />}
                  onClick={() => handleForkSession()}
                  sx={{
                    borderRadius: 999,
                    px: 1.75,
                    height: 32,
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    boxShadow: 'none',
                    bgcolor: theme.palette.primaryContainer,
                    color: theme.palette.onPrimaryContainer,
                    '&:hover': { bgcolor: theme.palette.primaryContainer, filter: 'brightness(0.95)', boxShadow: 'none' },
                  }}
                >
                  {forking ? 'Fork 中...' : 'Fork 会话'}
                </Button>
              )}

              {userTurnAnchors.length >= 2 && (
                <Tooltip title="快速跳转对话轮次">
                  <IconButton
                    size="small"
                    onClick={(e) => setQuickJumpAnchor(e.currentTarget)}
                    sx={{ borderRadius: 999, '&:hover': { bgcolor: theme.palette.surfaceContainerHigh } }}
                  >
                    <ListTree size={17} />
                  </IconButton>
                </Tooltip>
              )}

              {hasFileTree && (
                <Tooltip title={workspaceOpen ? '收起工作区' : '展开工作区'}>
                  <IconButton
                    size="small"
                    onClick={() => setWorkspaceOpen((v) => !v)}
                    sx={{
                      display: { xs: 'none', lg: 'inline-flex' },
                      borderRadius: 999,
                      '&:hover': { bgcolor: theme.palette.surfaceContainerHigh },
                    }}
                  >
                    {workspaceOpen ? <PanelRightClose size={17} /> : <PanelRight size={17} />}
                  </IconButton>
                </Tooltip>
              )}

              {isMobile && !isReadOnly && (
                <IconButton
                  size="small"
                  onClick={handleCreateNewSession}
                  sx={{
                    borderRadius: 999,
                    bgcolor: theme.palette.primaryContainer,
                    color: theme.palette.onPrimaryContainer,
                  }}
                >
                  <Plus size={17} />
                </IconButton>
              )}

              {!isReadOnly && (
                <Tooltip title="对话设置">
                  <span>
                    <IconButton
                      size="small"
                      onClick={() => setSettingsOpen(true)}
                      disabled={!currentSession}
                      sx={{ borderRadius: 999, '&:hover': { bgcolor: theme.palette.surfaceContainerHigh } }}
                    >
                      <Settings size={17} />
                    </IconButton>
                  </span>
                </Tooltip>
              )}
            </Stack>
          </Box>

          {/* Messages Scroll Area */}
          <Box
            ref={messageContainerRef}
            onScroll={handleScrollMessages}
            sx={{
              flex: 1,
              minHeight: 0,
              overflowY: 'auto',
              py: 3,
            }}
          >
            {sessionFetching ? (
              <Box
                sx={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 1.5,
                }}
              >
                <CircularProgress size={24} />
                <Typography variant="body2" color="text.secondary">
                  正在加载会话...
                </Typography>
              </Box>
            ) : sessionNotFound ? (
              <Box
                sx={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  px: 3,
                  textAlign: 'center',
                  gap: 1.5,
                }}
              >
                <Lock size={32} style={{ opacity: 0.4 }} />
                <Typography variant="h6" sx={{ fontWeight: 700 }}>
                  会话不存在或未公开
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  该分享链接无效，或会话已被设为私密。
                </Typography>
                <Button variant="contained" size="small" onClick={() => navigate('/models')} sx={{ borderRadius: 999 }}>
                  返回模型广场
                </Button>
              </Box>
            ) : !currentSession || currentSession.messages.length === 0 ? (
              <Box
                sx={{
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  px: 3,
                  textAlign: 'center',
                }}
              >
                <Box
                  sx={{
                    width: 56,
                    height: 56,
                    borderRadius: 4,
                    bgcolor: theme.palette.primaryContainer,
                    color: theme.palette.onPrimaryContainer,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    mb: 2,
                  }}
                >
                  <Sparkles size={26} />
                </Box>
                <Typography variant="h5" sx={{ fontWeight: 700, mb: 0.75 }}>
                  {user ? `你好，${user.username}` : 'Phantom Mock Chat'}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 460, mb: 3 }}>
                  选择模型并输入消息开始对话，支持深度思考、工具调用、代码工作区与后台持久生成。
                </Typography>
                <Stack direction="row" spacing={1} flexWrap="wrap" justifyContent="center" useFlexGap>
                  {[
                    '帮我写一个 React 响应式卡片组件',
                    '解释一下这段代码的优化空间',
                    '用 Python 写一个异步爬虫示例',
                  ].map((prompt) => (
                    <Chip
                      key={prompt}
                      label={prompt}
                      onClick={() => setInput(prompt)}
                      sx={{
                        cursor: 'pointer',
                        borderRadius: 999,
                        height: 36,
                        px: 0.75,
                        bgcolor: theme.palette.surfaceContainerLow,
                        border: `1px solid ${theme.palette.outlineVariant}`,
                        '&:hover': {
                          bgcolor: theme.palette.secondaryContainer,
                          color: theme.palette.onSecondaryContainer,
                          borderColor: 'transparent',
                        },
                      }}
                    />
                  ))}
                </Stack>
              </Box>
            ) : (
              <Box sx={{ maxWidth: 820, mx: 'auto', width: '100%' }}>
                {currentSession.messages.map((message, index) => {
                  const msgModelId = message.model || currentModelObj?.id;
                  const msgModelObj = models.find((m) => m.id === msgModelId);
                  return (
                    <Box key={`${message.timestamp}-${index}`} id={`chat-msg-${index}`}>
                      <MessageBubble
                        message={message}
                        fallbackModel={currentModelObj?.id}
                        fallbackIcon={msgModelObj?.icon}
                        contextLength={msgModelObj?.context_length ?? currentModelObj?.context_length}
                        isLoading={loading}
                        isLastMessage={index === currentSession.messages.length - 1}
                        isReadOnly={isReadOnly}
                        isPublicSession={Boolean(currentSession.isPublic)}
                        onCopy={() => handleCopyMessage(message.content)}
                        onDelete={() => handleDeleteMessage(index)}
                        onEdit={() => setEditMessageState({ index, content: message.content })}
                        onResend={() => handleResendMessage(message, index)}
                        onRegenerate={() => handleRegenerateAssistant(index)}
                        onFork={() => handleForkSession(index)}
                        onImagePreview={(url) => setImagePreviewUrl(url)}
                        onInfo={() => setMessageInfo(message)}
                      />
                    </Box>
                  );
                })}
              </Box>
            )}
          </Box>

          {/* MD3 Tonal Mini-FAB Jump to bottom */}
          {!isUserNearBottom && currentSession && currentSession.messages.length > 0 && (
            <Box sx={{ position: 'absolute', right: 24, bottom: 168, zIndex: 5 }}>
              <IconButton
                onClick={() => scrollToBottom('smooth')}
                sx={{
                  width: 40,
                  height: 40,
                  borderRadius: 3,
                  bgcolor: theme.palette.secondaryContainer,
                  color: theme.palette.onSecondaryContainer,
                  boxShadow: 2,
                  '&:hover': { bgcolor: theme.palette.secondaryContainer, filter: 'brightness(0.95)' },
                }}
              >
                <ArrowDown size={18} />
              </IconButton>
            </Box>
          )}

          {/* Context Warning */}
          {currentSession && (
            <Box sx={{ maxWidth: 820, width: '100%', mx: 'auto' }}>
              <ContextWarningBar
                messages={currentSession.messages}
                contextLength={currentModelObj?.context_length}
                onCompress={handleCompress}
                compressing={compressing}
              />
            </Box>
          )}

          {error && (
            <Box sx={{ maxWidth: 820, width: '100%', mx: 'auto', px: { xs: 1.5, sm: 2.5 }, mb: 1 }}>
              <Alert severity="error" onClose={() => setError('')} sx={{ borderRadius: 3 }}>
                {error}
              </Alert>
            </Box>
          )}

          {/* Composer or Read-Only Banner */}
          {isReadOnly ? (
            <Box sx={{ px: 3, pb: 2.5, maxWidth: 820, width: '100%', mx: 'auto' }}>
              <Alert
                severity="info"
                icon={<Lock size={18} />}
                sx={{ borderRadius: 3, alignItems: 'center' }}
                action={
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<GitFork size={14} />}
                    disabled={forking}
                    onClick={() => handleForkSession()}
                    sx={{ borderRadius: 999, boxShadow: 'none' }}
                  >
                    {forking ? '正在 Fork...' : 'Fork 会话'}
                  </Button>
                }
              >
                这是公开分享的只读会话，可点击右侧 Fork 一份到你的账号继续对话。
              </Alert>
            </Box>
          ) : (
            <ChatComposer
              input={input}
              onInputChange={setInput}
              files={files}
              onChooseFiles={handleChooseFiles}
              onRemoveFile={(id) => setFiles((prev) => prev.filter((f) => f.id !== id))}
              onSend={() => void sendMessage()}
              onAddToQueue={handleAddToQueue}
              onPause={handlePauseStream}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              loading={loading}
              isReadOnly={isReadOnly}
              queueLength={messageQueue.length}
              currentModelName={currentModelObj?.id || ''}
              currentModelIcon={currentModelObj?.icon}
              currentModelApiType={currentModelObj?.api_type}
              onOpenModelMenu={(anchor) => setModelAnchor(anchor)}
              currentApiType={currentSession?.apiType || 'openai-chat'}
              onOpenApiTypeMenu={(anchor) => setApiTypeAnchor(anchor)}
              stream={sessionParams.stream}
              onToggleStream={() => handleUpdateParams({ ...sessionParams, stream: !sessionParams.stream })}
              thinking={sessionParams.thinking}
              onToggleThinking={() => handleUpdateParams({ ...sessionParams, thinking: !sessionParams.thinking })}
              reasoningEffort={sessionParams.reasoningEffort}
              reasoningLabel={activeReasoningOption?.shortLabel}
              onOpenReasoningMenu={(anchor) => setReasoningAnchor(anchor)}
              enableBuiltinTools={sessionParams.enableBuiltinTools}
              onToggleBuiltinTools={() =>
                handleUpdateParams({
                  ...sessionParams,
                  enableBuiltinTools: !sessionParams.enableBuiltinTools,
                })
              }
            />
          )}
        </Box>

        {/* Workspace Panel */}
        {hasFileTree && workspaceOpen && currentSession && (
          <Box sx={{ display: { xs: 'none', lg: 'flex' }, flexShrink: 0, height: '100%' }}>
            <Box
              onMouseDown={handleWorkspaceResizeStart}
              sx={{
                width: 4,
                cursor: 'col-resize',
                bgcolor: theme.palette.outlineVariant,
                '&:hover': { bgcolor: theme.palette.primary.main },
                transition: 'background-color 0.15s',
              }}
            />
            <Box sx={{ width: workspaceWidth, height: '100%', overflow: 'hidden' }}>
              <WorkspacePanel
                fileTree={(currentSession as any).fileTree || []}
                sessionId={currentSession.id}
                onFileTreeChange={(newTree) => {
                  setSessions((prev) =>
                    prev.map((s) => (s.id === currentSession.id ? { ...s, fileTree: newTree } : s))
                  );
                }}
              />
            </Box>
          </Box>
        )}
      </Box>

      {/* Mobile Session Drawer */}
      <Drawer
        anchor="left"
        open={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        PaperProps={{ sx: { width: '82%', maxWidth: 300 } }}
      >
        <ChatSidebar
          sessions={sessions as ChatSession[]}
          currentSessionId={currentSessionId}
          onSelectSession={(id) => {
            setCurrentSessionId(id);
            navigate(`/chat/session/${id}`, { replace: true });
            setMobileDrawerOpen(false);
          }}
          onCreateSession={handleCreateNewSession}
          onDeleteSession={handleDeleteSession}
          onOpenMenu={(id, anchor) => {
            setSelectedSessionId(id);
            setMenuAnchor(anchor);
          }}
          onOpenSettings={() => {
            setMobileDrawerOpen(false);
            setSettingsOpen(true);
          }}
          settingsDisabled={!currentSession || isReadOnly}
        />
      </Drawer>

      {/* Conversation Quick Jump Menu (RikkaHub style) */}
      <Menu
        anchorEl={quickJumpAnchor}
        open={Boolean(quickJumpAnchor)}
        onClose={() => setQuickJumpAnchor(null)}
        PaperProps={{ sx: { maxHeight: 360, width: 280, borderRadius: 3 } }}
      >
        <Typography variant="caption" sx={{ px: 2, py: 0.75, display: 'block', color: 'text.secondary', fontWeight: 600 }}>
          对话目录（{userTurnAnchors.length} 轮）
        </Typography>
        <Divider />
        {userTurnAnchors.map((item, n) => (
          <MenuItem
            key={item.idx}
            onClick={() => {
              setQuickJumpAnchor(null);
              const el = document.getElementById(`chat-msg-${item.idx}`);
              el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}
            sx={{ py: 0.85, gap: 1 }}
          >
            <Typography variant="caption" color="primary" sx={{ fontWeight: 700, minWidth: 20 }}>
              #{n + 1}
            </Typography>
            <Typography variant="body2" noWrap sx={{ fontSize: '0.8rem', flex: 1 }}>
              {item.text.slice(0, 60)}
            </Typography>
          </MenuItem>
        ))}
      </Menu>

      {/* Model Selector Menu */}
      <Menu
        anchorEl={modelAnchor}
        open={Boolean(modelAnchor)}
        onClose={() => setModelAnchor(null)}
        PaperProps={{ sx: { maxHeight: 380, minWidth: 260, borderRadius: 3 } }}
      >
        {models.map((m) => (
          <MenuItem
            key={m.id}
            selected={m.id === currentSession?.model}
            onClick={() => {
              if (currentSession) {
                updateSession(currentSession.id, { model: m.id });
              }
              setModelAnchor(null);
            }}
            sx={{ gap: 1.25, py: 0.85 }}
          >
            <ModelIcon modelId={m.id} icon={m.icon} apiType={m.api_type} size={22} />
            <Stack sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="body2" noWrap sx={{ fontWeight: 600, fontSize: '0.82rem' }}>
                {m.id}
              </Typography>
              {m.description && (
                <Typography variant="caption" color="text.secondary" noWrap>
                  {m.description}
                </Typography>
              )}
            </Stack>
          </MenuItem>
        ))}
      </Menu>

      {/* Endpoint Format Selector Menu */}
      <Menu
        anchorEl={apiTypeAnchor}
        open={Boolean(apiTypeAnchor)}
        onClose={() => setApiTypeAnchor(null)}
        PaperProps={{ sx: { minWidth: 220, borderRadius: 3 } }}
      >
        {API_TYPES.map((ep) => (
          <MenuItem
            key={ep.value}
            selected={ep.value === (currentSession?.apiType || 'openai-chat')}
            onClick={() => {
              if (currentSession) {
                updateSession(currentSession.id, { apiType: ep.value });
              }
              setApiTypeAnchor(null);
            }}
          >
            <Typography variant="body2" sx={{ fontWeight: 500, fontSize: '0.82rem' }}>
              {ep.label}
            </Typography>
          </MenuItem>
        ))}
      </Menu>

      {/* Model-Specific Reasoning Effort Selector Menu */}
      <Menu
        anchorEl={reasoningAnchor}
        open={Boolean(reasoningAnchor)}
        onClose={() => setReasoningAnchor(null)}
        PaperProps={{ sx: { minWidth: 210, borderRadius: '12px' } }}
      >
        <Typography
          variant="caption"
          sx={{ px: 2, py: 0.75, display: 'block', color: 'text.secondary', fontWeight: 600 }}
        >
          {reasoningProfile.title}
        </Typography>
        <Divider />
        {reasoningProfile.options.map((opt) => (
          <MenuItem
            key={opt.value}
            selected={opt.value === sessionParams.reasoningEffort}
            onClick={() => {
              handleUpdateParams({
                ...sessionParams,
                reasoningEffort: opt.value,
              });
              setReasoningAnchor(null);
            }}
          >
            <Typography variant="body2" sx={{ fontWeight: 500, fontSize: '0.82rem' }}>
              {opt.label}
            </Typography>
          </MenuItem>
        ))}
      </Menu>

      {/* Session Context Menu */}
      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
        <MenuItem
          onClick={() => {
            const target = sessions.find((s) => s.id === selectedSessionId);
            setRenameTitle(target?.title || '');
            setRenameDialogOpen(true);
            setMenuAnchor(null);
          }}
        >
          <Edit3 size={15} style={{ marginRight: 8 }} />
          重命名
        </MenuItem>
        <MenuItem
          onClick={async () => {
            if (selectedSessionId) {
              const target = sessions.find((s) => s.id === selectedSessionId);
              const nextPub = !target?.isPublic;
              await updateSession(selectedSessionId, { isPublic: nextPub });
              if (nextPub) {
                try {
                  await copyToClipboard(`${window.location.origin}/chat/session/${selectedSessionId}`);
                  showToast('会话已公开，分享链接已复制');
                } catch {
                  showToast('会话已公开');
                }
              } else {
                showToast('会话已设为私密');
              }
            }
            setMenuAnchor(null);
          }}
        >
          <Globe2 size={15} style={{ marginRight: 8 }} />
          切换公开状态
        </MenuItem>
        <Divider />
        <MenuItem
          sx={{ color: 'error.main' }}
          onClick={() => {
            if (selectedSessionId) handleDeleteSession(selectedSessionId);
            setMenuAnchor(null);
          }}
        >
          <Trash2 size={15} style={{ marginRight: 8 }} />
          删除会话
        </MenuItem>
      </Menu>

      {/* Session Settings Dialog */}
      <ChatSettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        params={sessionParams}
        onChange={handleUpdateParams}
        reasoningProfile={reasoningProfile}
      />

      {/* Rename Session Dialog */}
      <Dialog open={renameDialogOpen} onClose={() => setRenameDialogOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 600 }}>重命名会话</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            autoFocus
            value={renameTitle}
            onChange={(e) => setRenameTitle(e.target.value)}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setRenameDialogOpen(false)}>取消</Button>
          <Button
            variant="contained"
            onClick={async () => {
              if (selectedSessionId && renameTitle.trim()) {
                await updateSession(selectedSessionId, { title: renameTitle.trim() });
              }
              setRenameDialogOpen(false);
            }}
          >
            保存
          </Button>
        </DialogActions>
      </Dialog>

      {/* Edit Message Dialog */}
      <Dialog
        open={Boolean(editMessageState)}
        onClose={() => setEditMessageState(null)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ fontWeight: 600 }}>编辑消息并回滚继续</DialogTitle>
        <DialogContent>
          <TextField
            fullWidth
            multiline
            minRows={4}
            maxRows={12}
            value={editMessageState?.content || ''}
            onChange={(e) =>
              setEditMessageState((prev) => (prev ? { ...prev, content: e.target.value } : null))
            }
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setEditMessageState(null)}>取消</Button>
          <Button variant="contained" onClick={handleSaveEditedMessage}>
            保存并继续
          </Button>
        </DialogActions>
      </Dialog>

      {/* Message Telemetry Info Dialog (Server-Side Metrics) */}
      <Dialog open={Boolean(messageInfo)} onClose={() => setMessageInfo(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 600 }}>消息详情（服务端指标）</DialogTitle>
        <DialogContent>
          {messageInfo && (
            <Stack spacing={1} sx={{ mt: 1 }}>
              <Typography variant="body2">模型: {messageInfo.model || '-'}</Typography>
              {messageInfo.apiType && <Typography variant="body2">端点: {messageInfo.apiType}</Typography>}
              <Typography variant="body2">时间: {new Date(messageInfo.timestamp).toLocaleString()}</Typography>
              {(messageInfo.avgTokensPerSecond ?? messageInfo.tokensPerSecond) !== undefined && (
                <Typography variant="body2">
                  平均速率: {(messageInfo.avgTokensPerSecond ?? messageInfo.tokensPerSecond)!.toFixed(1)} tok/s
                </Typography>
              )}
              {messageInfo.ttftMs !== undefined && (
                <Typography variant="body2">首字延迟 (TTFT): {(messageInfo.ttftMs / 1000).toFixed(2)}s</Typography>
              )}
              {messageInfo.thinkingDurationMs !== undefined && (
                <Typography variant="body2">思考耗时: {(messageInfo.thinkingDurationMs / 1000).toFixed(1)}s</Typography>
              )}
              {messageInfo.durationMs !== undefined && (
                <Typography variant="body2">总耗时: {(messageInfo.durationMs / 1000).toFixed(2)}s</Typography>
              )}
              {messageInfo.usage && (
                <>
                  <Divider sx={{ my: 0.5 }} />
                  <Typography variant="body2">Prompt Tokens: {messageInfo.usage.prompt_tokens}</Typography>
                  <Typography variant="body2">Completion Tokens: {messageInfo.usage.completion_tokens}</Typography>
                  <Typography variant="body2">Total Tokens: {messageInfo.usage.total_tokens}</Typography>
                </>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMessageInfo(null)}>关闭</Button>
        </DialogActions>
      </Dialog>

      {/* Image Preview Dialog */}
      <Dialog open={Boolean(imagePreviewUrl)} onClose={() => setImagePreviewUrl(null)} maxWidth="md">
        {imagePreviewUrl && (
          <Box
            component="img"
            src={imagePreviewUrl}
            alt="Preview"
            sx={{ maxWidth: '100%', maxHeight: '85vh', display: 'block' }}
          />
        )}
      </Dialog>

      <Snackbar
        open={snackbar.open}
        autoHideDuration={2400}
        onClose={() => setSnackbar({ open: false, message: '' })}
        message={snackbar.message}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </>
  );
}
