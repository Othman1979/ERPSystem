import { Decimal } from 'decimal.js';
import { documentPdf } from '../printing/document-pdf.js';
import type { PrintContext } from '../printing/report-table.js';
import { voucherPrint } from './treasury.print.js';

const context: PrintContext = {
  lang: 'en',
  company: { name: 'Company', taxNumber: '123456789', address: 'Amman', phone: '0790000000' },
  printedAt: new Date('2031-01-01T00:00:00Z'),
  timeZone: 'Asia/Amman',
};

describe('voucherPrint', () => {
  it('shows the draft watermark for a draft voucher', () => {
    const print = voucherPrint(
      'receipt',
      {
        amount: new Decimal('10.000'),
        status: 'DRAFT',
        partyType: null,
        party: null,
        cashAccount: null,
        paymentMethod: null,
        referenceNo: null,
        description: null,
        reversedAt: null,
        allocations: [],
        allocatedAmount: '0.000',
        unallocatedAmount: '10.000',
        receiptNo: 'RC-1',
        receiptDate: new Date('2031-01-01'),
      },
      'en',
    );
    expect(print.status).toBe('DRAFT');
    expect(documentPdf(print, context)).toMatchObject({ watermark: { text: 'DRAFT' } });
  });
});
