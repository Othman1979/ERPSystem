import { DeleteOutlined } from '@ant-design/icons';
import { Button, InputNumber } from 'antd';
import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { lineAmounts, type LineAmounts } from '../format/invoiceMath';
import { useCompany } from './CompanyProfileForm';
import { dec, formatAmount, sum } from '../format/number';
import { GridHint } from './GridHint';
import { focusCellEl, GridSelect, isSelectDropdownOpen } from './GridSelect';
import { Num } from './Num';
import { cellLabel } from './gridA11y';

export interface InvoiceItemOption {
  id: string;
  label: string;
  /** Default sale (or purchase) price per base unit, as a decimal string. */
  price?: string | null;
  /** Tax rate percent (0–100), as a decimal string. */
  taxRate: string;
  /** RECIPE (ADR-032): sold and priced, never stocked; the grid treats it as a non-stock line. */
  itemKind: 'STOCK' | 'SERVICE' | 'MANUFACTURED' | 'RECIPE';
}

/** Editable line; numeric fields are decimal strings (InputNumber stringMode). */
export interface InvoiceLineDraft {
  key: number;
  itemId?: string;
  itemUnitId?: string;
  qty?: string | null;
  price?: string | null;
  discountPct?: string | null;
  consignmentSaleId?: string | null;
}

export const emptyInvoiceLine = (key: number): InvoiceLineDraft => ({ key });

interface Props {
  lines: InvoiceLineDraft[];
  onChange: (lines: InvoiceLineDraft[]) => void;
  itemOptions: InvoiceItemOption[];
  /** Server search of the item picker (ADR-022 §8); without it the options are filtered locally. */
  onItemSearch?: (text: string) => void;
  onItemOpen?: () => void;
  onCreateItem?: (lineKey: number, row: number, typedText: string) => void;
  priceOf?: (itemId: string, unitId?: string) => string | undefined;
  onPriceSuggested?: (itemId: string, itemUnitId: string | undefined, price: string) => void;
  /** Column header for the price field (unit price vs unit cost). */
  priceLabel?: string;
  /** Increment to auto-focus the first cell (e.g. when a form opens). */
  focusSignal?: number;
  /**
   * An invoice made from a sales order (ADR-027 §4): the items stay as they
   * are and no line is added; the user may remove lines and lower quantities.
   */
  lockedItems?: boolean;
  /** The most a line's quantity may be (an order-linked draft's saved quantity). */
  maxQtyOf?: (key: number) => string | undefined;
  serverAmounts?: readonly (ServerInvoiceLineAmounts | undefined)[];
  serverSummary?: ServerInvoiceSummary;
  serverPreviewRequired?: boolean;
  zeroRated?: boolean;
  renderAfterLine?: (line: InvoiceLineDraft, row: number) => ReactNode;
}

export interface ServerInvoiceLineAmounts {
  netAmount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface ServerInvoiceSummary {
  subtotal: string;
  lineDiscountAmount: string;
  invoiceDiscountAmount: string;
  netTotal: string;
  taxTotal: string;
  grandTotal: string;
}

function amountsFor(l: InvoiceLineDraft, items: InvoiceItemOption[], pricesIncludeTax: boolean, zeroRated: boolean): LineAmounts {
  const item = items.find((i) => i.id === l.itemId);
  return lineAmounts({
    qty: l.qty,
    price: l.price ?? item?.price,
    discountPct: l.discountPct,
    taxRate: zeroRated ? '0' : item?.taxRate,
    pricesIncludeTax,
  });
}

/**
 * Excel-like invoice lines grid: item, qty, price, discount% editable;
 * net/tax/total computed live (estimate — server computes authoritative
 * totals). Enter moves row-major; last cell of last row appends a line.
 */
export function InvoiceLinesGrid({
  lines,
  onChange,
  itemOptions,
  onItemSearch,
  onItemOpen,
  onCreateItem,
  priceOf,
  onPriceSuggested,
  priceLabel,
  focusSignal,
  lockedItems = false,
  maxQtyOf,
  serverAmounts,
  serverSummary,
  serverPreviewRequired = false,
  zeroRated = false,
  renderAfterLine,
}: Props) {
  const { t } = useTranslation();
  const gridRef = useRef<HTMLTableElement>(null);
  const nextKey = useRef(lines.length);

  const update = (key: number, patch: Partial<InvoiceLineDraft>) =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const remove = (key: number) => {
    const next = lines.filter((l) => l.key !== key);
    onChange(next.length >= 1 ? next : [emptyInvoiceLine(Date.now())]);
  };

  const addRow = () => {
    nextKey.current = Math.max(nextKey.current, ...lines.map((line) => line.key)) + 1;
    onChange([...lines, { key: nextKey.current }]);
  };

  const focusCell = (row: number, col: number) => {
    focusCellEl(gridRef.current?.querySelector<HTMLElement>(`[data-cell="${row}-${col}"]`));
  };

  // 0=# 1=item 2=qty 3=price 4=discount 5=net 6=tax 7=total 8=del
  const NAV_COLS = [1, 2, 3, 4];

  // Focus once the cell exists; retry a single time if a new row hasn't rendered yet.
  // (Focusing twice re-opened a select's list after the user had moved on.)
  const focusSoon = (row: number, col: number) => {
    requestAnimationFrame(() => {
      if (gridRef.current?.querySelector(`[data-cell="${row}-${col}"]`)) focusCell(row, col);
      else setTimeout(() => focusCell(row, col), 60);
    });
  };

  useEffect(() => {
    if (focusSignal) focusSoon(0, NAV_COLS[0]);
  }, [focusSignal]);

  const advance = (row: number, col: number) => {
    const colPos = NAV_COLS.indexOf(col);
    let nextRow = row;
    let nextColPos = colPos + 1;
    if (nextColPos >= NAV_COLS.length) {
      nextRow += 1;
      nextColPos = 0;
    }
    if (nextRow >= lines.length) {
      // Lines of an order-linked invoice are not added to by typing past the last one.
      if (lockedItems) return;
      addRow();
      focusSoon(nextRow, NAV_COLS[0]);
    } else {
      focusCell(nextRow, NAV_COLS[nextColPos]);
    }
  };

  const onCellKeyDown = (e: React.KeyboardEvent, row: number, col: number) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    // An open dropdown handles Enter itself: it selects the highlighted
    // option and GridSelect's onEnterSelect advances to the next cell.
    if (isSelectDropdownOpen(e.currentTarget)) return;
    e.preventDefault();
    advance(row, col);
  };

  // Arrow-key navigation (capture phase so InputNumber's step-on-arrow and
  // the select's dropdown-open don't swallow the keys). Select cells keep
  // vertical arrows for their dropdown; horizontal arrows move columns.
  const onCellKeyDownCapture = (e: React.KeyboardEvent, row: number, col: number) => {
    if (e.nativeEvent.isComposing || isSelectDropdownOpen(e.currentTarget)) return;
    const key = e.key;
    if (!key.startsWith('Arrow')) return;
    const colPos = NAV_COLS.indexOf(col);
    if (colPos === -1) return;
    const isSelectCell = !!e.currentTarget.querySelector('.ant-select');
    if (isSelectCell && (key === 'ArrowUp' || key === 'ArrowDown')) return;

    let nr = row;
    let nc = colPos;
    if (key === 'ArrowLeft') nc -= 1;
    else if (key === 'ArrowRight') nc += 1;
    else if (key === 'ArrowUp') nr -= 1;
    else nr += 1;
    if (nr < 0 || nr >= lines.length || nc < 0 || nc >= NAV_COLS.length) return;

    e.preventDefault();
    e.stopPropagation();
    focusCell(nr, NAV_COLS[nc]);
  };

  const cellProps = (row: number, col: number) => ({
    'data-cell': `${row}-${col}`,
    onKeyDownCapture: (e: React.KeyboardEvent) => onCellKeyDownCapture(e, row, col),
    onKeyDown: (e: React.KeyboardEvent) => onCellKeyDown(e, row, col),
  });

  // The server prices the invoice with the company setting (ADR-017): the live totals follow it.
  const pricesIncludeTax = useCompany().data?.pricesIncludeTax === true;
  const lineTotals = lines.map((l) => amountsFor(l, itemOptions, pricesIncludeTax, zeroRated));
  const discountTotal = sum(lineTotals.map((a) => a.discount));
  const totals = {
    net: sum(lineTotals.map((a) => a.net)),
    tax: sum(lineTotals.map((a) => a.tax)),
    total: sum(lineTotals.map((a) => a.total)),
  };

  return (
    <div className="entry-grid-frame">
    <div className="entry-grid-scroll">
    <table ref={gridRef} className="entry-grid">
      <thead>
        <tr>
          <th className="row-no">#</th>
          <th>{t('items.title')}</th>
          <th className="num-cell" style={{ width: 90 }}>{t('stock.qty')}</th>
          <th className="num-cell" style={{ width: 110 }}>{priceLabel ?? t('sales.unitPrice')}</th>
          <th className="num-cell" style={{ width: 90 }}>{t('sales.discountPct')}</th>
          <th className="num-cell" style={{ width: 100 }}>{t('sales.net')}</th>
          <th className="num-cell" style={{ width: 90 }}>{t('sales.tax')}</th>
          <th className="num-cell" style={{ width: 110 }}>{t('sales.total')}</th>
          <th style={{ width: 36 }} />
        </tr>
      </thead>
      <tbody>
        {lines.map((l, row) => {
          const a = lineTotals[row];
          return (
            <Fragment key={l.key}>
            <tr>
              <td className="row-no">{row + 1}</td>
              <td {...cellProps(row, 1)}>
                <GridSelect
                  aria-label={cellLabel(t, t('items.title'), row)}
                  variant="borderless"
                  disabled={lockedItems}
                  placeholder={t('items.title')}
                  options={itemOptions.map((o) => ({
                    value: o.id,
                    label: `${o.label}${o.price != null ? ` — ${formatAmount(o.price)}` : ''}`,
                  }))}
                  onRemoteSearch={onItemSearch}
                  onOpen={onItemOpen}
                  onCreateNew={onCreateItem ? (text) => onCreateItem(l.key, row, text) : undefined}
                  createNewLabel={t('items.add')}
                  value={l.itemId}
                  onChange={(v) => {
                    const item = itemOptions.find((o) => o.id === v);
                    const suggestedPrice = priceOf?.(v) ?? item?.price;
                    if (l.price == null && suggestedPrice != null) onPriceSuggested?.(v, undefined, suggestedPrice);
                    update(l.key, {
                      itemId: v,
                      itemUnitId: undefined,
                      ...(l.price == null && suggestedPrice != null
                        ? { price: suggestedPrice }
                        : {}),
                    });
                  }}
                  onEnterSelect={() => advance(row, 1)}
                  style={{ width: '100%' }}
                  size="small"
                />
              </td>
              <td className="num-cell" {...cellProps(row, 2)}>
                <InputNumber<string>
                  aria-label={cellLabel(t, t('stock.qty'), row)}
                  variant="borderless"
                  stringMode
                  min="0.000001"
                  max={maxQtyOf?.(l.key)}
                  value={l.qty}
                  onChange={(v) => update(l.key, { qty: v })}
                  style={{ width: '100%' }}
                  size="small"
                  controls={false}
                />
              </td>
              <td className="num-cell" {...cellProps(row, 3)}>
                <InputNumber<string>
                  aria-label={cellLabel(t, priceLabel ?? t('sales.unitPrice'), row)}
                  variant="borderless"
                  stringMode
                  min="0"
                  value={l.price}
                  onChange={(v) => update(l.key, { price: v })}
                  style={{ width: '100%' }}
                  size="small"
                  controls={false}
                />
              </td>
              <td className="num-cell" {...cellProps(row, 4)}>
                <InputNumber<string>
                  aria-label={cellLabel(t, t('sales.discountPct'), row)}
                  variant="borderless"
                  stringMode
                  min="0"
                  max="100"
                  value={l.discountPct}
                  onChange={(v) => update(l.key, { discountPct: v })}
                  style={{ width: '100%' }}
                  size="small"
                  controls={false}
                />
              </td>
              <td className="num-cell">
                <Num>{serverPreviewRequired ? (serverAmounts?.[row] ? formatAmount(serverAmounts[row]!.netAmount) : '—') : formatAmount(a.net)}</Num>
              </td>
              <td className="num-cell">
                <Num>{serverPreviewRequired ? (serverAmounts?.[row] ? formatAmount(serverAmounts[row]!.taxAmount) : '—') : formatAmount(a.tax)}</Num>
              </td>
              <td className="num-cell" style={{ fontWeight: 600 }}>
                <Num>{serverPreviewRequired ? (serverAmounts?.[row] ? formatAmount(serverAmounts[row]!.lineTotal) : '—') : formatAmount(a.total)}</Num>
              </td>
              <td style={{ textAlign: 'center' }}>
                {lines.length > 1 && (
                  <Button
                    className="row-del"
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label={t('common.delete')}
                    onClick={() => remove(l.key)}
                  />
                )}
              </td>
            </tr>
            {renderAfterLine?.(l, row) && (
              <tr className="invoice-line-hint-row">
                <td colSpan={9}>{renderAfterLine(l, row)}</td>
              </tr>
            )}
            </Fragment>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={5} style={{ textAlign: 'end', fontWeight: 600 }}>
            {t('sales.totals')}
          </td>
          <td className="num-cell" style={{ fontWeight: 600 }}>
            <Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.netTotal) : '—') : formatAmount(totals.net)}</Num>
          </td>
          <td className="num-cell" style={{ fontWeight: 600 }}>
            <Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.taxTotal) : '—') : formatAmount(totals.tax)}</Num>
          </td>
          <td className="num-cell" style={{ fontWeight: 700 }}>
            <Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.grandTotal) : '—') : formatAmount(totals.total)}</Num>
          </td>
          <td />
        </tr>
      </tfoot>
    </table>
    </div>
    <div className="entry-grid-footer">
    <GridHint lineCount={lines.filter((l) => l.itemId).length} />
    {/* Document totals, read at a glance (preview — the server recomputes on save) */}
    <dl className="invoice-summary">
      <div>
        <dt>{t('sales.subtotal')}</dt>
        <dd><Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.subtotal) : '—') : formatAmount(totals.net.plus(discountTotal))}</Num></dd>
      </div>
      {serverPreviewRequired
        ? serverSummary && !dec(serverSummary.lineDiscountAmount).isZero() && (
            <div>
              <dt>{t('sales.discount')}</dt>
              <dd><Num>-{formatAmount(serverSummary.lineDiscountAmount)}</Num></dd>
            </div>
          )
        : !discountTotal.isZero() && (
        <div>
          <dt>{t('sales.discount')}</dt>
          <dd><Num>-{formatAmount(discountTotal)}</Num></dd>
        </div>
      )}
      {serverPreviewRequired && serverSummary && !dec(serverSummary.invoiceDiscountAmount).isZero() && (
        <div>
          <dt>{t('sales.invoiceDiscount')}</dt>
          <dd><Num>-{formatAmount(serverSummary.invoiceDiscountAmount)}</Num></dd>
        </div>
      )}
      <div>
        <dt>{t('sales.net')}</dt>
        <dd><Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.netTotal) : '—') : formatAmount(totals.net)}</Num></dd>
      </div>
      <div>
        <dt>{t('sales.tax')}</dt>
        <dd><Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.taxTotal) : '—') : formatAmount(totals.tax)}</Num></dd>
      </div>
      <div className="invoice-summary-grand">
        <dt>{t('sales.grandTotal')}</dt>
        <dd><Num>{serverPreviewRequired ? (serverSummary ? formatAmount(serverSummary.grandTotal) : '—') : formatAmount(totals.total)}</Num></dd>
      </div>
    </dl>
    </div>
    </div>
  );
}
