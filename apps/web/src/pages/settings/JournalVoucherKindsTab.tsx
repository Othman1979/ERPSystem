import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App, Button, Card, Form, Input, InputNumber, Modal, Popconfirm, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  journalControllerCreateVoucherKind,
  journalControllerListVoucherKinds,
  journalControllerUpdateVoucherKind,
  type JournalVoucherKindDto,
} from '@erp/api-client';
import { apiErrorText } from '../../api/errors';
import { useAuth } from '../../auth/AuthContext';
import { PERMISSIONS } from '../../auth/permissions';
import { ActiveTag } from '../../components/StatusTag';
import { tableLocale } from '../../components/QueryState';
import { displayName } from '../../i18n/displayName';

interface VoucherKindForm {
  code: string;
  nameAr: string;
  nameEn?: string;
  prefix: string;
  startNumber: number;
  padding: number;
}

const VOUCHER_KIND_FIELDS = new Set<keyof VoucherKindForm>([
  'code',
  'nameAr',
  'nameEn',
  'prefix',
  'startNumber',
  'padding',
]);

const QUERY_KEY = ['journal-voucher-kinds'];

export function JournalVoucherKindsTab() {
  const { t } = useTranslation();
  const { can } = useAuth();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<VoucherKindForm>();
  const [editing, setEditing] = useState<JournalVoucherKindDto | null>(null);
  const [open, setOpen] = useState(false);
  const canManage = can(PERMISSIONS.SETTINGS_MANAGE);
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: ({ signal }) => journalControllerListVoucherKinds({ signal }).then((res) => res.data),
  });

  const save = useMutation({
    mutationFn: async (values: VoucherKindForm) => {
      if (editing?.id) {
        await journalControllerUpdateVoucherKind(editing.id, {
          nameAr: values.nameAr,
          nameEn: values.nameEn || null,
          isActive: editing.isActive,
          prefix: values.prefix,
          startNumber: values.startNumber,
          padding: values.padding,
        });
      } else {
        await journalControllerCreateVoucherKind({
          code: values.code,
          nameAr: values.nameAr,
          nameEn: values.nameEn || undefined,
          prefix: values.prefix,
          startNumber: values.startNumber,
          padding: values.padding,
        });
      }
    },
    onSuccess: () => {
      message.success(t('common.saved'));
      setOpen(false);
      setEditing(null);
      form.resetFields();
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error: unknown) => {
      const text = apiErrorText(t, error);
      const field = error instanceof ApiError ? error.details?.field : undefined;
      if (typeof field === 'string' && VOUCHER_KIND_FIELDS.has(field as keyof VoucherKindForm)) {
        form.setFields([{ name: field as keyof VoucherKindForm, errors: [text] }]);
      } else {
        message.error(text);
      }
    },
  });

  const toggleActive = useMutation({
    mutationFn: (row: JournalVoucherKindDto) =>
      journalControllerUpdateVoucherKind(row.id!, {
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        isActive: !row.isActive,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onError: (error: unknown) => message.error(apiErrorText(t, error)),
  });

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({ startNumber: 1, padding: 4 });
    setOpen(true);
  };
  const openEdit = (row: JournalVoucherKindDto) => {
    setEditing(row);
    form.setFieldsValue({
      code: row.code,
      nameAr: row.nameAr,
      nameEn: row.nameEn ?? '',
      prefix: row.prefix ?? '',
      startNumber: row.startNumber ?? 1,
      padding: row.padding ?? 4,
    });
    setOpen(true);
  };

  return (
    <Card
      size="small"
      title={t('journal.voucherKinds.title')}
      extra={canManage && <Button type="primary" onClick={openCreate}>{t('journal.voucherKinds.add')}</Button>}
    >
      <Table
        rowKey={(row) => row.id ?? `system-${row.code}`}
        size="small"
        loading={query.isLoading}
        dataSource={query.data ?? []}
        locale={tableLocale(query)}
        pagination={false}
        columns={[
          { title: t('settings.code'), dataIndex: 'code', width: 160 },
          { title: t('common.name'), render: (_: unknown, row: JournalVoucherKindDto) => displayName(row) },
          { title: t('journal.voucherKinds.prefix'), dataIndex: 'prefix', width: 120, render: (value?: string | null) => value ?? '—' },
          { title: t('journal.voucherKinds.startNumber'), dataIndex: 'startNumber', width: 110, render: (value?: number | null) => value ?? '—' },
          { title: t('journal.voucherKinds.padding'), dataIndex: 'padding', width: 90, render: (value?: number | null) => value ?? '—' },
          { title: t('journal.voucherKinds.usedCount'), dataIndex: 'usedCount', width: 100 },
          {
            title: t('common.status'),
            dataIndex: 'isActive',
            width: 110,
            render: (active: boolean, row: JournalVoucherKindDto) =>
              row.isSystem ? <Tag>{t('journal.voucherKinds.locked')}</Tag> : <ActiveTag active={active} />,
          },
          ...(canManage
            ? [{
                title: t('common.actions'),
                key: 'actions',
                width: 190,
                render: (_: unknown, row: JournalVoucherKindDto) =>
                  row.isSystem ? null : (
                    <Space>
                      <Button size="small" onClick={() => openEdit(row)}>{t('common.edit')}</Button>
                      <Popconfirm
                        title={row.isActive ? t('journal.voucherKinds.deactivateConfirm') : t('journal.voucherKinds.activateConfirm')}
                        onConfirm={() => toggleActive.mutate(row)}
                      >
                        <Button size="small">
                          {row.isActive ? t('journal.voucherKinds.deactivate') : t('journal.voucherKinds.activate')}
                        </Button>
                      </Popconfirm>
                    </Space>
                  ),
              }]
            : []),
        ]}
      />
      <Modal
        title={editing ? t('journal.voucherKinds.edit') : t('journal.voucherKinds.add')}
        open={open}
        onCancel={() => setOpen(false)}
        onOk={() => void form.validateFields().then((values) => save.mutate(values))}
        confirmLoading={save.isPending}
        destroyOnClose
      >
        <Form form={form} layout="vertical">
          {!editing && (
            <Form.Item name="code" label={t('settings.code')} rules={[
              { required: true },
              { pattern: /^[A-Z0-9_]{1,20}$/ },
            ]}>
              <Input maxLength={20} />
            </Form.Item>
          )}
          {editing && <Form.Item label={t('settings.code')}><Tag>{editing.code}</Tag></Form.Item>}
          <Form.Item name="nameAr" label={t('journal.voucherKinds.nameAr')} rules={[{ required: true }, { max: 100 }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="nameEn" label={t('journal.voucherKinds.nameEn')} rules={[{ max: 100 }]}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="prefix" label={t('journal.voucherKinds.prefix')} rules={[
            { required: true },
            { pattern: /^[A-Z0-9]{1,10}$/ },
          ]}>
            <Input maxLength={10} />
          </Form.Item>
          <Form.Item name="startNumber" label={t('journal.voucherKinds.startNumber')} rules={[{ required: true, type: 'number', min: 1 }]}>
            <InputNumber min={1} max={2_147_483_647} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="padding" label={t('journal.voucherKinds.padding')} rules={[{ required: true, type: 'number', min: 1, max: 10 }]}>
            <InputNumber min={1} max={10} precision={0} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </Card>
  );
}
