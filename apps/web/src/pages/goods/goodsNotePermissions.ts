import type { GoodsNoteType } from '@erp/api-client';

export type WritableGoodsNoteType = Extract<GoodsNoteType, 'GRN' | 'GIN' | 'CONSIGNMENT_IN' | 'CONSIGNMENT_OUT'>;

export function availableGoodsNoteTypes(
  consignmentEnabled: boolean,
  canStockMovement: boolean,
  canConsignmentReceive: boolean,
): WritableGoodsNoteType[] {
  return (['GRN', 'GIN', 'CONSIGNMENT_IN', 'CONSIGNMENT_OUT'] as const).filter((type) =>
    type === 'CONSIGNMENT_IN' || type === 'CONSIGNMENT_OUT'
      ? consignmentEnabled && canConsignmentReceive
      : canStockMovement,
  );
}

export function goodsNoteAgreedPriceVisible(noteType: GoodsNoteType, canPrice: boolean): boolean {
  return noteType === 'CONSIGNMENT_IN' && canPrice;
}
