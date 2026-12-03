import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';
import { Decimal } from '../../common/decimal/decimal.utils.js';
import type { Env } from '../../common/config/env.validation.js';
import { DocumentSupportService } from '../shared/document-support.service.js';
import { EInvoiceDocumentsService } from './einvoice-documents.service.js';
import { EInvoiceSettingsService } from './einvoice-settings.service.js';
import { EInvoiceSenderService } from './einvoice-sender.service.js';
import { renderUbl, type UblDocument } from './ubl-render.js';

const documentXml = (trade: UblDocument['trade']) =>
  renderUbl({
    kind: 'invoice',
    track: 'GENERAL_SALES',
    trade,
    paymentTerms: 'cash',
    id: 'SI-2025-000001',
    uuid: '6f1c1d8a-3a52-4d6a-9d5e-1f2a3b4c5d6e',
    issueDate: '2025-03-10',
    icv: 1,
    seller: { taxNumber: '12345678', name: 'Seller', incomeSourceSequence: '1234567' },
    buyer: { scheme: 'TN', id: '87654321', name: 'Customer' },
    lines: [
      {
        id: 1,
        name: 'Zero-rated item',
        quantity: new Decimal(1),
        unitPrice: new Decimal(100),
        discount: new Decimal(0),
        extension: new Decimal(100),
        category: 'O',
        rate: new Decimal(0),
        tax: new Decimal(0),
      },
    ],
  });

function senderFor(xml: string) {
  const submissionUpdate = jest.fn(async (_args: unknown) => ({ count: 1 }));
  const attemptCreate = jest.fn(async (_args: unknown) => ({}));
  const db = {
    eInvoiceSubmission: {
      findFirst: jest.fn(async () => ({
        id: 1n,
        tenantId: 1n,
        companyId: 1n,
        documentType: 'SALES_INVOICE',
        documentNo: 'SI-2025-000001',
        icv: 1,
        environment: 'TEST',
        status: 'SENDING',
        claimToken: 'claim',
        attemptCount: 0,
        reuseXml: true,
        requestXml: xml,
        originalSubmission: null,
      })),
      updateMany: submissionUpdate,
    },
    eInvoiceAttempt: {
      count: jest.fn(async () => 0),
      create: attemptCreate,
    },
  };
  const support = { tenant: () => ({ db }) } as unknown as DocumentSupportService;
  const settings = {
    connection: jest.fn(async () => ({
      baseUrl: 'http://127.0.0.1:8080',
      clientId: 'test-client',
      secretKey: 'test-secret',
      environment: 'TEST',
    })),
  } as unknown as EInvoiceSettingsService;
  const documents = { buildXml: jest.fn() } as unknown as EInvoiceDocumentsService;
  const config = { get: jest.fn(() => 5_000) } as unknown as ConfigService<Env, true>;
  return {
    sender: new EInvoiceSenderService(support, settings, documents, config),
    db,
  };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('EInvoiceSenderService', () => {
  it.each([
    ['112', 'EXPORT'],
    ['212', 'DEVELOPMENT_ZONE'],
  ])('submits the original %s XML after JoFotara validation', async (name, trade) => {
    const xml = documentXml(trade as UblDocument['trade']);
    expect(xml).toContain(`<cbc:InvoiceTypeCode name="${name}">388</cbc:InvoiceTypeCode>`);
    const { sender, db } = senderFor(xml);
    const http = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ EINV_RESULTS: { status: 'SUBMITTED' }, EINV_QR: 'qr' }), { status: 200 }),
    );

    await sender.send(1n, 'claim');

    expect(http).toHaveBeenCalledTimes(1);
    const requestBody = JSON.parse(String(http.mock.calls[0]?.[1]?.body)) as { invoice: string };
    expect(Buffer.from(requestBody.invoice, 'base64').toString('utf8')).toBe(xml.trim());
    expect(db.eInvoiceSubmission.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACCEPTED' }) }),
    );
  });

  it('rejects a kit-invalid 112 document locally without an HTTP request', async () => {
    const xml = documentXml('EXPORT').replace(
      '<cbc:UUID>6f1c1d8a-3a52-4d6a-9d5e-1f2a3b4c5d6e</cbc:UUID>',
      '<cbc:UUID>not-a-uuid</cbc:UUID>',
    );
    const { sender, db } = senderFor(xml);
    const http = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ EINV_RESULTS: { status: 'SUBMITTED' }, EINV_QR: 'qr' }), { status: 200 }),
    );

    await sender.send(1n, 'claim');

    expect(http).not.toHaveBeenCalled();
    expect(db.eInvoiceSubmission.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REJECTED',
          errors: expect.arrayContaining([
            expect.objectContaining({ code: 'JOF-HDR-002', source: 'local' }),
          ]),
        }),
      }),
    );
  });
});
