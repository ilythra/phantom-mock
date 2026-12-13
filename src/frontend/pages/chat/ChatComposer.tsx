import { useRef } from 'react';
import {
  Box,
  TextField,
  IconButton,
  Button,
  Chip,
  Stack,
  Tooltip,
  Typography,
  CircularProgress,
  useTheme,
} from '@mui/material';
import {
  ArrowUp,
  Paperclip,
  X,
  Square,
  Brain,
  Zap,
  Wrench,
  ChevronDown,
  Plus,
} from 'lucide-react';
import { ModelIcon } from '../../components/ModelIcon';
import { API_TYPES, type ApiType, type UploadedFile } from './types';

interface ChatComposerProps {
  input: string;
  onInputChange: (val: string) => void;
  files: UploadedFile[];
  onChooseFiles: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRemoveFile: (id: string) => void;
  onSend: () => void;
  onAddToQueue: () => void;
  onPause: () => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  onPaste: (e: React.ClipboardEvent) => void;
  loading: boolean;
  isReadOnly: boolean;
  queueLength: number;
  currentModelName: string;
  currentModelIcon?: string;
  currentModelApiType?: string;
  onOpenModelMenu: (anchor: HTMLElement) => void;
  currentApiType: ApiType;
  onOpenApiTypeMenu: (anchor: HTMLElement) => void;
  stream: boolean;
  onToggleStream: () => void;
  thinking: boolean;
  onToggleThinking: () => void;
  reasoningEffort: string;
  reasoningLabel?: string;
  onOpenReasoningMenu: (anchor: HTMLElement) => void;
  enableBuiltinTools: boolean;
  onToggleBuiltinTools: () => void;
}

export function ChatComposer({
  input,
  onInputChange,
  files,
  onChooseFiles,
  onRemoveFile,
  onSend,
  onAddToQueue,
  onPause,
  onKeyDown,
  onPaste,
  loading,
  isReadOnly,
  queueLength,
  currentModelName,
  currentModelIcon,
  currentModelApiType,
  onOpenModelMenu,
  currentApiType,
  onOpenApiTypeMenu,
  stream,
  onToggleStream,
  thinking,
  onToggleThinking,
  reasoningEffort,
  reasoningLabel,
  onOpenReasoningMenu,
  enableBuiltinTools,
  onToggleBuiltinTools,
}: ChatComposerProps) {
  const theme = useTheme();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canSend = (input.trim().length > 0 || files.length > 0) && !isReadOnly;

  const isDark = theme.palette.mode === 'dark';

  return (
    <Box
      sx={{
        px: { xs: 1.5, sm: 3 },
        pb: { xs: 1.5, sm: 2 },
        pt: 0.75,
        maxWidth: 780,
        width: '100%',
        mx: 'auto',
      }}
    >
      {files.length > 0 && (
        <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
          {files.map((file) => (
            <Chip
              key={file.id}
              size="small"
              icon={file.loading ? <CircularProgress size={11} /> : <Paperclip size={12} />}
              label={file.loading ? `${file.name} (${file.progress || 0}%)` : file.name}
              onDelete={() => onRemoveFile(file.id)}
              deleteIcon={<X size={13} />}
              sx={{
                bgcolor: isDark ? '#1a1d24' : theme.palette.surfaceContainerHigh,
                border: `1px solid ${isDark ? '#2a2f3a' : theme.palette.outlineVariant}`,
              }}
            />
          ))}
        </Stack>
      )}

      {/* Antigravity-style Sleek Composer */}
      <Box
        sx={{
          borderRadius: '14px',
          bgcolor: isDark ? '#161920' : theme.palette.surfaceContainerLow,
          border: `1px solid ${isDark ? '#282c36' : theme.palette.outlineVariant}`,
          px: 1.75,
          py: 1.15,
          transition: 'border-color 0.15s',
          '&:focus-within': {
            borderColor: isDark ? '#3e4556' : theme.palette.primary.main,
          },
        }}
      >
        <TextField
          fullWidth
          multiline
          maxRows={8}
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          disabled={isReadOnly}
          placeholder={
            isReadOnly
              ? '此公开会话为只读模式'
              : 'Ask anything, @ to mention, / for workflows'
          }
          variant="standard"
          InputProps={{
            disableUnderline: true,
            sx: {
              py: 0.25,
              fontSize: '0.875rem',
              lineHeight: 1.55,
            },
          }}
        />

        {/* Compact Bottom Toolbar: [+] [ModelIcon + ModelName v] ... [Stream/Think/Tools] [Send Circle] */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
            mt: 0.75,
          }}
        >
          {/* Left: Attach + Model Icon + Name */}
          <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={onChooseFiles}
            />
            <Tooltip title="上传图片或代码文件">
              <span>
                <IconButton
                  size="small"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isReadOnly}
                  sx={{ p: 0.5, color: 'text.secondary' }}
                >
                  <Plus size={16} />
                </IconButton>
              </span>
            </Tooltip>

            <Button
              size="small"
              variant="text"
              onClick={(e) => onOpenModelMenu(e.currentTarget)}
              disabled={isReadOnly}
              sx={{
                px: 1,
                py: 0.35,
                minHeight: 28,
                gap: 0.75,
                color: 'text.primary',
                maxWidth: { xs: 160, sm: 240 },
                '&:hover': { bgcolor: theme.palette.surfaceContainerHigh },
              }}
            >
              <ModelIcon modelId={currentModelName} icon={currentModelIcon} apiType={currentModelApiType} size={16} />
              <Typography variant="caption" noWrap sx={{ fontWeight: 500, fontSize: '0.78rem' }}>
                {currentModelName || '选择模型'}
              </Typography>
              <ChevronDown size={13} style={{ opacity: 0.6, flexShrink: 0 }} />
            </Button>

            <Tooltip title="切换请求端点格式">
              <Button
                size="small"
                variant="outlined"
                onClick={(e) => onOpenApiTypeMenu(e.currentTarget)}
                disabled={isReadOnly}
                sx={{
                  px: 1,
                  py: 0.25,
                  minHeight: 24,
                  fontSize: '0.72rem',
                  color: 'text.secondary',
                }}
              >
                {API_TYPES.find((a) => a.value === currentApiType)?.label || currentApiType}
                <ChevronDown size={12} style={{ marginLeft: 4, opacity: 0.6 }} />
              </Button>
            </Tooltip>
          </Stack>

          {/* Right: Mode toggles + Circular Send/Stop */}
          <Stack direction="row" spacing={0.5} alignItems="center">
            {queueLength > 0 && (
              <Chip
                size="small"
                color="info"
                label={`队列: ${queueLength}`}
                sx={{ height: 22, fontSize: '0.7rem' }}
              />
            )}

            <Tooltip title={stream ? '流式输出：开' : '流式输出：关'}>
              <IconButton
                size="small"
                onClick={onToggleStream}
                disabled={isReadOnly}
                sx={{
                  p: 0.55,
                  color: stream ? theme.palette.primary.main : 'text.disabled',
                  bgcolor: stream ? `${theme.palette.primary.main}18` : 'transparent',
                }}
              >
                <Zap size={14} />
              </IconButton>
            </Tooltip>

            <Tooltip title={thinking ? '深度思考：开' : '深度思考：关'}>
              <IconButton
                size="small"
                onClick={onToggleThinking}
                disabled={isReadOnly}
                sx={{
                  p: 0.55,
                  color: thinking ? theme.palette.primary.main : 'text.disabled',
                  bgcolor: thinking ? `${theme.palette.primary.main}18` : 'transparent',
                }}
              >
                <Brain size={14} />
              </IconButton>
            </Tooltip>

            {thinking && (
              <Tooltip title="选择思考档位">
                <Button
                  size="small"
                  variant="text"
                  onClick={(e) => onOpenReasoningMenu(e.currentTarget)}
                  disabled={isReadOnly}
                  sx={{
                    px: 0.75,
                    py: 0.2,
                    minWidth: 0,
                    minHeight: 24,
                    fontSize: '0.72rem',
                    color: theme.palette.primary.main,
                    textTransform: 'capitalize',
                  }}
                >
                  {reasoningLabel || reasoningEffort}
                  <ChevronDown size={11} style={{ marginLeft: 2 }} />
                </Button>
              </Tooltip>
            )}

            <Tooltip title={enableBuiltinTools ? '工作区工具：开' : '工作区工具：关'}>
              <IconButton
                size="small"
                onClick={onToggleBuiltinTools}
                disabled={isReadOnly}
                sx={{
                  p: 0.55,
                  color: enableBuiltinTools ? theme.palette.primary.main : 'text.disabled',
                  bgcolor: enableBuiltinTools ? `${theme.palette.primary.main}18` : 'transparent',
                }}
              >
                <Wrench size={14} />
              </IconButton>
            </Tooltip>

            {loading ? (
              <>
                {canSend && (
                  <Tooltip title="加入发送队列">
                    <IconButton size="small" onClick={onAddToQueue} sx={{ p: 0.5 }}>
                      <Plus size={15} />
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip title="停止生成">
                  <IconButton
                    size="small"
                    onClick={onPause}
                    sx={{
                      width: 30,
                      height: 30,
                      borderRadius: '50%',
                      bgcolor: theme.palette.error.main,
                      color: theme.palette.error.contrastText,
                      '&:hover': { bgcolor: theme.palette.error.dark },
                    }}
                  >
                    <Square size={12} fill="currentColor" />
                  </IconButton>
                </Tooltip>
              </>
            ) : (
              <IconButton
                size="small"
                onClick={onSend}
                disabled={!canSend}
                sx={{
                  width: 30,
                  height: 30,
                  borderRadius: '50%',
                  bgcolor: canSend ? theme.palette.primary.main : theme.palette.surfaceContainerHigh,
                  color: canSend ? theme.palette.primary.contrastText : theme.palette.text.disabled,
                  '&:hover': {
                    bgcolor: canSend ? theme.palette.primary.dark : theme.palette.surfaceContainerHigh,
                  },
                }}
              >
                <ArrowUp size={16} />
              </IconButton>
            )}
          </Stack>
        </Box>
      </Box>
    </Box>
  );
}
