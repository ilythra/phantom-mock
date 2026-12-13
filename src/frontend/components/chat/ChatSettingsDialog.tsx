import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Stack,
  TextField,
  Slider,
  Typography,
  Switch,
  FormControlLabel,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Box,
} from '@mui/material';

import type { ModelReasoningProfile } from '../../pages/chat/types';

export interface ChatSessionParams {
  systemPrompt: string;
  temperature: number;
  topP: number;
  maxTokens: number;
  stream: boolean;
  thinking: boolean;
  reasoningEffort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  enableBuiltinTools: boolean;
}

interface ChatSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  params: ChatSessionParams;
  onChange: (next: ChatSessionParams) => void;
  reasoningProfile?: ModelReasoningProfile;
}

export function ChatSettingsDialog({ open, onClose, params, onChange, reasoningProfile }: ChatSettingsDialogProps) {
  const update = <K extends keyof ChatSessionParams>(key: K, value: ChatSessionParams[K]) => {
    onChange({ ...params, [key]: value });
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>对话参数与自定义设置</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2.5} sx={{ pt: 0.5 }}>
          <TextField
            label="System Prompt（系统提示词）"
            multiline
            minRows={3}
            maxRows={6}
            fullWidth
            value={params.systemPrompt}
            onChange={(e) => update('systemPrompt', e.target.value)}
            placeholder="例如：你是一个严谨的全栈架构师，请用简洁中文回答..."
          />

          <Box>
            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" fontWeight={600}>Temperature（随机性）</Typography>
              <Typography variant="body2" color="primary.main" fontWeight={700}>{params.temperature.toFixed(2)}</Typography>
            </Stack>
            <Slider
              value={params.temperature}
              min={0}
              max={2}
              step={0.05}
              onChange={(_, v) => update('temperature', v as number)}
            />
          </Box>

          <Box>
            <Stack direction="row" justifyContent="space-between">
              <Typography variant="body2" fontWeight={600}>Top P（核采样）</Typography>
              <Typography variant="body2" color="primary.main" fontWeight={700}>{params.topP.toFixed(2)}</Typography>
            </Stack>
            <Slider
              value={params.topP}
              min={0.05}
              max={1}
              step={0.05}
              onChange={(_, v) => update('topP', v as number)}
            />
          </Box>

          <TextField
            label="Max Output Tokens"
            type="number"
            size="small"
            fullWidth
            value={params.maxTokens}
            onChange={(e) => {
              const v = Number(e.target.value);
              update('maxTokens', Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
            }}
            inputProps={{ min: 0, max: 1048576, step: 256 }}
            helperText="0 表示不限制最大输出长度"
          />

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <FormControlLabel
              control={<Switch checked={params.stream} onChange={(e) => update('stream', e.target.checked)} />}
              label="流式输出 (SSE)"
            />
            <FormControlLabel
              control={<Switch checked={params.thinking} onChange={(e) => update('thinking', e.target.checked)} />}
              label="思考模式 (Thinking)"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={params.enableBuiltinTools}
                  onChange={(e) => update('enableBuiltinTools', e.target.checked)}
                />
              }
              label="启用内置工具 / Coding"
            />
          </Stack>

          {params.thinking && (
            <FormControl fullWidth size="small">
              <InputLabel>{reasoningProfile?.title || '推理强度 (Reasoning Effort)'}</InputLabel>
              <Select
                label={reasoningProfile?.title || '推理强度 (Reasoning Effort)'}
                value={params.reasoningEffort}
                onChange={(e) => update('reasoningEffort', e.target.value as ChatSessionParams['reasoningEffort'])}
              >
                {(reasoningProfile?.options || [
                  { value: 'low', label: 'Low（快速）' },
                  { value: 'medium', label: 'Medium（均衡）' },
                  { value: 'high', label: 'High（深度）' },
                ]).map((opt) => (
                  <MenuItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} variant="contained">完成</Button>
      </DialogActions>
    </Dialog>
  );
}
