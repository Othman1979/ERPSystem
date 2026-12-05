import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, type CodeSequenceDto, type DocumentSequenceDto, fiscalControllerListSequences, fiscalControllerListYears, codeSequencesControllerList, codeSequencesControllerUpdate, fiscalControllerUpdateSequence } from '@erp/api-client';
import { Button, Card, Form, Input, InputNumber, Select, Space, Table, message } from 'antd';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '../components/PageHeader';
import { apiErrorText } from '../api/errors';

type SequenceValues = { prefix: string; nextNumber: number; padding: number };
type SequenceUpdate = Partial<SequenceValues>;
type SequenceRow = SequenceValues & { key: string; label: string; highestUsed?: number };
type FieldError = { field: keyof SequenceValues; text: string };

function EditableSequenceTable({
  rows,
  loading,
  save,
  onSaved,
}: {
  rows: SequenceRow[];
  loading: boolean;
  save: (key: string, values: SequenceUpdate) => Promise<unknown>;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [apiMessage, contextHolder] = message.useMessage();
  const [edits, setEdits] = useState<Record<string, SequenceValues>>({});
  const [errors, setErrors] = useState<Record<string, FieldError | undefined>>({});
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    const rowKeys = new Set(rows.map((row) => row.key));
    setEdits((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => rowKeys.has(key))),
    );
    setErrors((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => rowKeys.has(key))),
    );
  }, [rows]);

  const change = (key: string, field: keyof SequenceValues, value: string | number | null) => {
    setEdits((previous) => {
      const row = rows.find((item) => item.key === key);
      if (!row) return previous;
      const current = previous[key] ?? { prefix: row.prefix, nextNumber: row.nextNumber, padding: row.padding };
      return {
        ...previous,
        [key]: {
          ...current,
          [field]: value ?? (field === 'prefix' ? '' : current[field]),
        },
      };
    });
    setErrors((previous) => ({ ...previous, [key]: undefined }));
  };

  const submit = async (row: SequenceRow) => {
    const values = edits[row.key] ?? { prefix: row.prefix, nextNumber: row.nextNumber, padding: row.padding };
    const changed = Object.fromEntries(
      (['prefix', 'nextNumber', 'padding'] as const)
        .filter((field) => values[field] !== row[field])
        .map((field) => [field, values[field]]),
    ) as SequenceUpdate;
    if (Object.keys(changed).length === 0) return;
    setSaving(row.key);
    try {
      await save(row.key, changed);
      setEdits((previous) => {
        const next = { ...previous };
        delete next[row.key];
        return next;
      });
      setErrors((previous) => ({ ...previous, [row.key]: undefined }));
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && ['prefix', 'nextNumber', 'padding'].includes(String(err.details?.field))) {
        setErrors((previous) => ({
          ...previous,
          [row.key]: {
            field: err.details?.field as keyof SequenceValues,
            text: apiErrorText(t, err),
          },
        }));
      } else {
        apiMessage.error(apiErrorText(t, err));
      }
    } finally {
      setSaving(null);
    }
  };

  return (
    <>
      {contextHolder}
      <Table
        rowKey="key"
        size="small"
        loading={loading}
        dataSource={rows}
        pagination={false}
        columns={[
          { title: t('sequences.entity'), dataIndex: 'label' },
          {
            title: t('sequences.prefix'),
            dataIndex: 'prefix',
            width: 180,
            render: (_: string, row: SequenceRow) => {
              const value = edits[row.key] ?? row;
              const fieldError = errors[row.key];
              return (
                <Form.Item
                  validateStatus={fieldError?.field === 'prefix' ? 'error' : undefined}
                  help={fieldError?.field === 'prefix' ? fieldError.text : undefined}
                  style={{ marginBottom: 0 }}
                >
                  <Input
                    maxLength={20}
                    value={value.prefix}
                    onChange={(event) => change(row.key, 'prefix', event.target.value)}
                  />
                </Form.Item>
              );
            },
          },
          {
            title: t('sequences.nextNumber'),
            dataIndex: 'nextNumber',
            width: 150,
            render: (_: number, row: SequenceRow) => {
              const value = edits[row.key] ?? row;
              const fieldError = errors[row.key];
              return (
                <Form.Item
                  validateStatus={fieldError?.field === 'nextNumber' ? 'error' : undefined}
                  help={fieldError?.field === 'nextNumber' ? fieldError.text : undefined}
                  style={{ marginBottom: 0 }}
                >
                  <InputNumber
                    min={1}
                    precision={0}
                    value={value.nextNumber}
                    onChange={(number) => change(row.key, 'nextNumber', number)}
                  />
                </Form.Item>
              );
            },
          },
          {
            title: t('sequences.padding'),
            dataIndex: 'padding',
            width: 125,
            render: (_: number, row: SequenceRow) => {
              const value = edits[row.key] ?? row;
              const fieldError = errors[row.key];
              return (
                <Form.Item
                  validateStatus={fieldError?.field === 'padding' ? 'error' : undefined}
                  help={fieldError?.field === 'padding' ? fieldError.text : undefined}
                  style={{ marginBottom: 0 }}
                >
                  <InputNumber
                    min={1}
                    max={10}
                    precision={0}
                    value={value.padding}
                    onChange={(number) => change(row.key, 'padding', number)}
                  />
                </Form.Item>
              );
            },
          },
          {
            title: t('sequences.preview'),
            key: 'preview',
            render: (_: unknown, row: SequenceRow) => {
              const value = edits[row.key] ?? row;
              return `${value.prefix}${String(value.nextNumber).padStart(value.padding, '0')}`;
            },
          },
          ...(rows.some((row) => row.highestUsed !== undefined)
            ? [{ title: t('sequences.highestUsed'), dataIndex: 'highestUsed', width: 110 }]
            : []),
          {
            title: t('common.actions'),
            key: 'actions',
            width: 100,
            render: (_: unknown, row: SequenceRow) => (
              <Button size="small" type="primary" loading={saving === row.key} onClick={() => void submit(row)}>
                {t('common.save')}
              </Button>
            ),
          },
        ]}
        scroll={{ x: 'max-content' }}
      />
    </>
  );
}

export function SequencesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [selectedYearId, setSelectedYearId] = useState<string>();
  const codesQuery = useQuery({
    queryKey: ['code-sequences'],
    queryFn: ({ signal }) => codeSequencesControllerList({ signal }).then((response) => response.data),
  });
  const yearsQuery = useQuery({
    queryKey: ['fiscal-years'],
    queryFn: ({ signal }) => fiscalControllerListYears({ signal }).then((response) => response.data),
  });

  useEffect(() => {
    if (!selectedYearId && yearsQuery.data?.length) setSelectedYearId(yearsQuery.data[0].id);
  }, [selectedYearId, yearsQuery.data]);

  const documentsQuery = useQuery({
    queryKey: ['doc-sequences', selectedYearId],
    queryFn: ({ signal }) =>
      fiscalControllerListSequences({ fiscalYearId: selectedYearId }, { signal }).then((response) => response.data),
    enabled: Boolean(selectedYearId),
  });

  const updateCodes = useMutation({
    mutationFn: ({ key, values }: { key: string; values: SequenceUpdate }) =>
      codeSequencesControllerUpdate(key as CodeSequenceDto['entityType'], values),
  });
  const updateDocuments = useMutation({
    mutationFn: ({ key, values }: { key: string; values: SequenceUpdate }) =>
      fiscalControllerUpdateSequence(key, values),
  });

  const codeRows = useMemo<SequenceRow[]>(
    () =>
      ((codesQuery.data ?? []) as CodeSequenceDto[]).map((row) => ({
        key: row.entityType,
        label: t(`sequences.entities.${row.entityType}`),
        prefix: row.prefix,
        nextNumber: row.nextNumber,
        padding: row.padding,
        highestUsed: row.highestUsed,
      })),
    [codesQuery.data, t],
  );
  const documentRows = useMemo<SequenceRow[]>(
    () =>
      ((documentsQuery.data ?? []) as DocumentSequenceDto[]).map((row) => ({
        key: row.id,
        label: t(`sequences.documentTypes.${row.documentType}`, { defaultValue: row.documentType }),
        prefix: row.prefix,
        nextNumber: row.nextNumber,
        padding: row.padding,
      })),
    [documentsQuery.data, t],
  );

  return (
    <div>
      <PageHeader title={t('sequences.title')} />
      <Space direction="vertical" size="large" style={{ display: 'flex' }}>
        <Card title={t('sequences.masterDataTitle')}>
          <EditableSequenceTable
            rows={codeRows}
            loading={codesQuery.isLoading}
            save={async (key, values) => updateCodes.mutateAsync({ key, values })}
            onSaved={() => void queryClient.invalidateQueries({ queryKey: ['code-sequences'] })}
          />
        </Card>
        <Card
          title={t('sequences.documentTitle')}
          extra={
            <Select
              aria-label={t('sequences.fiscalYear')}
              loading={yearsQuery.isLoading}
              value={selectedYearId}
              onChange={setSelectedYearId}
              style={{ minWidth: 220 }}
              options={(yearsQuery.data ?? []).map((year) => ({
                value: year.id,
                label: year.code,
              }))}
            />
          }
        >
          <EditableSequenceTable
            rows={documentRows}
            loading={documentsQuery.isLoading}
            save={async (key, values) => updateDocuments.mutateAsync({ key, values })}
            onSaved={() => void queryClient.invalidateQueries({ queryKey: ['doc-sequences', selectedYearId] })}
          />
        </Card>
      </Space>
    </div>
  );
}
