import { ActiveTag } from '../components/StatusTag';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Form, Input, Select, Space, Table, Tag, message } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  branchesControllerList,
  partiesControllerList,
  warehousesControllerCreate,
  warehousesControllerList,
  warehousesControllerUpdate,
} from '@erp/api-client';
import type { UpdateWarehouseDto, WarehouseListItemDto } from '@erp/api-client';
import { ContainerOutlined } from '@ant-design/icons';
import { FormDialog, FormSection } from '../components/FormDialog';
import { PageHeader } from '../components/PageHeader';
import { ListToolbar, matchesSearch } from '../components/ListToolbar';
import { tableLocale } from '../components/QueryState';
import { RemoteSelect, PICKER_PAGE_SIZE } from '../components/RemoteSelect';
import { useCompany } from '../components/CompanyProfileForm';
import { codeAndName, displayName } from '../i18n/displayName';

type Warehouse = WarehouseListItemDto;

export function WarehousesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [apiMessage, contextHolder] = message.useMessage();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Warehouse | null>(null);
  const [search, setSearch] = useState('');
  const [form] = Form.useForm();
  const company = useCompany();
  const consignmentEnabled = company.data?.consignmentEnabled === true;

  const warehousesQuery = useQuery({
    queryKey: ['warehouses'],
    queryFn: ({ signal }) => warehousesControllerList({ signal }).then((r) => r.data),
  });
  const { data: warehouses, isLoading } = warehousesQuery;
  const { data: branches } = useQuery({
    queryKey: ['branches'],
    queryFn: ({ signal }) => branchesControllerList({ signal }).then((r) => r.data),
  });

  const showError = (err: unknown) =>
    void apiMessage.error(
      err instanceof ApiError
        ? t(`errors.${err.code}`, { defaultValue: err.message })
        : t('errors.INTERNAL'),
    );
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['warehouses'] });

  const save = useMutation({
    mutationFn: async (v: {
      code?: string;
      nameAr: string;
      nameEn?: string;
      branchId?: string;
      address?: string;
      consignmentSupplierId?: string;
    }): Promise<unknown> => {
      // Update accepts null to clear optional fields; create takes them as omitted (optional, non-null).
      if (editing) {
        const payload: UpdateWarehouseDto = {
          nameAr: v.nameAr,
          nameEn: v.nameEn || null,
          branchId: v.branchId || null,
          address: v.address || null,
          ...(consignmentEnabled ? { consignmentSupplierId: v.consignmentSupplierId || null } : {}),
        };
        return warehousesControllerUpdate(editing.id, payload);
      }
      return warehousesControllerCreate({
        code: v.code!,
        nameAr: v.nameAr,
        nameEn: v.nameEn || undefined,
        branchId: v.branchId || undefined,
        address: v.address || undefined,
        ...(consignmentEnabled && v.consignmentSupplierId
          ? { consignmentSupplierId: v.consignmentSupplierId }
          : {}),
      });
    },
    onSuccess: () => {
      apiMessage.success(t('common.saved'));
      invalidate();
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
    },
    onError: showError,
  });

  const deactivate = useMutation({
    mutationFn: (id: string) => warehousesControllerUpdate(id, { isActive: false }),
    onSuccess: invalidate,
    onError: showError,
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setModalOpen(true);
  };
  const openEdit = (row: Warehouse) => {
    setEditing(row);
    form.setFieldsValue({
      nameAr: row.nameAr,
      nameEn: row.nameEn,
      branchId: row.branch?.id,
      address: row.address,
      consignmentSupplierId: row.consignmentSupplierId ?? undefined,
    });
    setModalOpen(true);
  };

  const shown = (warehouses ?? []).filter((w) =>
    matchesSearch(
      search,
      w.code,
      displayName(w),
      consignmentEnabled ? displayName(w.consignmentSupplier) : undefined,
    ),
  );

  return (
    <div>
      <PageHeader title={t('warehouses.title')} />
      <Card>
      {contextHolder}
      <ListToolbar
        search={search}
        onSearch={setSearch}
        count={shown.length}
        actions={
          <Button type="primary" onClick={openCreate}>
            {t('warehouses.add')}
          </Button>
        }
      />
      <Table
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={shown}
        locale={tableLocale(warehousesQuery)}
        pagination={false}
        columns={[
          { title: t('warehouses.code'), dataIndex: 'code', width: 110 },
          {
            title: t('common.name'),
            key: 'name',
            render: (_: unknown, r: Warehouse) => (
              <Space size={6} wrap>
                <span>{displayName(r)}</span>
                {consignmentEnabled && r.consignmentSupplier && (
                  <>
                    <Tag color="purple">{t('consignment.tag')}</Tag>
                    <span>{displayName(r.consignmentSupplier)}</span>
                  </>
                )}
              </Space>
            ),
          },
          { title: t('warehouses.nameEn'), dataIndex: 'nameEn', render: (v: string | null) => v ?? '—' },
          {
            title: t('warehouses.branch'),
            width: 150,
            render: (_: unknown, r: Warehouse) => displayName(r.branch) ?? '—',
          },
          {
            title: t('common.status'),
            dataIndex: 'isActive',
            width: 90,
            render: (v: boolean) =>
              <ActiveTag active={v} />,
          },
          {
            title: t('common.actions'), key: 'actions',
            width: 140,
            render: (_: unknown, row: Warehouse) => (
              <Space>
                <Button size="small" onClick={() => openEdit(row)}>
                  {t('common.edit')}
                </Button>
                {row.isActive && (
                  <Button size="small" danger onClick={() => deactivate.mutate(row.id)}>
                    {t('common.deactivate')}
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
       scroll={{ x: 'max-content' }}/>
      <FormDialog
        title={editing ? t('warehouses.edit') : t('warehouses.add')}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onSave={() => form.submit()}
        saving={save.isPending}
      >
        <Form form={form} layout="vertical" onFinish={(v) => save.mutate(v)}>
          <FormSection title={t('warehouses.details')} icon={<ContainerOutlined />}>
            {!editing && (
              <Form.Item name="code" label={t('warehouses.code')} rules={[{ required: true }]}>
                <Input maxLength={50} />
              </Form.Item>
            )}
            <Form.Item name="nameAr" label={t('warehouses.nameAr')} rules={[{ required: true }]}>
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="nameEn" label={t('warehouses.nameEn')}>
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="branchId" label={t('warehouses.branch')}>
              <Select
                allowClear
                options={(branches ?? []).map((b) => ({ value: b.id, label: codeAndName(b) }))}
              />
            </Form.Item>
            {consignmentEnabled && (
              <Form.Item name="consignmentSupplierId" label={t('warehouses.consignmentSupplier')}>
                <RemoteSelect
                  queryKey={['parties', 'pick', 'warehouse-consignment-supplier']}
                  placeholder={t('warehouses.consignmentSupplier')}
                  selected={
                    editing?.consignmentSupplier
                      ? {
                          value: editing.consignmentSupplier.id,
                          label: codeAndName(editing.consignmentSupplier),
                        }
                      : undefined
                  }
                  fetchOptions={async (q, signal) => {
                    const params = {
                      pageSize: PICKER_PAGE_SIZE,
                      ...(q ? { q } : {}),
                    };
                    const [suppliers, both] = await Promise.all([
                      partiesControllerList({ ...params, partyType: 'SUPPLIER' }, { signal }),
                      partiesControllerList({ ...params, partyType: 'BOTH' }, { signal }),
                    ]);
                    return [...suppliers.data.items, ...both.data.items].map((party) => ({
                      value: party.id,
                      label: codeAndName(party),
                    }));
                  }}
                />
              </Form.Item>
            )}
            <Form.Item name="address" label={t('warehouses.address')} className="span-all">
              <Input.TextArea maxLength={512} rows={2} />
            </Form.Item>
          </FormSection>
        </Form>
      </FormDialog>
      </Card>
    </div>
  );
}
