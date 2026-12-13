import { Router, Request, Response } from 'express';
import type { Router as RouterType } from 'express';
import { getSettings, updateSettings, getServerConfig, updateServerConfig } from '../../storage.js';
import { adminMiddleware } from '../../middleware.js';
import { sendTestEmail } from '../../email.js';

const router: RouterType = Router();

// GET /api/settings/public - 获取非敏感公开系统配置（无需管理员权限）
router.get('/public', async (_req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    res.json({
      supportEmail: settings.supportEmail || 'support@example.com',
      siteName: (settings as any).siteName || 'Phantom Mock',
    });
  } catch {
    res.status(500).json({ error: 'Failed to get public settings' });
  }
});

// GET /api/settings - 获取系统设置
router.get('/', adminMiddleware, async (req: Request, res: Response) => {
  try {
    const settings = await getSettings();
    const serverConfig = await getServerConfig();
    res.json({ ...settings, port: serverConfig.port });
  } catch (e) {
    res.status(500).json({ error: 'Failed to get settings' });
  }
});

// PUT /api/settings - 更新系统设置
router.put('/', adminMiddleware, async (req: Request, res: Response) => {
  try {
    const { port, ...settings } = req.body;

    // 更新设置
    await updateSettings(settings);

    // 如果包含端口配置，也更新服务器配置
    if (port !== undefined) {
      await updateServerConfig({ port });
    }

    const finalSettings = await getSettings();
    res.json({ success: true, settings: { ...finalSettings, port } });
  } catch (e) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// POST /api/settings/test-email - 测试 Resend 邮件发送
router.post('/test-email', adminMiddleware, async (req: Request, res: Response) => {
  const to = String(req.body?.to || '').trim();
  if (!to) {
    return res.status(400).json({ success: false, error: '请填写收件人邮箱' });
  }
  const result = await sendTestEmail(to);
  if (!result.success) {
    return res.status(400).json(result);
  }
  res.json({ success: true });
});

export default router;
