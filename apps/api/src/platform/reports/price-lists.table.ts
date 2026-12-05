import { L, type ReportColumn, type ReportTable } from '../printing/report-table.js';
import type { PriceListsService } from '../shared/price-lists.service.js';

type PriceListsReport = Awaited<ReturnType<PriceListsService['report']>>;

export function priceListsTable(data: PriceListsReport, lang: 'ar' | 'en'): ReportTable {
  const t = (ar: string, en: string) => L({ lang }, ar, en);
  const columns: ReportColumn[] = [
    { key: 'item', label: t('الصنف', 'Item') },
    { key: 'unit', label: t('الوحدة', 'Unit') },
    { key: 'priceList', label: t('لائحة الأسعار', 'Price list') },
    { key: 'price', label: t('السعر', 'Price'), kind: 'amount' },
  ];
  const rows = data.items.flatMap((item) => {
    const name = item.nameEn && lang === 'en' ? item.nameEn : item.nameAr;
    const unitRows = [
      { unit: item.baseUnit.nameEn && lang === 'en' ? item.baseUnit.nameEn : item.baseUnit.nameAr, prices: item.prices },
      ...(item.units ?? []).map((unit) => ({
        unit: unit.nameEn && lang === 'en' ? unit.nameEn : unit.nameAr,
        prices: unit.prices,
      })),
    ];
    return unitRows.flatMap((unit) =>
      unit.prices.map((price) => ({
        item: `${item.code} ${name}`,
        unit: unit.unit,
        priceList: price.nameEn && lang === 'en' ? price.nameEn : price.nameAr,
        price: price.price,
      })),
    );
  });
  return {
    title: t('تقرير لوائح الأسعار', 'Price lists report'),
    meta: [],
    fileName: 'price-lists',
    columns,
    rows,
  };
}
