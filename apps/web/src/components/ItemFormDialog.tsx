import {
  AppstoreOutlined,
  DatabaseOutlined,
  InfoCircleOutlined,
  TagOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Form, Input, InputNumber, Radio, Select, Switch, Table, Typography, message } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  catalogControllerCreateItem,
  catalogControllerListGroups,
  catalogControllerUpdateItem,
  apiFetchData,
  settingsControllerListTaxCategories,
  settingsControllerListUnits,
  warehousesControllerList,
  type ItemDetailDto,
  type ItemDto,
  type ItemListItemDto,
} from '@erp/api-client';
import { FormDialog, FormSection } from './FormDialog';
import { codeAndName } from '../i18n/displayName';
import { itemCreateBody, itemUpdateBody, type ItemFormValues } from '../pages/items/itemPayload';
import {
  holdsStock,
  isRecipe,
  ITEM_KIND_LABEL_KEY,
  ITEM_KINDS,
  ownsFormula,
  type ItemKindValue,
} from '../pages/items/itemKinds';
import { ItemFormulas } from '../pages/manufacturing/ItemFormulas';
import { apiErrorText } from '../api/errors';
import { useAuth } from '../auth/AuthContext';
import { PERMISSIONS } from '../auth/permissions';
import { displayName } from '../i18n/displayName';
import { resolvePrice } from '../pages/sales/priceResolver';

interface PriceListRow {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isActive: boolean;
  isSystem: boolean;
}

interface ItemPricesData {
  baseUnitId: string;
  salePrice: string | null;
  lists: PriceListRow[];
  units: { unitId: string; factorToBase: string; unit: { id: string; code: string; nameAr: string; nameEn: string | null } }[];
  items: { priceListId: string; unitId: string; price: string }[];
  resolved: { priceListId: string; unitId: string; price: string | null; source: string | null }[];
}

export type ItemFormDialogSaved = ItemDetailDto | ItemDto;

export interface ItemFormDialogProps {
  open: boolean;
  editing?: ItemListItemDto | null;
  initialValues?: Partial<ItemFormValues>;
  excludeKinds?: ItemKindValue[];
  onSaved: (created: ItemFormDialogSaved) => void;
  onCancel: () => void;
}

export function ItemFormDialog({
  open,
  editing,
  initialValues,
  excludeKinds,
  onSaved,
  onCancel,
}: ItemFormDialogProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { can, hasModule } = useAuth();
  const canManagePrices = can(PERMISSIONS.PRICE_MANAGE);
  const tradeEnabled = hasModule('TRADE');
  const [form] = Form.useForm<ItemFormValues>();
  const [apiMessage, contextHolder] = message.useMessage();
  const saveAndNew = useRef(false);
  const [retainedItem, setRetainedItem] = useState<ItemListItemDto | null>(null);
  const [priceRows, setPriceRows] = useState<Record<string, string>>({});
  const activeEditing = editing ?? retainedItem;
  const baseUnitId = Form.useWatch('baseUnitId', form);
  const salePrice = Form.useWatch('salePrice', form);
  const { data: units } = useQuery({
    queryKey: ['units'],
    queryFn: ({ signal }) => settingsControllerListUnits({ signal }).then((response) => response.data),
  });
  const { data: groups } = useQuery({
    queryKey: ['item-groups'],
    queryFn: ({ signal }) => catalogControllerListGroups({ signal }).then((response) => response.data),
  });
  const { data: warehouses } = useQuery({
    queryKey: ['warehouses'],
    queryFn: ({ signal }) => warehousesControllerList({ signal }).then((response) => response.data),
  });
  const { data: taxCategories } = useQuery({
    queryKey: ['tax-categories'],
    queryFn: ({ signal }) => settingsControllerListTaxCategories({ signal }).then((response) => response.data),
  });
  const priceLists = useQuery({
    queryKey: ['price-lists'],
    enabled: open && tradeEnabled,
    queryFn: ({ signal }) => apiFetchData<PriceListRow[]>('/api/v1/price-lists', { signal }),
  });
  const itemPriceQuery = useQuery({
    queryKey: ['item-prices', activeEditing?.id],
    enabled: open && tradeEnabled && !!activeEditing?.id,
    queryFn: ({ signal }) =>
      apiFetchData<ItemPricesData>(`/api/v1/items/${activeEditing!.id}/prices`, { signal }),
  });
  const priceListsForGrid = itemPriceQuery.data?.lists ?? priceLists.data ?? [];
  const currentBaseUnit = baseUnitId
    ? {
        unitId: baseUnitId,
        factorToBase: '1',
        unit: (() => {
          const unit = units?.find((row) => row.id === baseUnitId);
          return {
            id: baseUnitId,
            code: unit?.code ?? '',
            nameAr: unit?.nameAr ?? '',
            nameEn: unit?.nameEn ?? null,
          };
        })(),
      }
    : undefined;
  const gridUnits = [
    ...(currentBaseUnit ? [currentBaseUnit] : []),
    ...(itemPriceQuery.data?.units.filter(
      (unit) => unit.unitId !== itemPriceQuery.data.baseUnitId && unit.unitId !== baseUnitId,
    ) ?? []),
  ];
  const visibleUnitIds = new Set(gridUnits.map((unit) => unit.unitId));
  const retailPriceListId = priceListsForGrid.find((list) => list.code === 'RETAIL')?.id;
  const priceColumns = [
    { key: 'priceList', title: t('items.priceList'), render: (_: unknown, row: PriceListRow) => `${row.code} — ${displayName(row, i18n.language)}` },
    ...gridUnits.map((unit) => ({
      key: unit.unitId,
      title: `${unit.unit.code} — ${displayName(unit.unit, i18n.language)}`,
      render: (_: unknown, row: PriceListRow) => {
        const key = `${row.id}:${unit.unitId}`;
        if (row.code === 'RETAIL' && unit.unitId === baseUnitId) {
          return (
            <Form.Item name="salePrice" noStyle>
              <InputNumber<string> stringMode min="0" step="0.001" disabled={!canManagePrices} />
            </Form.Item>
          );
        }
        const resolved = itemPriceQuery.data?.resolved.find(
          (price) => price.priceListId === row.id && price.unitId === unit.unitId,
        );
        const storedPrices = Object.entries(priceRows).map(([key, price]) => {
          const [priceListId, unitId] = key.split(':');
          return { priceListId: priceListId!, unitId: unitId!, price };
        });
        const computedPlaceholder =
          resolved?.price ??
          (retailPriceListId
            ? resolvePrice({
                priceListId: row.id,
                retailPriceListId,
                unitId: unit.unitId,
                baseUnitId: baseUnitId ?? unit.unitId,
                factorToBase: unit.factorToBase,
                salePrice: salePrice ?? null,
                storedPrices,
              }).price ?? undefined
            : undefined);
        return (
          <InputNumber<string>
            stringMode
            min="0"
            step="0.001"
            value={priceRows[key]}
            placeholder={computedPlaceholder}
            disabled={!canManagePrices || !row.isActive}
            onChange={(value) =>
              setPriceRows((previous) => {
                const next = { ...previous };
                if (value === null || value === undefined || value === '') delete next[key];
                else next[key] = value;
                return next;
              })
            }
          />
        );
      },
    })),
  ];

  useEffect(() => {
    if (!open) {
      setRetainedItem(null);
      setPriceRows({});
      return;
    }
    saveAndNew.current = false;
    form.resetFields();
    if (activeEditing) {
      form.setFieldsValue({
        code: activeEditing.code,
        nameAr: activeEditing.nameAr,
        nameEn: activeEditing.nameEn,
        description: activeEditing.description,
        itemKind: activeEditing.itemKind,
        baseUnitId: activeEditing.baseUnitId,
        itemGroupId: activeEditing.itemGroup?.id ?? undefined,
        taxCategoryId: activeEditing.taxCategoryId ?? undefined,
        defaultWarehouseId: activeEditing.defaultWarehouseId ?? undefined,
        salePrice: activeEditing.salePrice ?? undefined,
        purchasePrice: activeEditing.purchasePrice ?? undefined,
        minStock: activeEditing.minStock ?? undefined,
        maxStock: activeEditing.maxStock ?? undefined,
        salePriceIncludesTax: activeEditing.salePriceIncludesTax,
        imageUrl: activeEditing.imageUrl ?? undefined,
      });
    } else {
      form.setFieldsValue({
        itemKind: 'STOCK',
        salePriceIncludesTax: false,
        ...initialValues,
      });
    }
  }, [activeEditing, form, initialValues, open]);

  useEffect(() => {
    if (!itemPriceQuery.data || retainedItem) return;
    setPriceRows(Object.fromEntries(itemPriceQuery.data.items.map((row) => [`${row.priceListId}:${row.unitId}`, row.price])));
  }, [activeEditing?.id, itemPriceQuery.data, retainedItem]);

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['items'] });
  const save = useMutation({
    mutationFn: async (values: ItemFormValues) => {
      const itemValues = canManagePrices ? values : { ...values, salePrice: undefined };
      let savedItem: ItemFormDialogSaved;
      if (activeEditing) {
        const body = itemUpdateBody(itemValues);
        if (!canManagePrices) delete body.salePrice;
        savedItem = (await catalogControllerUpdateItem(activeEditing.id, body)).data;
      } else {
        savedItem = (await catalogControllerCreateItem(itemCreateBody(itemValues))).data;
      }
      const existingRows = itemPriceQuery.data?.items ?? [];
      const requestedRows = Object.entries(priceRows)
        .filter(([key, price]) => {
          const [priceListId, unitId] = key.split(':');
          return (
            price !== '' &&
            unitId !== undefined &&
            visibleUnitIds.has(unitId) &&
            !(priceListId === retailPriceListId && unitId === baseUnitId)
          );
        })
        .map(([key, price]) => {
          const [priceListId, unitId] = key.split(':');
          return { priceListId: priceListId!, unitId: unitId!, price };
        })
        .sort((a, b) => `${a.priceListId}:${a.unitId}`.localeCompare(`${b.priceListId}:${b.unitId}`));
      const originalRows = existingRows
        .map((row) => ({ priceListId: row.priceListId, unitId: row.unitId, price: row.price }))
        .sort((a, b) => `${a.priceListId}:${a.unitId}`.localeCompare(`${b.priceListId}:${b.unitId}`));
      const rowsChanged = JSON.stringify(requestedRows) !== JSON.stringify(originalRows);
      if (tradeEnabled && canManagePrices && rowsChanged) {
        try {
          await apiFetchData(`/api/v1/items/${savedItem.id}/prices`, {
            method: 'PUT',
            body: JSON.stringify({ prices: requestedRows }),
            headers: { 'Content-Type': 'application/json' },
          });
        } catch (error) {
          if (!activeEditing) setRetainedItem(savedItem as ItemListItemDto);
          throw error;
        }
      }
      return savedItem;
    },
    onSuccess: (created) => {
      setRetainedItem(null);
      invalidate();
      if (!activeEditing && !form.getFieldValue('code')?.trim()) {
        apiMessage.success(t('sequences.generatedCode', { code: created.code }));
      }
      if (saveAndNew.current) {
        saveAndNew.current = false;
        setRetainedItem(null);
        setPriceRows({});
        form.resetFields();
        form.setFieldsValue({ itemKind: 'STOCK', salePriceIncludesTax: false });
        requestAnimationFrame(() => form.getFieldInstance('code')?.focus?.());
        return;
      }
      onSaved(created);
    },
    onError: (err) => {
      const field = err instanceof ApiError ? err.details?.field : undefined;
      if (field === 'code' || field === 'itemKind' || field === 'baseUnitId' || field === 'salePrice') {
        form.setFields([{ name: field, errors: [apiErrorText(t, err)] }]);
      } else {
        apiMessage.error(apiErrorText(t, err));
      }
    },
  });

  return (
    <>
      {contextHolder}
      <FormDialog
        title={activeEditing ? t('items.edit') : t('items.add')}
        open={open}
        onCancel={onCancel}
        onSave={() => {
          saveAndNew.current = false;
          form.submit();
        }}
        onSaveAndNew={
          activeEditing
            ? undefined
            : () => {
                saveAndNew.current = true;
                form.submit();
              }
        }
        saving={save.isPending}
      >
        <Form form={form} layout="vertical" onFinish={(values) => save.mutate(values)}>
          <FormSection title={t('common.basicInfo')} icon={<InfoCircleOutlined />}>
            <Form.Item name="code" label={t('items.code')} rules={activeEditing ? [{ required: true }] : []}>
              <Input maxLength={50} placeholder={!activeEditing ? t('sequences.automatic') : undefined} />
            </Form.Item>
            <Form.Item name="itemKind" label={t('items.kind')} initialValue="STOCK" className="span-2">
              <Radio.Group
                optionType="button"
                buttonStyle="solid"
                options={ITEM_KINDS.filter(
                  (kind) => !excludeKinds?.includes(kind) || (activeEditing && kind === activeEditing.itemKind),
                ).map((kind) => ({
                  value: kind,
                  label: t(ITEM_KIND_LABEL_KEY[kind]),
                }))}
              />
            </Form.Item>
            <Form.Item name="nameAr" label={t('items.nameAr')} rules={[{ required: true }]} className="span-2">
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="nameEn" label={t('items.nameEn')}>
              <Input maxLength={191} />
            </Form.Item>
            <Form.Item name="description" label={t('common.description')} className="span-all">
              <Input.TextArea rows={2} maxLength={500} />
            </Form.Item>
            <Form.Item name="imageUrl" label={t('items.imageUrl')} className="span-all">
              <Input maxLength={512} placeholder="https://…" />
            </Form.Item>
          </FormSection>

          <FormSection title={t('items.classification')} icon={<AppstoreOutlined />}>
            <Form.Item name="baseUnitId" label={t('items.baseUnit')} rules={[{ required: true }]}>
              <Select
                showSearch
                optionFilterProp="label"
                options={(units ?? [])
                  .filter((unit) => unit.id)
                  .map((unit) => ({
                    value: unit.id,
                    label: `${codeAndName(unit)}${unit.unEceCode ? ` (${unit.unEceCode})` : ''}`,
                  }))}
              />
            </Form.Item>
            <Form.Item name="itemGroupId" label={t('items.group')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={(groups ?? [])
                  .filter((group) => group.isActive)
                  .map((group) => ({ value: group.id, label: codeAndName(group) }))}
              />
            </Form.Item>
            <Form.Item name="taxCategoryId" label={t('items.taxCategory')}>
              <Select
                allowClear
                options={(taxCategories ?? []).map((taxCategory) => ({
                  value: taxCategory.id,
                  label: `${codeAndName(taxCategory)} (${taxCategory.rate}%)`,
                }))}
              />
            </Form.Item>
          </FormSection>

          <FormSection title={t('items.pricing')} icon={<TagOutlined />}>
            {!tradeEnabled && (
              <Form.Item name="salePrice" label={t('items.salePrice')} className="win-w-num">
                <InputNumber<string> stringMode min="0" step="0.001" disabled={!canManagePrices} />
              </Form.Item>
            )}
            <Form.Item name="purchasePrice" label={t('items.purchasePrice')} className="win-w-num">
              <InputNumber<string> stringMode min="0" step="0.001" />
            </Form.Item>
            <Form.Item name="salePriceIncludesTax" label={t('items.priceIncludesTax')} valuePropName="checked">
              <Switch />
            </Form.Item>
          </FormSection>
          {tradeEnabled && (
            <FormSection title={t('items.priceListsTitle')} icon={<TagOutlined />}>
              {!canManagePrices && (
                <Typography.Text type="secondary">{t('items.priceListsReadOnly')}</Typography.Text>
              )}
              <Table<PriceListRow>
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={priceListsForGrid}
                columns={priceColumns}
              />
            </FormSection>
          )}

          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) =>
              holdsStock(getFieldValue('itemKind')) ? (
                <FormSection title={t('items.inventory')} icon={<DatabaseOutlined />}>
                  <Form.Item name="minStock" label={t('items.minStock')} className="win-w-num">
                    <InputNumber<string> stringMode min="0" step="0.000001" />
                  </Form.Item>
                  <Form.Item name="maxStock" label={t('items.maxStock')} className="win-w-num">
                    <InputNumber<string> stringMode min="0" step="0.000001" />
                  </Form.Item>
                  <Form.Item name="defaultWarehouseId" label={t('items.defaultWarehouse')}>
                    <Select
                      allowClear
                      options={(warehouses ?? []).map((warehouse) => ({
                        value: warehouse.id,
                        label: codeAndName(warehouse),
                      }))}
                    />
                  </Form.Item>
                </FormSection>
              ) : isRecipe(getFieldValue('itemKind')) ? (
                <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('items.recipeHint')} />
              ) : null
            }
          </Form.Item>
        </Form>
        {activeEditing && ownsFormula(activeEditing.itemKind) && <ItemFormulas itemId={activeEditing.id} />}
      </FormDialog>
    </>
  );
}
