import { ActiveTag } from '../components/StatusTag';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App,
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Form,
  Input,
  InputNumber,
  Modal,
  message,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { DatePicker } from '../components/DatePicker';
import { FormSection } from '../components/FormDialog';
import { WinPanel } from '../components/WinForm';
import type { Dayjs } from 'dayjs';
import { formatDate, formatDateTime } from '../format/date';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type AdminControllerListSort,
  type AdminControllerListStatus,
  type AdminErrorDetailDto,
  type AdminErrorRowDto,
  type AdminPlanListItemDto,
  type AdminSubscriptionDto,
  type AdminTenantListItemDto,
  type AdminTenantPlanRefDto,
  type NotificationSettingsDto,
  type UpdateNotificationSettingsDto,
  type TenantModuleCode,
  type UpdatePlanDto,
  adminControllerApprove,
  adminControllerCreateSubscription,
  adminControllerExtendTrial,
  adminControllerGet,
  adminControllerList,
  adminControllerReject,
  adminControllerUpdateStatus,
  adminControllerUpdateModules,
  adminErrorsControllerGet,
  adminErrorsControllerList,
  adminErrorsControllerReopen,
  adminErrorsControllerResolve,
  adminPlansControllerList,
  adminPlansControllerUpdate,
  notificationSettingsControllerGet,
  notificationSettingsControllerSendTest,
  notificationSettingsControllerUpdate,
} from '@erp/api-client';
import { ListToolbar } from '../components/ListToolbar';
import { PageHeader } from '../components/PageHeader';
import { usePagedQuery } from '../hooks/usePagedQuery';
import { tableLocale } from '../components/QueryState';
import { amountCell } from '../format/cells';
import { displayName } from '../i18n/displayName';
import { EnterNav } from '../components/EnterNav';
import { apiErrorText } from '../api/errors';

const STATUSES = ['PENDING_APPROVAL', 'TRIAL', 'ACTIVE', 'PAST_DUE', 'SUSPENDED', 'CANCELLED'] as const;
type Status = (typeof STATUSES)[number];

const STATUS_COLOR: Record<Status, string> = {
  PENDING_APPROVAL: 'gold',
  TRIAL: 'blue',
  ACTIVE: 'green',
  PAST_DUE: 'orange',
  SUSPENDED: 'red',
  CANCELLED: 'default',
};

type PlanRef = AdminTenantPlanRefDto;
type TenantRow = AdminTenantListItemDto;
type Subscription = AdminSubscriptionDto;
type Plan = AdminPlanListItemDto;
const TENANT_MODULES: TenantModuleCode[] = ['INVENTORY', 'TRADE', 'PAYROLL'];

function withImpliedModules(modules: TenantModuleCode[]): TenantModuleCode[] {
  const selected = new Set(modules);
  if (selected.has('TRADE')) selected.add('INVENTORY');
  return TENANT_MODULES.filter((module) => selected.has(module));
}

const day = (v: string | null | undefined) => (v ? formatDate(v) : '—');

function StatusTag({ status }: { status: Status }) {
  const { t } = useTranslation();
  return <Tag color={STATUS_COLOR[status]}>{t(`platform.status_${status}`)}</Tag>;
}

/**
 * Platform owner console (BUILD_PLAN §13.3, ADR-009): tenants with their
 * status, plan and paid periods — no tenant financial data — and the plan
 * catalogue (limits, prices), and the error monitor (ADR-010 §10.3).
 * Visible to User.isPlatformAdmin only.
 */
export function PlatformAdminPage() {
  const { t } = useTranslation();
  return (
    <div>
      <PageHeader title={t('platform.title')} subtitle={t('platform.subtitle')} />
      <Card>
        <Tabs
          items={[
            { key: 'tenants', label: t('platform.tenants'), children: <TenantsTab /> },
            { key: 'plans', label: t('platform.plans'), children: <PlansTab /> },
            { key: 'notifications', label: t('platform.notifications'), children: <NotificationsTab /> },
            { key: 'errors', label: t('platform.errors'), children: <ErrorsTab /> },
          ]}
        />
      </Card>
    </div>
  );
}

function NotificationsTab() {
  const { t } = useTranslation();
  const [messageApi, contextHolder] = message.useMessage();
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [email, setEmail] = useState('');
  const settings = useQuery({
    queryKey: ['platform-notification-settings'],
    queryFn: ({ signal }) => notificationSettingsControllerGet({ signal }).then((response) => response.data),
  });
  useEffect(() => {
    if (!settings.data) return;
    setEnabled(settings.data.signupNotifyEnabled);
    setEmail(settings.data.signupNotifyEmail ?? '');
  }, [settings.data]);
  useEffect(() => {
    if (settings.error) void messageApi.error(apiErrorText(t, settings.error));
  }, [messageApi, settings.error, t]);
  const save = useMutation({
    mutationFn: (body: UpdateNotificationSettingsDto) => notificationSettingsControllerUpdate(body),
    onSuccess: (response) => {
      queryClient.setQueryData<NotificationSettingsDto>(['platform-notification-settings'], response.data);
      void messageApi.success(t('platform.notificationsSaved'));
    },
    onError: (error: unknown) => {
      void messageApi.error(apiErrorText(t, error));
    },
  });
  const test = useMutation({
    mutationFn: () => {
      const recipient = email.trim();
      return notificationSettingsControllerSendTest(recipient ? { email: recipient } : {});
    },
    onSuccess: () => {
      const recipient = email.trim() || settings.data?.signupNotifyEmail || '';
      void messageApi.success(t('platform.testNotificationSent', { email: recipient }));
    },
    onError: (error: unknown) => {
      void messageApi.error(apiErrorText(t, error));
    },
  });

  return (
    <>
      {contextHolder}
      {settings.isPending ? (
        <Spin />
      ) : (
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <Typography.Title level={5}>{t('platform.signupNotifications')}</Typography.Title>
          {!settings.data?.mailerConfigured && (
            <Alert type="warning" showIcon message={t('platform.notificationMailerUnconfigured')} />
          )}
          <Space align="center" wrap>
            <Switch checked={enabled} onChange={setEnabled} aria-label={t('platform.signupNotifyEnabled')} />
            <Typography.Text>{t('platform.signupNotifyEnabled')}</Typography.Text>
          </Space>
          <Input
            type="email"
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={t('platform.signupNotifyEmail')}
            aria-label={t('platform.signupNotifyEmail')}
            style={{ maxWidth: 420 }}
          />
          <Space wrap>
            <Button
              type="primary"
              loading={save.isPending}
              onClick={() => save.mutate({ signupNotifyEnabled: enabled, signupNotifyEmail: email || null })}
            >
              {t('platform.saveNotifications')}
            </Button>
            <Button loading={test.isPending} onClick={() => test.mutate()}>
              {t('platform.sendTestNotification')}
            </Button>
          </Space>
        </Space>
      )}
    </>
  );
}

function useApiError() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  return (err: unknown) =>
    void message.error(
      apiErrorText(t, err),
    );
}

// ------------------------------------------------------------------ tenants

function TenantsTab() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status | undefined>();
  const [openId, setOpenId] = useState<string | null>(null);

  // Server-paged (ADR-022): search (`q`), status filter, sort and page go to the API.
  const list = usePagedQuery<TenantRow, { status?: AdminControllerListStatus }, AdminControllerListSort>({
    key: ['platform-tenants', 'list'],
    filters: { status },
    defaultSort: '-id',
    fetch: (params, signal) => adminControllerList(params, { signal }).then((r) => r.data),
  });
  const pendingCount = useQuery({
    queryKey: ['platform-tenants', 'pending-count'],
    queryFn: ({ signal }) =>
      adminControllerList({ status: 'PENDING_APPROVAL', page: 1, pageSize: 1 }, { signal }).then((r) => r.data.total),
  });

  return (
    <>
      <ListToolbar
        search={list.search}
        onSearch={list.setSearch}
        filters={
          <Space wrap>
            <Select
              allowClear
              placeholder={t('platform.allStatuses')}
              style={{ minWidth: 160 }}
              value={status}
              onChange={(v) => setStatus(v)}
              options={STATUSES.map((s) => ({ value: s, label: t(`platform.status_${s}`) }))}
            />
            <Button
              type={status === 'PENDING_APPROVAL' ? 'primary' : 'default'}
              onClick={() => setStatus(status === 'PENDING_APPROVAL' ? undefined : 'PENDING_APPROVAL')}
            >
              {t('platform.pendingApprovalFilter', { count: pendingCount.data ?? 0 })}
            </Button>
          </Space>
        }
        count={list.total}
      />
      <Table<TenantRow>
        rowKey="id"
        size="small"
        loading={list.query.isLoading}
        dataSource={list.rows}
        locale={tableLocale(list.query)}
        pagination={list.pagination}
        onChange={list.onTableChange}
        onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
        columns={[
          { title: t('platform.tenant'), dataIndex: 'name', key: 'name', sorter: true, sortOrder: list.sortOrderOf('name') },
          { title: t('common.status'), dataIndex: 'status', width: 130, render: (s: Status) => <StatusTag status={s} /> },
          { title: t('platform.plan'), dataIndex: 'plan', width: 130, render: (p: PlanRef | null) => (p ? displayName(p) : '—') },
          {
            title: t('platform.modules'),
            dataIndex: 'modules',
            render: (modules: TenantModuleCode[]) => (
              <Space wrap size={[4, 4]}>
                {modules.map((module) => (
                  <Tag key={module}>{t(`platform.module${module}`)}</Tag>
                ))}
              </Space>
            ),
          },
          { title: t('platform.trialEndsAt'), dataIndex: 'trialEndsAt', width: 120, render: day },
          { title: t('platform.members'), dataIndex: 'members', width: 90, align: 'right', render: (v: number | null) => v ?? '—' },
          { title: t('platform.branches'), dataIndex: 'branches', width: 80, align: 'right', render: (v: number | null) => v ?? '—' },
          {
            title: t('platform.databaseState'),
            dataIndex: 'databaseState',
            width: 140,
            render: (state: string | null) => <TenantDatabaseStateTag state={state} />,
          },
          {
            title: t('platform.createdAt'),
            dataIndex: 'createdAt',
            key: 'createdAt',
            sorter: true,
            sortOrder: list.sortOrderOf('createdAt'),
            width: 120,
            render: day,
          },
        ]}
       scroll={{ x: 'max-content' }}/>
      <TenantDrawer id={openId} onClose={() => setOpenId(null)} />
    </>
  );
}

function TenantDatabaseStateTag({ state }: { state: string | null }) {
  const { t } = useTranslation();
  if (!state || state === 'ACTIVE') return null;
  return <Tag color="orange">{t(`platform.databaseState_${state}`)}</Tag>;
}

export function TenantDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const onError = useApiError();
  const queryClient = useQueryClient();
  const [newStatus, setNewStatus] = useState<Exclude<Status, 'PENDING_APPROVAL'> | undefined>();
  const [reason, setReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [approveOpen, setApproveOpen] = useState(false);
  const [modules, setModules] = useState<TenantModuleCode[]>(TENANT_MODULES);
  const [trialDays, setTrialDays] = useState<number | null>(14);
  const [payment] = Form.useForm<{ planCode: string; period: [Dayjs, Dayjs]; amount?: string; notes?: string }>();

  const { data: tenant } = useQuery({
    queryKey: ['platform-tenant', id],
    queryFn: ({ signal }) => adminControllerGet(id!, { signal }).then((r) => r.data),
    enabled: !!id,
  });
  const { data: plans } = useQuery({
    queryKey: ['platform-plans'],
    queryFn: ({ signal }) => adminPlansControllerList({ signal }).then((r) => r.data),
    enabled: !!id,
  });
  useEffect(() => {
    if (tenant) setModules(tenant.modules);
  }, [tenant?.id, tenant?.modules.join(',')]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform-tenants'] });
    void queryClient.invalidateQueries({ queryKey: ['platform-tenant', id] });
  };
  const done = () => {
    message.success(t('common.saved'));
    refresh();
  };

  const changeStatus = useMutation({
    // newStatus is set: the confirm dialog only opens from the enabled button (no status = disabled).
    mutationFn: () => adminControllerUpdateStatus(id!, { status: newStatus!, reason: reason || undefined }),
    onSuccess: () => {
      setNewStatus(undefined);
      setReason('');
      done();
    },
    onError,
  });
  const extendTrial = useMutation({
    // trialDays is set: the button is disabled while the field is empty.
    mutationFn: () => adminControllerExtendTrial(id!, { days: trialDays! }),
    onSuccess: done,
    onError,
  });
  const approve = useMutation({
    mutationFn: () => adminControllerApprove(id!, { modules: withImpliedModules(modules) }),
    onSuccess: () => {
      setApproveOpen(false);
      done();
    },
    onError,
  });
  const updateModules = useMutation({
    mutationFn: () => adminControllerUpdateModules(id!, { modules: withImpliedModules(modules) }),
    onSuccess: done,
    onError,
  });
  const reject = useMutation({
    mutationFn: () => adminControllerReject(id!, { reason: rejectReason.trim() }),
    onSuccess: () => {
      setRejectOpen(false);
      setRejectReason('');
      done();
    },
    onError,
  });
  const recordPayment = useMutation({
    mutationFn: (v: { planCode: string; period: [Dayjs, Dayjs]; amount?: string; notes?: string }) =>
      adminControllerCreateSubscription(id!, {
        planCode: v.planCode,
        periodStart: v.period[0].format('YYYY-MM-DD'),
        periodEnd: v.period[1].format('YYYY-MM-DD'),
        amount: v.amount || undefined,
        notes: v.notes || undefined,
      }),
    onSuccess: () => {
      payment.resetFields();
      done();
    },
    onError,
  });

  return (
    <Drawer open={!!id} onClose={onClose} width={620} title={tenant?.name ?? ''} destroyOnClose>
      {tenant && (
        <Space direction="vertical" size={20} style={{ width: '100%' }}>
          <Descriptions size="small" column={2} bordered>
            <Descriptions.Item label={t('common.status')}>
              <StatusTag status={tenant.status} />
            </Descriptions.Item>
            <Descriptions.Item label={t('platform.plan')}>{tenant.plan ? displayName(tenant.plan) : '—'}</Descriptions.Item>
            <Descriptions.Item label={t('platform.trialEndsAt')}>{day(tenant.trialEndsAt)}</Descriptions.Item>
            <Descriptions.Item label={t('platform.statusChangedAt')}>{day(tenant.statusChangedAt)}</Descriptions.Item>
            <Descriptions.Item label={t('platform.members')}>{tenant.members ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('platform.branches')}>{tenant.branches ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('platform.databaseState')}>
              <TenantDatabaseStateTag state={tenant.databaseState} />
            </Descriptions.Item>
            <Descriptions.Item label={t('platform.modules')} span={2}>
              <Space wrap size={[4, 4]}>
                {tenant.modules.map((module) => (
                  <Tag key={module}>{t(`platform.module${module}`)}</Tag>
                ))}
              </Space>
            </Descriptions.Item>
          </Descriptions>

          {tenant.status === 'PENDING_APPROVAL' ? (
            <section>
              <Space>
                <Button
                  type="primary"
                  loading={approve.isPending}
                  onClick={() => setApproveOpen(true)}
                >
                  {t('platform.approve')}
                </Button>
                <Button danger onClick={() => setRejectOpen(true)}>
                  {t('platform.reject')}
                </Button>
              </Space>
            </section>
          ) : (
            <>
              <section>
                <Typography.Title level={5}>{t('platform.modules')}</Typography.Title>
                <TenantModuleFields modules={modules} onChange={setModules} />
                <Button type="primary" loading={updateModules.isPending} onClick={() => updateModules.mutate()}>
                  {t('platform.saveModules')}
                </Button>
              </section>
              <section>
                <Typography.Paragraph type="secondary">{t('platform.recordPaymentHint')}</Typography.Paragraph>
                <EnterNav>
                  <Form form={payment} layout="vertical" onFinish={(v) => recordPayment.mutate(v)}>
                    <WinPanel
                      title={t('platform.recordPayment')}
                      footer={
                        <Button type="primary" htmlType="submit" loading={recordPayment.isPending}>
                          {t('platform.recordPayment')}
                        </Button>
                      }
                    >
                      <FormSection title={t('platform.paymentDetails')} cols={3}>
                        <Form.Item name="planCode" label={t('platform.plan')} rules={[{ required: true }]} initialValue={tenant.plan?.code !== 'TRIAL' ? tenant.plan?.code : undefined}>
                          <Select
                            style={{ width: 160 }}
                            options={(plans ?? [])
                              .filter((p) => p.isActive && p.code !== 'TRIAL')
                              .map((p) => ({ value: p.code, label: displayName(p) }))}
                          />
                        </Form.Item>
                        <Form.Item name="period" label={t('platform.period')} rules={[{ required: true }]} className="win-w-md">
                          <DatePicker.RangePicker />
                        </Form.Item>
                        <Form.Item name="amount" label={t('platform.amount')} className="win-w-num">
                          <InputNumber<string> stringMode min="0" style={{ width: 130 }} />
                        </Form.Item>
                        <Form.Item name="notes" label={t('platform.paymentNotes')} className="span-2 win-w-full">
                          <Input maxLength={500} placeholder={t('platform.paymentNotesHint')} />
                        </Form.Item>
                      </FormSection>
                    </WinPanel>
                  </Form>
                </EnterNav>
              </section>

              {tenant.status === 'TRIAL' && (
                <section>
                  <Typography.Title level={5}>{t('platform.extendTrial')}</Typography.Title>
                  <Space>
                    <InputNumber min={1} max={365} value={trialDays} onChange={setTrialDays} addonAfter={t('platform.days')} />
                    <Button loading={extendTrial.isPending} disabled={!trialDays} onClick={() => extendTrial.mutate()}>
                      {t('platform.extendTrial')}
                    </Button>
                  </Space>
                </section>
              )}

              <section>
                <Typography.Title level={5}>{t('platform.changeStatus')}</Typography.Title>
                <Typography.Paragraph type="secondary">{t('platform.changeStatusHint')}</Typography.Paragraph>
                <Space wrap>
                  <Select
                    style={{ width: 160 }}
                    placeholder={t('common.status')}
                    value={newStatus}
                    onChange={setNewStatus}
                    options={STATUSES.filter((s) => s !== 'PENDING_APPROVAL' && s !== tenant.status).map((s) => ({ value: s, label: t(`platform.status_${s}`) }))}
                  />
                  <Input style={{ width: 240 }} maxLength={500} placeholder={t('platform.reason')} value={reason} onChange={(e) => setReason(e.target.value)} />
                  <Button
                    danger={newStatus === 'SUSPENDED' || newStatus === 'CANCELLED'}
                    disabled={!newStatus}
                    loading={changeStatus.isPending}
                    onClick={() =>
                      modal.confirm({
                        title: t('platform.confirmStatus', { status: newStatus ? t(`platform.status_${newStatus}`) : '' }),
                        onOk: () => changeStatus.mutate(),
                      })
                    }
                  >
                    {t('platform.changeStatus')}
                  </Button>
                </Space>
              </section>
            </>
          )}

          <Modal
            open={approveOpen}
            title={t('platform.confirmApprove')}
            onOk={() => approve.mutate()}
            onCancel={() => setApproveOpen(false)}
            confirmLoading={approve.isPending}
          >
            <TenantModuleFields modules={modules} onChange={setModules} />
          </Modal>

          <section>
            <Typography.Title level={5}>{t('platform.subscriptions')}</Typography.Title>
            <Table<Subscription>
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={tenant.subscriptions}
              locale={{ emptyText: t('platform.noSubscriptions') }}
              columns={[
                { title: t('platform.periodStart'), dataIndex: 'periodStart', render: day },
                { title: t('platform.periodEnd'), dataIndex: 'periodEnd', render: day },
                { title: t('common.status'), dataIndex: 'status', render: (s: string) => <Tag>{t(`platform.sub_${s}`, { defaultValue: s })}</Tag> },
                { title: t('platform.amount'), dataIndex: 'amount', align: 'right', render: amountCell },
                { title: t('platform.paymentNotes'), dataIndex: 'notes', render: (v: string | null) => v ?? '—' },
              ]}
             scroll={{ x: 'max-content' }}/>
          </section>
        </Space>
      )}
      <Modal
        open={rejectOpen}
        title={t('platform.reject')}
        okText={t('platform.reject')}
        cancelText={t('common.cancel')}
        confirmLoading={reject.isPending}
        okButtonProps={{ danger: true, disabled: !rejectReason.trim() }}
        onCancel={() => setRejectOpen(false)}
        onOk={() => reject.mutate()}
      >
        <Form layout="vertical">
          <Form.Item label={t('platform.reason')} required>
            <Input.TextArea
              rows={4}
              maxLength={500}
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </Drawer>
  );
}

function TenantModuleFields({
  modules,
  onChange,
}: {
  modules: TenantModuleCode[];
  onChange: (modules: TenantModuleCode[]) => void;
}) {
  const { t } = useTranslation();
  const selected = new Set(modules);
  const toggle = (module: TenantModuleCode, enabled: boolean) => {
    const next = new Set(modules);
    if (enabled) next.add(module);
    else next.delete(module);
    onChange(withImpliedModules([...next]));
  };
  return (
    <Space direction="vertical">
      <Checkbox checked disabled>
        {t('platform.accountingAlwaysOn')}
      </Checkbox>
      <Checkbox
        checked={selected.has('INVENTORY') || selected.has('TRADE')}
        disabled={selected.has('TRADE')}
        onChange={(event) => toggle('INVENTORY', event.target.checked)}
      >
        {t('platform.moduleINVENTORY')}
      </Checkbox>
      <Checkbox checked={selected.has('TRADE')} onChange={(event) => toggle('TRADE', event.target.checked)}>
        {t('platform.moduleTRADE')}
      </Checkbox>
      <Checkbox checked={selected.has('PAYROLL')} onChange={(event) => toggle('PAYROLL', event.target.checked)}>
        {t('platform.modulePAYROLL')}
      </Checkbox>
    </Space>
  );
}

// -------------------------------------------------------------------- plans

function PlansTab() {
  const { t } = useTranslation();
  const onError = useApiError();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Plan | null>(null);
  const [form] = Form.useForm();

  const plansQuery = useQuery({
    queryKey: ['platform-plans'],
    queryFn: ({ signal }) => adminPlansControllerList({ signal }).then((r) => r.data),
  });
  const { data, isLoading } = plansQuery;
  const save = useMutation({
    mutationFn: (v: UpdatePlanDto) =>
      adminPlansControllerUpdate(editing!.code, {
        ...v,
        // An empty price clears it (null); the price inputs send strings (stringMode).
        priceMonthly: v.priceMonthly || null,
        priceYearly: v.priceYearly || null,
      }),
    onSuccess: () => {
      message.success(t('common.saved'));
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['platform-plans'] });
    },
    onError,
  });

  const open = (p: Plan) => {
    setEditing(p);
    form.setFieldsValue(p);
  };

  return (
    <>
      <Typography.Paragraph type="secondary">{t('platform.plansHint')}</Typography.Paragraph>
      <Table<Plan>
        rowKey="code"
        size="small"
        loading={isLoading}
        dataSource={data ?? []}
        locale={tableLocale(plansQuery)}
        pagination={false}
        columns={[
          { title: t('platform.planCode'), dataIndex: 'code', width: 90 },
          { title: t('common.name'), render: (_: unknown, p) => displayName(p) },
          { title: t('platform.maxUsers'), dataIndex: 'maxUsers', align: 'right' },
          { title: t('platform.maxBranches'), dataIndex: 'maxBranches', align: 'right' },
          { title: t('platform.maxWarehouses'), dataIndex: 'maxWarehouses', align: 'right' },
          { title: t('platform.maxInvoices'), dataIndex: 'maxInvoicesPerMonth', align: 'right' },
          { title: t('platform.priceMonthly'), dataIndex: 'priceMonthly', align: 'right', render: amountCell },
          { title: t('platform.priceYearly'), dataIndex: 'priceYearly', align: 'right', render: amountCell },
          { title: t('platform.tenantsOnPlan'), dataIndex: 'tenants', align: 'right' },
          {
            title: t('common.status'),
            dataIndex: 'isActive',
            render: (v: boolean) => (<ActiveTag active={v} />),
          },
          { title: t('common.actions'), key: 'actions', width: 80, render: (_: unknown, p) => <Button size="small" onClick={() => open(p)}>{t('common.edit')}</Button> },
        ]}
       scroll={{ x: 'max-content' }}/>
      <Modal
        open={!!editing}
        title={editing ? `${t('platform.editPlan')} — ${editing.code}` : ''}
        onCancel={() => setEditing(null)}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        destroyOnClose
      >
        <EnterNav>
          <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}>
            <FormSection title={t('platform.planIdentity')} cols={2}>
              <Form.Item name="nameAr" label={t('settings.nameAr')} rules={[{ required: true }]}>
                <Input maxLength={191} />
              </Form.Item>
              <Form.Item name="nameEn" label={t('settings.nameEn')}>
                <Input maxLength={191} />
              </Form.Item>
            </FormSection>
            <FormSection title={t('platform.planLimits')} cols={2}>
              {(['maxUsers', 'maxBranches', 'maxWarehouses', 'maxInvoicesPerMonth'] as const).map((k) => (
                <Form.Item key={k} name={k} label={t(`platform.${k === 'maxInvoicesPerMonth' ? 'maxInvoices' : k}`)} rules={[{ required: true }]} className="win-w-num">
                  <InputNumber min={1} precision={0} style={{ width: 120 }} />
                </Form.Item>
              ))}
            </FormSection>
            <FormSection title={t('platform.planPricing')} cols={2}>
              <Form.Item name="priceMonthly" label={t('platform.priceMonthly')} className="win-w-num">
                <InputNumber<string> stringMode min="0" style={{ width: 140 }} />
              </Form.Item>
              <Form.Item name="priceYearly" label={t('platform.priceYearly')} className="win-w-num">
                <InputNumber<string> stringMode min="0" style={{ width: 140 }} />
              </Form.Item>
              <Form.Item name="isActive" label={t('common.active')} valuePropName="checked">
                <Switch />
              </Form.Item>
            </FormSection>
          </Form>
        </EnterNav>
      </Modal>
    </>
  );
}

// -------------------------------------------------------------------- errors

type ErrorEvent = AdminErrorRowDto;

const ERROR_FILTERS = ['open', 'resolved', 'all'] as const;
const ERROR_SOURCES = ['API', 'WEB', 'JOB'] as const;

/** Errors of the server, the web app and Cron jobs, grouped and counted (ADR-010 §10.3). */
function ErrorsTab() {
  const { t } = useTranslation();
  const onError = useApiError();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<(typeof ERROR_FILTERS)[number]>('open');
  const [source, setSource] = useState<(typeof ERROR_SOURCES)[number] | undefined>(undefined);
  const [openId, setOpenId] = useState<string | null>(null);

  const errorsQuery = useQuery({
    queryKey: ['platform-errors', status, source],
    queryFn: ({ signal }) => adminErrorsControllerList({ status, ...(source ? { source } : {}) }, { signal }).then((r) => r.data),
  });
  const { data, isLoading } = errorsQuery;
  const { data: detail } = useQuery<AdminErrorDetailDto>({
    queryKey: ['platform-error', openId],
    queryFn: ({ signal }) => adminErrorsControllerGet(openId!, { signal }).then((r) => r.data),
    enabled: !!openId,
  });
  const toggle = useMutation({
    mutationFn: (e: ErrorEvent) => (e.resolvedAt ? adminErrorsControllerReopen(e.id) : adminErrorsControllerResolve(e.id)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform-errors'] });
      void queryClient.invalidateQueries({ queryKey: ['platform-error'] });
    },
    onError,
  });
  const when = (v: string) => formatDateTime(v);

  return (
    <>
      <Typography.Paragraph type="secondary">{t('platform.errorsHint')}</Typography.Paragraph>
      <Space style={{ marginBottom: 12 }} wrap>
        <Select
          style={{ minWidth: 140 }}
          value={status}
          onChange={setStatus}
          options={ERROR_FILTERS.map((f) => ({ value: f, label: t(`platform.errors_${f}`) }))}
        />
        <Select
          allowClear
          style={{ minWidth: 140 }}
          placeholder={t('platform.errorSource')}
          value={source}
          onChange={setSource}
          options={ERROR_SOURCES.map((s) => ({ value: s, label: t(`platform.errorSource_${s}`) }))}
        />
      </Space>
      <Table<ErrorEvent>
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={data ?? []}
        locale={tableLocale(errorsQuery)}
        pagination={{ pageSize: 50 }}
        onRow={(e) => ({ onClick: () => setOpenId(e.id), style: { cursor: 'pointer' } })}
        columns={[
          { title: t('platform.errorSource'), dataIndex: 'source', width: 80, render: (v: ErrorEvent['source']) => <Tag>{t(`platform.errorSource_${v}`)}</Tag> },
          {
            title: t('platform.errorMessage'),
            render: (_: unknown, e) => (
              <Typography.Text ellipsis style={{ maxWidth: 420 }}>
                <b>{e.name}</b>: {e.message}
              </Typography.Text>
            ),
          },
          { title: t('platform.errorWhere'), render: (_: unknown, e) => [e.method, e.path].filter(Boolean).join(' ') || '—' },
          { title: t('platform.errorCount'), dataIndex: 'count', align: 'right', width: 80 },
          { title: t('platform.errorLastSeen'), dataIndex: 'lastSeenAt', width: 150, render: when },
          {
            title: t('common.actions'), key: 'actions',
            width: 120,
            render: (_: unknown, e) => (
              <Button
                size="small"
                loading={toggle.isPending && toggle.variables?.id === e.id}
                onClick={(ev) => {
                  ev.stopPropagation();
                  toggle.mutate(e);
                }}
              >
                {e.resolvedAt ? t('platform.errorReopen') : t('platform.errorResolve')}
              </Button>
            ),
          },
        ]}
       scroll={{ x: 'max-content' }}/>
      <Drawer open={!!openId} width={720} onClose={() => setOpenId(null)} title={detail ? `${detail.name}: ${detail.message}` : ''}>
        {detail && (
          <>
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label={t('platform.errorSource')}>{t(`platform.errorSource_${detail.source}`)}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorWhere')}>{[detail.method, detail.path, detail.status].filter(Boolean).join(' ') || '—'}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorCount')}>{detail.count}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorFirstSeen')}>{when(detail.firstSeenAt)}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorLastSeen')}>{when(detail.lastSeenAt)}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorTenant')}>{detail.tenantId ?? '—'}</Descriptions.Item>
              <Descriptions.Item label={t('platform.errorRequest')}>{detail.requestId ?? '—'}</Descriptions.Item>
            </Descriptions>
            <Typography.Paragraph style={{ marginTop: 16 }}>
              <Typography.Text code style={{ whiteSpace: 'pre-wrap', display: 'block', direction: 'ltr', textAlign: 'left' }}>
                {detail.stack ?? t('platform.errorNoStack')}
              </Typography.Text>
            </Typography.Paragraph>
          </>
        )}
      </Drawer>
    </>
  );
}
