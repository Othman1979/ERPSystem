import { describe, expect, it } from 'vitest';
import { goodsNoteWarehouses } from './goods/goodsNoteWarehouses';
import { availableGoodsNoteTypes, goodsNoteAgreedPriceVisible } from './goods/goodsNotePermissions';

const warehouses = [
  { id: 'owned', consignmentSupplierId: null },
  { id: 'consignment', consignmentSupplierId: 'supplier-1' },
];

describe('GoodsNotesPage consignment warehouse options', () => {
  it('pairs owned notes with owned warehouses and consignment notes with consignment warehouses', () => {
    expect(goodsNoteWarehouses('GRN', warehouses, true).map((row) => row.id)).toEqual(['owned']);
    expect(goodsNoteWarehouses('GIN', warehouses, true).map((row) => row.id)).toEqual(['owned']);
    expect(goodsNoteWarehouses('CONSIGNMENT_IN', warehouses, true).map((row) => row.id)).toEqual(['consignment']);
    expect(goodsNoteWarehouses('CONSIGNMENT_OUT', warehouses, true).map((row) => row.id)).toEqual(['consignment']);
  });

  it('offers only owned warehouses and no consignment notes while the feature is disabled', () => {
    expect(goodsNoteWarehouses('GRN', warehouses, false).map((row) => row.id)).toEqual(['owned']);
    expect(goodsNoteWarehouses('CONSIGNMENT_IN', warehouses, false)).toEqual([]);
    expect(goodsNoteWarehouses('CONSIGNMENT_OUT', warehouses, false)).toEqual([]);
  });

  it('offers note types only with their operation permission', () => {
    expect(availableGoodsNoteTypes(true, true, false)).toEqual(['GRN', 'GIN']);
    expect(availableGoodsNoteTypes(true, false, true)).toEqual(['CONSIGNMENT_IN', 'CONSIGNMENT_OUT']);
    expect(availableGoodsNoteTypes(false, false, true)).toEqual([]);
  });

  it('shows agreed price only for priced temporary receipts', () => {
    expect(goodsNoteAgreedPriceVisible('CONSIGNMENT_IN', true)).toBe(true);
    expect(goodsNoteAgreedPriceVisible('CONSIGNMENT_IN', false)).toBe(false);
    expect(goodsNoteAgreedPriceVisible('CONSIGNMENT_OUT', true)).toBe(false);
    expect(goodsNoteAgreedPriceVisible('GRN', true)).toBe(false);
  });
});
