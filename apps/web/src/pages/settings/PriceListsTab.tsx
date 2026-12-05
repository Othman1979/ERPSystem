import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, Switch, Table, Tag, message } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetchData } from '@erp/api-client';
import { useAuth } from '../../auth/AuthContext';
import { PERMISSIONS } from '../../auth/permissions';
import { displayName } from '../../i18n/displayName';
import { tableLocale } from '../../components/QueryState';

interface PriceList {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isSystem: boolean;
  isActive: boolean;
  usageCount: { pricedItems: number; documents: number; parties: number };
}

interface PriceListForm {
  code?: string;
  nameAr: string;
  nameEn?: string;
  isActive?: boolean;
}

export function PriceListsTab() {
  const { t, i18n } = useTranslation();
  const { can } = useAuth();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<PriceListForm>();
  const [editing, setEditing] = useState<PriceList | null>(null);
  const [open, setOpen] = useState(false);
  const lists = useQuery({
    queryKey: ['price-lists'],
    queryFn: ({ signal }) => apiFetchData<PriceList[]>('/api/v1/price-lists', { signal }),
  });
  const save = useMutation({
    mutationFn: (values: PriceListForm) =>
      apiFetchData<PriceList>(editing ? `/api/v1/price-lists/${editing.id}` : '/api/v1/price-lists', {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(editing ? values : { ...values, code: values.code?.trim().toUpperCase() }),
        headers: { 'Content-Type': 'application/json' },
      }),
    onSuccess: async () => {
      message.success(t('settings.priceLists.saved'));
      setOpen(false);
      setEditing(null);
      form.resetFields();
      await queryClient.invalidateQueries({ queryKey: ['price-lists'] });
    },
  });
  const manage = can(PERMISSIONS.PRICE_MANAGE);
  return (
    <>
      {manage && (
        <Button
          type="primary"
          style={{ marginBottom: 16 }}
          onClick={() => {
            setEditing(null);
            form.resetFields();
            setOpen(true);
          }}
        >
          {t('settings.priceLists.create')}
        </Button>
      )}
      <Table
        rowKey="id"
        loading={lists.isLoading}
        locale={tableLocale(lists)}
        dataSource={lists.data ?? []}
        columns={[
          { title: t('settings.priceLists.code'), dataIndex: 'code' },
          { title: t('settings.priceLists.name'), render: (_, row: PriceList) => displayName(row, i18n.language) },
          { title: t('settings.priceLists.pricedItems'), render: (_, row: PriceList) => row.usageCount.pricedItems },
          { title: t('settings.priceLists.documents'), render: (_, row: PriceList) => row.usageCount.documents },
          { title: t('settings.priceLists.parties'), render: (_, row: PriceList) => row.usageCount.parties },
          {
            title: t('common.status'),
            render: (_, row: PriceList) => (
              <Tag color={row.isActive ? 'green' : 'default'}>{t(row.isActive ? 'common.active' : 'common.inactive')}</Tag>
            ),
          },
          {
            title: '',
            render: (_, row: PriceList) =>
              manage && !row.isSystem ? (
                <Button
                  onClick={() => {
                    setEditing(row);
                    form.setFieldsValue({ nameAr: row.nameAr, nameEn: row.nameEn ?? '', isActive: row.isActive });
                    setOpen(true);
                  }}
                >
                  {t('common.edit')}
                </Button>
              ) : null,
          },
        ]}
      />
      <Modal
        title={t(editing ? 'settings.priceLists.edit' : 'settings.priceLists.create')}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
      >
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          {!editing && (
            <Form.Item name="code" label={t('settings.priceLists.code')} rules={[{ required: true }, { max: 30 }]}>
              <Input maxLength={30} />
            </Form.Item>
          )}
          <Form.Item name="nameAr" label={t('settings.priceLists.nameAr')} rules={[{ required: true }, { max: 191 }]}>
            <Input maxLength={191} />
          </Form.Item>
          <Form.Item name="nameEn" label={t('settings.priceLists.nameEn')}>
            <Input maxLength={191} />
          </Form.Item>
          {editing && (
            <Form.Item name="isActive" label={t('common.active')} valuePropName="checked">
              <Switch disabled={editing.isSystem} />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </>
  );
}
