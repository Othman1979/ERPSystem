import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CompaniesTab } from './settings/CompaniesTab';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { CompanyProfileForm } from '../components/CompanyProfileForm';
import { ActiveTag } from '../components/StatusTag';
import { SalesSettingsForm } from '../components/SalesSettingsForm';
import { DataExportCard } from '../components/DataExportCard';
import {
  type CreateTaxCategoryDtoEinvoiceCode,
  type CreateUnitDto,
  type PaymentMethodDto,
  type UpdateLookupDto,
  settingsControllerCreatePaymentMethod,
  settingsControllerCreateTaxCategory,
  settingsControllerCreateUnit,
  settingsControllerListPaymentMethods,
  settingsControllerListTaxCategories,
  settingsControllerListUnits,
  settingsControllerUpdatePaymentMethod,
  settingsControllerUpdateTaxCategory,
  settingsControllerUpdateUnit,
} from '@erp/api-client';
import { SettingOutlined } from '@ant-design/icons';
import { FormDialog, FormSection } from '../components/FormDialog';
import { PageHeader } from '../components/PageHeader';
import { tableLocale } from '../components/QueryState';
import { displayName } from '../i18n/displayName';
import { Num } from '../components/Num';
import { formatPercent } from '../format/number';
import { EInvoiceSettingsTab } from './einvoice/EInvoiceSettingsTab';
import { CostCentersTab } from './settings/CostCentersTab';
import { JournalVoucherKindsTab } from './settings/JournalVoucherKindsTab';
import { PriceListsTab } from './settings/PriceListsTab';
import { useAuth } from '../auth/AuthContext';
import { PERMISSIONS } from '../auth/permissions';
import { apiErrorText } from '../api/errors';

/** JoFotara tax category codes (0005 §6), from the generated enum. */
type EInvoiceCode = CreateTaxCategoryDtoEinvoiceCode;

type LookupKind = 'unit' | 'taxCategory' | 'paymentMethod';

/**
 * One row of any lookup list. Every kind has the PaymentMethodDto fields; the
 * unit and tax-category lists add their own, which are optional here because
 * the table shows them only for the kind that has them.
 */
type LookupRow = PaymentMethodDto & {
  unEceCode?: string | null;
  rate?: string;
  isDefault?: boolean;
  einvoiceCode?: string | null;
};

/** The form values of every lookup kind. */
interface LookupForm {
  code?: string;
  nameAr: string;
  nameEn?: string;
  rate?: string;
  isDefault?: boolean;
  einvoiceCode?: EInvoiceCode | null;
  unEceCode?: string;
}

async function listLookups(kind: LookupKind, signal: AbortSignal): Promise<LookupRow[]> {
  switch (kind) {
    case 'unit':
      return (await settingsControllerListUnits({ signal })).data;
    case 'taxCategory':
      return (await settingsControllerListTaxCategories({ signal })).data;
    case 'paymentMethod':
      return (await settingsControllerListPaymentMethods({ signal })).data;
  }
}

/**
 * Creates or updates one lookup row. Each kind has its own generated body:
 * on update, an empty optional field is sent as null (cleared); on create it is omitted.
 */
function writeLookup(kind: LookupKind, editing: LookupRow | null, v: LookupForm): Promise<unknown> {
  if (kind === 'taxCategory') {
    if (editing) {
      return settingsControllerUpdateTaxCategory(editing.id, {
        nameAr: v.nameAr,
        nameEn: v.nameEn || null,
        rate: v.rate,
        isDefault: v.isDefault,
        einvoiceCode: v.einvoiceCode || null,
      });
    }
    return settingsControllerCreateTaxCategory({
      code: v.code!,
      nameAr: v.nameAr,
      nameEn: v.nameEn || undefined,
      rate: v.rate ?? '0',
      isDefault: v.isDefault,
      einvoiceCode: v.einvoiceCode || undefined,
    });
  }
  if (editing) {
    const body: UpdateLookupDto = { nameAr: v.nameAr, nameEn: v.nameEn || null, unEceCode: v.unEceCode || null };
    return kind === 'unit'
      ? settingsControllerUpdateUnit(editing.id, body)
      : settingsControllerUpdatePaymentMethod(editing.id, body);
  }
  const body: CreateUnitDto = {
    code: v.code!,
    nameAr: v.nameAr,
    nameEn: v.nameEn || undefined,
    unEceCode: v.unEceCode || undefined,
  };
  return kind === 'unit' ? settingsControllerCreateUnit(body) : settingsControllerCreatePaymentMethod(body);
}

function deactivateLookup(kind: LookupKind, id: string): Promise<unknown> {
  if (kind === 'taxCategory') return settingsControllerUpdateTaxCategory(id, { isActive: false });
  const body: UpdateLookupDto = { isActive: false };
  return kind === 'unit' ? settingsControllerUpdateUnit(id, body) : settingsControllerUpdatePaymentMethod(id, body);
}

function LookupTable({ kind, title }: { kind: LookupKind; title: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LookupRow | null>(null);
  const [form] = Form.useForm();
  const [apiMessage, contextHolder] = message.useMessage();
  const queryKey = ['settings', kind];

  const lookupQuery = useQuery({
    queryKey,
    queryFn: ({ signal }) => listLookups(kind, signal),
  });
  const { data, isLoading } = lookupQuery;

  const showError = (err: unknown) =>
    void apiMessage.error(
      apiErrorText(t, err),
    );

  const save = useMutation({
    mutationFn: (v: LookupForm) => writeLookup(kind, editing, v),
    onSuccess: () => {
      apiMessage.success(t('common.saved'));
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: showError,
  });

  const deactivate = useMutation({
    mutationFn: (id: string) => deactivateLookup(kind, id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
    onError: showError,
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setModalOpen(true);
  };
  const openEdit = (row: LookupRow) => {
    setEditing(row);
    form.setFieldsValue({
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      rate: row.rate ?? undefined,
      isDefault: row.isDefault,
      einvoiceCode: row.einvoiceCode,
      unEceCode: row.unEceCode,
    });
    setModalOpen(true);
  };

  const isTax = kind === 'taxCategory';

  return (
    <Card
      size="small"
      title={title}
      extra={
        <Button size="small" type="primary" onClick={openCreate}>
          {t('settings.add')}
        </Button>
      }
    >
      {contextHolder}
      <Table
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={data ?? []}
        locale={tableLocale(lookupQuery)}
        pagination={false}
        columns={[
          { title: t('settings.code'), dataIndex: 'code', width: 110 },
          { title: t('common.name'), key: 'name', render: (_: unknown, r: LookupRow) => displayName(r) },
          { title: t('settings.nameEn'), dataIndex: 'nameEn' },
          ...(kind === 'unit'
            ? [{ title: t('settings.unEceCode'), dataIndex: 'unEceCode', width: 110, render: (v?: string | null) => v ?? '—' }]
            : []),
          ...(isTax
            ? [
                {
                  title: t('settings.rate'),
                  dataIndex: 'rate',
                  width: 100,
                  align: 'right' as const,
                  render: (v?: string | null) =>
                    v != null ? <Num>{`${formatPercent(v)}%`}</Num> : '—',
                },
                {
                  title: t('settings.isDefault'),
                  dataIndex: 'isDefault',
                  width: 90,
                  render: (v: boolean) => (v ? <Tag color="blue">✓</Tag> : '—'),
                },
                {
                  title: t('settings.einvoiceCode'),
                  dataIndex: 'einvoiceCode',
                  width: 130,
                  render: (v?: string | null) => v ?? '—',
                },
              ]
            : []),
          {
            title: t('common.status'),
            dataIndex: 'isActive',
            width: 90,
            render: (v: boolean) => <ActiveTag active={v} />,
          },
          {
            title: t('common.actions'), key: 'actions',
            width: 150,
            render: (_: unknown, row: LookupRow) => (
              <Space>
                <Button size="small" onClick={() => openEdit(row)}>
                  {t('common.edit')}
                </Button>
                {row.isActive && (
                  <Popconfirm title={t('common.confirmDeactivate')} onConfirm={() => deactivate.mutate(row.id)}>
<Button size="small" danger >
                    {t('common.deactivate')}
                  </Button>
</Popconfirm>
                )}
              </Space>
            ),
          },
        ]}
       scroll={{ x: 'max-content' }}/>
      <FormDialog
        title={editing ? t('settings.edit') : `${t('settings.add')} — ${title}`}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onSave={() => form.submit()}
        saving={save.isPending}
      >
        <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}>
          <FormSection title={title} icon={<SettingOutlined />}>
            {!editing && (
              <Form.Item name="code" label={t('settings.code')} rules={[{ required: true }]}>
                <Input maxLength={50} />
              </Form.Item>
            )}
            <Form.Item name="nameAr" label={t('settings.nameAr')} rules={[{ required: true }]}>
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="nameEn" label={t('settings.nameEn')}>
              <Input maxLength={191} />
            </Form.Item>
            {kind === 'unit' && (
              <Form.Item name="unEceCode" label={t('settings.unEceCode')}>
                <Input maxLength={10} placeholder="PCE / KGM / LTR…" />
              </Form.Item>
            )}
            {isTax && (
              <>
                <Form.Item name="rate" label={t('settings.rate')} rules={[{ required: true }]} className="win-w-num">
                  <InputNumber<string> stringMode min="0" max="100" step="0.0001" />
                </Form.Item>
                <Form.Item name="isDefault" label={t('settings.isDefault')} valuePropName="checked">
                  <input type="checkbox" />
                </Form.Item>
                <Form.Item
                  name="einvoiceCode"
                  label={t('settings.einvoiceCode')}
                  extra={t('settings.einvoiceCodeHint')}
                >
                  <Select
                    allowClear
                    options={[
                      { value: 'S', label: t('settings.einvoiceCode_S') },
                      { value: 'Z', label: t('settings.einvoiceCode_Z') },
                      { value: 'O', label: t('settings.einvoiceCode_O') },
                    ]}
                  />
                </Form.Item>
              </>
            )}
          </FormSection>
        </Form>
      </FormDialog>
    </Card>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const activeTab =
    location.pathname === '/settings/voucher-types'
      ? 'voucherKinds'
      : location.pathname === '/settings/price-lists'
        ? 'priceLists'
        : searchParams.get('tab') ?? 'company';
  const { can, hasModule, me } = useAuth();
  return (
    <div>
      <PageHeader title={t('settings.title')} />
      <Card>
      <Tabs
        activeKey={activeTab}
        onChange={(key) =>
          navigate(
            key === 'voucherKinds'
              ? '/settings/voucher-types'
              : key === 'priceLists'
                ? '/settings/price-lists'
                : key === 'company'
                ? '/settings'
                : `/settings?tab=${key}`,
            { replace: true },
          )
        }
        items={[
          {
            key: 'company',
            label: t('company.title'),
            children: (
              <>
                <Button style={{ marginBottom: 16 }} onClick={() => navigate('/setup')}>
                  {t('setup.open')}
                </Button>
                <CompanyProfileForm withTax withProcurement />
                {/* The sales cycle settings are the owner's (ADR-027 §1), like the procurement level. */}
                {can(PERMISSIONS.COMPANY_MANAGE) && (
                  <section style={{ marginTop: 32 }}>
                    <Typography.Title level={5}>{t('salesCycle.settings.title')}</Typography.Title>
                    <SalesSettingsForm />
                  </section>
                )}
              </>
            ),
          },
          ...(me?.currentMembership?.roleCode === 'OWNER'
            ? [{ key: 'companies', label: t('companies.title'), children: <CompaniesTab /> }]
            : []),
          { key: 'units', label: t('settings.units'), children: <LookupTable kind="unit" title={t('settings.units')} /> },
          {
            key: 'tax',
            label: t('settings.taxCategories'),
            children: <LookupTable kind="taxCategory" title={t('settings.taxCategories')} />,
          },
          { key: 'costCenters', label: t('costCenters.title'), children: <CostCentersTab /> },
          ...(hasModule('TRADE')
            ? [{ key: 'priceLists', label: t('settings.priceLists.title'), children: <PriceListsTab /> }]
            : []),
          { key: 'voucherKinds', label: t('nav.voucherTypes'), children: <JournalVoucherKindsTab /> },
          {
            key: 'payments',
            label: t('settings.paymentMethods'),
            children: <LookupTable kind="paymentMethod" title={t('settings.paymentMethods')} />,
          },
          // E-invoicing settings need their own permission (GET /einvoice/settings).
          ...(can(PERMISSIONS.EINVOICE_MANAGE)
            ? [{ key: 'einvoice', label: t('settings.einvoice'), children: <EInvoiceSettingsTab /> }]
            : []),
          { key: 'data', label: t('dataExport.title'), children: <DataExportCard /> },
        ]}
      />
      </Card>
    </div>
  );
}
