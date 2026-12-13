import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Box,
  Card,
  CardContent,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Chip,
  Alert,
  Button,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  CircularProgress,
  Tab,
  Tabs,
  Stack,
  useTheme,
  useMediaQuery,
} from '@mui/material';
import { Wallet, CreditCard, Gift, Receipt, FileText, Info } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { LoadingSpinner } from '../components/LoadingSpinner';
import { PageHeader } from '../components/ui/PageHeader';
import { StatCard } from '../components/ui/StatCard';
import { useErrorHandler } from '../utils/errorHandler';
import axios from 'axios';
import type { Invoice } from '../../types.js';
import { formatCurrency } from '../utils/currency';

interface BillingInfo {
  balance: number;
  invoices: Invoice[];
}

interface PaymentOrder {
  id: string;
  outTradeNo: string;
  tradeNo?: string;
  money: number;
  type: string;
  status: 'pending' | 'paid' | 'failed' | 'expired' | 'closed';
  moduleName: string;
  remark?: string;
  createdAt: number;
  paidAt?: number;
}

interface PaymentOrdersResponse {
  orders: PaymentOrder[];
  total: number;
}

export function UserBillingPage() {
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const { user, token } = useAuth();
  const { t } = useTranslation();
  const { handleError } = useErrorHandler();

  const [billingInfo, setBillingInfo] = useState<BillingInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [redeemDialogOpen, setRedeemDialogOpen] = useState(false);
  const [redeemCode, setRedeemCode] = useState('');
  const [redeemLoading, setRedeemLoading] = useState(false);
  const [redeemError, setRedeemError] = useState('');
  const [redeemSuccess, setRedeemSuccess] = useState('');
  const [chargeDialogOpen, setChargeDialogOpen] = useState(false);
  const [chargeAmount, setChargeAmount] = useState('');
  const [chargeType, setChargeType] = useState('alipay');
  const [chargeLoading, setChargeLoading] = useState(false);

  const [paymentOrders, setPaymentOrders] = useState<PaymentOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [activeTab, setActiveTab] = useState(0);
  const [systemSettings, setSystemSettings] = useState<{ supportEmail?: string }>({});

  useEffect(() => {
    if (!user || !token) {
      navigate('/login');
      return;
    }

    fetchBillingInfo();
    fetchPaymentOrders();
    fetchSettings();
  }, [user, token, navigate]);

  const fetchSettings = async () => {
    try {
      const response = await axios.get('/api/settings/public');
      setSystemSettings({
        supportEmail: response.data.supportEmail || 'support@example.com',
      });
    } catch {
      // ignore non-critical public settings failure
    }
  };

  const fetchBillingInfo = async () => {
    try {
      const response = await axios.get('/api/user/billing', {
        headers: { Authorization: `Bearer ${token}` },
      });
      setBillingInfo(response.data);
    } catch (err: any) {
      const errorMessage = handleError(err, false);
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const fetchPaymentOrders = async () => {
    setOrdersLoading(true);
    try {
      const response = await axios.get<PaymentOrdersResponse>('/api/payment/orders', {
        headers: { Authorization: `Bearer ${token}` },
      });
      setPaymentOrders(response.data.orders);
    } catch (err: any) {
      console.error('Failed to load payment orders:', handleError(err, false));
    } finally {
      setOrdersLoading(false);
    }
  };

  const handleRedeemCode = async () => {
    if (!redeemCode.trim()) {
      setRedeemError(t('billing.redeem.validation.requiredCode', 'Please enter a redemption code'));
      return;
    }

    setRedeemLoading(true);
    setRedeemError('');
    setRedeemSuccess('');

    try {
      const response = await axios.post(
        '/api/payment/redeem',
        { code: redeemCode },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      setRedeemSuccess(
        t('billing.redeem.successAdded', 'Successfully redeemed! Added {{amount}}', {
          amount: formatCurrency(response.data.amount),
        })
      );
      setRedeemCode('');
      fetchBillingInfo();
      setTimeout(() => setRedeemDialogOpen(false), 1500);
    } catch (err: any) {
      const errorMessage = handleError(err, false);
      setRedeemError(errorMessage);
    } finally {
      setRedeemLoading(false);
    }
  };

  const handleCharge = async () => {
    if (!chargeAmount || parseFloat(chargeAmount) <= 0) {
      return;
    }

    setChargeLoading(true);

    try {
      const response = await axios.post(
        '/api/payment/create',
        {
          type: chargeType,
          name: t('billing.charge.orderName', 'Charge {{amount}}', { amount: chargeAmount }),
          money: parseFloat(chargeAmount),
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );

      if (response.data.payUrl) {
        window.location.href = response.data.payUrl;
      } else if (response.data.qrCode) {
        alert(t('billing.charge.scanQrCode', 'Please scan the QR code to complete payment'));
      }
    } catch (err: any) {
      const errorMessage = handleError(err, false);
      alert(errorMessage);
    } finally {
      setChargeLoading(false);
    }
  };

  const getStatusColor = (status: string): 'success' | 'warning' | 'error' | 'default' => {
    switch (status) {
      case 'paid':
        return 'success';
      case 'pending':
        return 'warning';
      case 'failed':
      case 'expired':
      case 'closed':
      case 'overdue':
        return 'error';
      default:
        return 'default';
    }
  };

  const getStatusLabel = (status: string): string => {
    switch (status) {
      case 'paid':
        return t('billing.statuses.paid', 'Paid');
      case 'pending':
        return t('billing.statuses.pending', 'Pending');
      case 'failed':
        return t('billing.statuses.failed', 'Failed');
      case 'expired':
        return t('billing.statuses.expired', 'Expired');
      case 'closed':
        return t('billing.statuses.closed', 'Closed');
      case 'overdue':
        return t('billing.statuses.overdue', 'Overdue');
      default:
        return status;
    }
  };

  const getPaymentTypeLabel = (type: string): string => {
    switch (type) {
      case 'alipay':
        return t('billing.paymentTypes.alipay', 'Alipay');
      case 'wxpay':
        return t('billing.paymentTypes.wxpay', 'WeChat Pay');
      default:
        return type.toUpperCase();
    }
  };

  if (loading) {
    return <LoadingSpinner />;
  }

  return (
    <Box>
      <PageHeader
        title={t('billing.title')}
        subtitle={t('billing.description')}
        actions={
          <Stack direction="row" spacing={1.5} flexWrap="wrap" useFlexGap>
            <Button
              variant="outlined"
              startIcon={<Gift size={18} />}
              onClick={() => setRedeemDialogOpen(true)}
            >
              {t('billing.redeem.button', 'Redeem Code')}
            </Button>
            <Button
              variant="contained"
              startIcon={<CreditCard size={18} />}
              onClick={() => setChargeDialogOpen(true)}
            >
              {t('billing.charge.button', 'Charge Balance')}
            </Button>
          </Stack>
        }
      />

      {error && (
        <Alert severity="error" sx={{ mb: 3, borderRadius: 3 }}>
          {error}
        </Alert>
      )}

      {/* Stat Cards */}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' },
          gap: 2,
          mb: 3,
        }}
      >
        <StatCard
          label={t('billing.currentBalance')}
          value={formatCurrency(billingInfo?.balance || 0, 2)}
          subtext={t('billing.availableForUsage')}
          icon={<Wallet size={20} />}
        />
        <StatCard
          label={t('billing.paymentOrders', 'Payment Orders')}
          value={paymentOrders.length}
          subtext={`${paymentOrders.filter((o) => o.status === 'paid').length} ${t('billing.statuses.paid', 'Paid')}`}
          icon={<Receipt size={20} />}
        />
        <StatCard
          label={t('billing.invoices')}
          value={billingInfo?.invoices.length || 0}
          subtext={t('billing.billingInformation')}
          icon={<FileText size={20} />}
        />
      </Box>

      {/* Tabs */}
      <Box sx={{ borderBottom: 1, borderColor: 'outlineVariant', mb: 3 }}>
        <Tabs value={activeTab} onChange={(_, newValue) => setActiveTab(newValue)}>
          <Tab label={t('billing.paymentOrders', 'Payment Orders')} />
          <Tab label={t('billing.invoices')} />
        </Tabs>
      </Box>

      {/* Payment Orders Tab */}
      {activeTab === 0 && (
        <Card
          sx={{
            backgroundColor: theme.palette.surfaceContainerLow,
            borderColor: theme.palette.outlineVariant,
          }}
        >
          <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
            <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
              {t('billing.paymentOrders', 'Payment Orders')}
            </Typography>
            {ordersLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 5 }}>
                <CircularProgress />
              </Box>
            ) : paymentOrders.length > 0 ? (
              isMobile ? (
                <Stack spacing={1.5}>
                  {paymentOrders.map((order) => (
                    <Box
                      key={order.id}
                      sx={{
                        p: 2,
                        borderRadius: 3,
                        backgroundColor: theme.palette.surfaceContainer,
                        border: `1px solid ${theme.palette.outlineVariant}`,
                      }}
                    >
                      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                        <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                          {formatCurrency(order.money)}
                        </Typography>
                        <Chip
                          label={getStatusLabel(order.status)}
                          color={getStatusColor(order.status)}
                          size="small"
                        />
                      </Stack>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.75 }}>
                        <Typography variant="caption" sx={{ fontFamily: 'monospace', color: 'text.secondary' }}>
                          {order.outTradeNo.substring(0, 18)}...
                        </Typography>
                        <Chip label={getPaymentTypeLabel(order.type)} size="small" variant="outlined" />
                      </Stack>
                      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                        {new Date(order.createdAt).toLocaleString()}
                      </Typography>
                    </Box>
                  ))}
                </Stack>
              ) : (
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t('billing.orders.orderNo', 'Order No.')}</TableCell>
                        <TableCell>{t('billing.orders.type', 'Type')}</TableCell>
                        <TableCell align="right">{t('billing.orders.amount', 'Amount')}</TableCell>
                        <TableCell>{t('billing.orders.status', 'Status')}</TableCell>
                        <TableCell>{t('billing.orders.createdAt', 'Created')}</TableCell>
                        <TableCell>{t('billing.orders.paidAt', 'Paid At')}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {paymentOrders.map((order) => (
                        <TableRow key={order.id} hover>
                          <TableCell sx={{ fontFamily: 'monospace', fontSize: '0.825rem' }}>
                            {order.outTradeNo.substring(0, 18)}...
                          </TableCell>
                          <TableCell>
                            <Chip label={getPaymentTypeLabel(order.type)} size="small" variant="outlined" />
                          </TableCell>
                          <TableCell align="right" sx={{ fontWeight: 600 }}>
                            {formatCurrency(order.money)}
                          </TableCell>
                          <TableCell>
                            <Chip
                              label={getStatusLabel(order.status)}
                              color={getStatusColor(order.status)}
                              size="small"
                            />
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary', fontSize: '0.825rem' }}>
                            {new Date(order.createdAt).toLocaleString()}
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary', fontSize: '0.825rem' }}>
                            {order.paidAt ? new Date(order.paidAt).toLocaleString() : '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )
            ) : (
              <Typography sx={{ textAlign: 'center', py: 5, color: 'text.secondary' }}>
                {t('billing.orders.empty', 'No payment orders yet')}
              </Typography>
            )}
          </CardContent>
        </Card>
      )}

      {/* Invoices Tab */}
      {activeTab === 1 && (
        <Card
          sx={{
            backgroundColor: theme.palette.surfaceContainerLow,
            borderColor: theme.palette.outlineVariant,
          }}
        >
          <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
            <Typography variant="h6" sx={{ fontWeight: 600, mb: 2 }}>
              {t('billing.invoices')}
            </Typography>
            {billingInfo && billingInfo.invoices.length > 0 ? (
              isMobile ? (
                <Stack spacing={1.5}>
                  {billingInfo.invoices.map((invoice) => (
                    <Box
                      key={invoice.id}
                      sx={{
                        p: 2,
                        borderRadius: 3,
                        backgroundColor: theme.palette.surfaceContainer,
                        border: `1px solid ${theme.palette.outlineVariant}`,
                      }}
                    >
                      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
                        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                          {invoice.period}
                        </Typography>
                        <Chip
                          label={getStatusLabel(invoice.status)}
                          color={getStatusColor(invoice.status)}
                          size="small"
                        />
                      </Stack>
                      <Stack direction="row" justifyContent="space-between" sx={{ mb: 0.5 }}>
                        <Typography variant="caption" color="text.secondary">
                          {t('billing.usage')}: {invoice.totalUsage}
                        </Typography>
                        <Typography variant="body2" sx={{ fontWeight: 700 }}>
                          {formatCurrency(invoice.totalCost)}
                        </Typography>
                      </Stack>
                      <Typography variant="caption" color="text.secondary">
                        {t('billing.dueDate')}: {new Date(invoice.dueDate).toLocaleDateString()}
                      </Typography>
                    </Box>
                  ))}
                </Stack>
              ) : (
                <TableContainer>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t('billing.period')}</TableCell>
                        <TableCell align="right">{t('billing.usage')}</TableCell>
                        <TableCell align="right">{t('dashboard.totalCost')}</TableCell>
                        <TableCell>{t('billing.status')}</TableCell>
                        <TableCell>{t('billing.created')}</TableCell>
                        <TableCell>{t('billing.dueDate')}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {billingInfo.invoices.map((invoice) => (
                        <TableRow key={invoice.id} hover>
                          <TableCell sx={{ fontWeight: 500 }}>{invoice.period}</TableCell>
                          <TableCell align="right">{invoice.totalUsage}</TableCell>
                          <TableCell align="right" sx={{ fontWeight: 600 }}>
                            {formatCurrency(invoice.totalCost)}
                          </TableCell>
                          <TableCell>
                            <Chip
                              label={getStatusLabel(invoice.status)}
                              color={getStatusColor(invoice.status)}
                              size="small"
                              sx={{ textTransform: 'capitalize' }}
                            />
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary', fontSize: '0.825rem' }}>
                            {new Date(invoice.createdAt).toLocaleDateString()}
                          </TableCell>
                          <TableCell sx={{ color: 'text.secondary', fontSize: '0.825rem' }}>
                            {new Date(invoice.dueDate).toLocaleDateString()}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              )
            ) : (
              <Typography sx={{ textAlign: 'center', py: 5, color: 'text.secondary' }}>
                {t('billing.noInvoices')}
              </Typography>
            )}
          </CardContent>
        </Card>
      )}

      {/* Billing Info Card */}
      <Card
        sx={{
          mt: 3,
          backgroundColor: theme.palette.surfaceContainerLow,
          borderColor: theme.palette.outlineVariant,
        }}
      >
        <CardContent sx={{ p: { xs: 2, sm: 3 } }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
            <Info size={18} color={theme.palette.primary.main} />
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              {t('billing.billingInformation')}
            </Typography>
          </Stack>
          <Stack spacing={0.75} sx={{ color: 'text.secondary' }}>
            <Typography variant="body2">• {t('billing.prepaidModel')}</Typography>
            <Typography variant="body2">• {t('billing.apiRequestDeduction')}</Typography>
            <Typography variant="body2">• {t('billing.invoicesGenerated')}</Typography>
            <Typography variant="body2">• {t('billing.contactSupport')}</Typography>
          </Stack>
        </CardContent>
      </Card>

      {/* Redeem Code Dialog */}
      <Dialog open={redeemDialogOpen} onClose={() => setRedeemDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 600 }}>
          {t('billing.redeem.title', 'Redeem Code')}
        </DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          {redeemError && (
            <Alert severity="error" sx={{ mb: 2, borderRadius: 2 }}>
              {redeemError}
            </Alert>
          )}
          {redeemSuccess && (
            <Alert severity="success" sx={{ mb: 2, borderRadius: 2 }}>
              {redeemSuccess}
            </Alert>
          )}
          <TextField
            fullWidth
            label={t('billing.redeem.codeLabel', 'Redemption Code')}
            value={redeemCode}
            onChange={(e) => setRedeemCode(e.target.value)}
            disabled={redeemLoading}
            placeholder={t('billing.redeem.codePlaceholder', 'Enter your redemption code')}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setRedeemDialogOpen(false)} disabled={redeemLoading}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            onClick={handleRedeemCode}
            variant="contained"
            disabled={redeemLoading || !redeemCode.trim()}
          >
            {redeemLoading ? <CircularProgress size={20} /> : t('billing.redeem.confirm', 'Redeem')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Charge Balance Dialog */}
      <Dialog open={chargeDialogOpen} onClose={() => setChargeDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 600 }}>
          {t('billing.charge.title', 'Charge Balance')}
        </DialogTitle>
        <DialogContent sx={{ pt: 1 }}>
          <TextField
            fullWidth
            label={t('billing.charge.amountLabel', 'Amount')}
            type="number"
            value={chargeAmount}
            onChange={(e) => setChargeAmount(e.target.value)}
            disabled={chargeLoading}
            inputProps={{ step: '0.01', min: '0.01' }}
            sx={{ mt: 1, mb: 2 }}
          />
          <Box sx={{ mb: 2 }}>
            <Typography variant="body2" sx={{ mb: 1, color: 'text.secondary' }}>
              {t('billing.charge.quickAmount', 'Quick Amount')}
            </Typography>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
              {['5', '10', '50', '100'].map((amount) => (
                <Button
                  key={amount}
                  variant={chargeAmount === amount ? 'contained' : 'outlined'}
                  size="small"
                  onClick={() => setChargeAmount(amount)}
                  disabled={chargeLoading}
                  sx={{ flex: 1 }}
                >
                  {t('billing.charge.amountPrefix', '🔮')} {amount}
                </Button>
              ))}
            </Stack>
          </Box>
          <TextField
            fullWidth
            select
            label={t('billing.charge.methodLabel', 'Payment Method')}
            value={chargeType}
            onChange={(e) => setChargeType(e.target.value)}
            disabled={chargeLoading}
            SelectProps={{ native: true }}
          >
            <option value="alipay">{t('billing.paymentTypes.alipay', 'Alipay')}</option>
            <option value="wxpay">{t('billing.paymentTypes.wxpay', 'WeChat Pay')}</option>
          </TextField>
          <Alert severity="info" sx={{ mt: 2, borderRadius: 2 }}>
            <Typography variant="body2">
              {t(
                'billing.charge.contactSupport',
                'If you encounter any payment issues, please contact support: {{email}}',
                { email: systemSettings.supportEmail }
              )}
            </Typography>
          </Alert>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={() => setChargeDialogOpen(false)} disabled={chargeLoading}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            onClick={handleCharge}
            variant="contained"
            disabled={chargeLoading || !chargeAmount || parseFloat(chargeAmount) <= 0}
          >
            {chargeLoading ? <CircularProgress size={20} /> : t('billing.charge.proceed', 'Proceed to Payment')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
