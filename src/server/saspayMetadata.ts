import { subscriptionPayments } from '../db/schema.ts';

export type SubscriptionPaymentRow = typeof subscriptionPayments.$inferSelect;

export interface SasPayStoredMeta {
  gateway: 'saspay' | 'manual';
  externalPaymentId: string;
  idempotencyKey: string;
  network: string;
  payerPhone: string;
  providerStatus: 'PENDING' | 'SUCCESS' | 'FAILED';
  activatedAt: string;
}

export interface EnrichedSubscriptionPayment extends SubscriptionPaymentRow, SasPayStoredMeta {}

export function formatSasPayNotes(
  summary: string,
  meta: {
    network?: string;
    payerPhone?: string;
    idempotencyKey?: string;
    providerStatus?: 'PENDING' | 'SUCCESS' | 'FAILED';
  }
): string {
  const parts: string[] = [];
  if (meta.network) parts.push(`net=${meta.network}`);
  if (meta.payerPhone) parts.push(`phone=${meta.payerPhone}`);
  if (meta.idempotencyKey) parts.push(`idem=${meta.idempotencyKey}`);
  if (meta.providerStatus) parts.push(`status=${meta.providerStatus}`);
  const cleanSummary = summary.replace(/\s*\[saspay:[^\]]*\]/g, '').trim();
  return parts.length > 0 ? `${cleanSummary} [saspay:${parts.join(';')}]` : cleanSummary;
}

export function parseSasPayMeta(row: SubscriptionPaymentRow): SasPayStoredMeta {
  const isSasPay = row.paymentMethod === 'saspay_momo';
  const notes = String(row.notes || '');
  const tagMatch = notes.match(/\[saspay:([^\]]+)\]/);
  const kv: Record<string, string> = {};
  if (tagMatch?.[1]) {
    for (const pair of tagMatch[1].split(';')) {
      const idx = pair.indexOf('=');
      if (idx > 0) {
        kv[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
      }
    }
  }

  const providerStatus: 'PENDING' | 'SUCCESS' | 'FAILED' =
    row.status === 'paid' || kv.status === 'SUCCESS'
      ? 'SUCCESS'
      : row.status === 'failed' || row.status === 'cancelled' || kv.status === 'FAILED'
        ? 'FAILED'
        : 'PENDING';

  return {
    gateway: isSasPay ? 'saspay' : 'manual',
    externalPaymentId: isSasPay ? String(row.paymentReference || '') : '',
    idempotencyKey: kv.idem || '',
    network: kv.net || '',
    payerPhone: kv.phone || '',
    providerStatus,
    activatedAt: row.status === 'paid' ? String(row.paidAt || '') : '',
  };
}

export function enrichSubscriptionPayment(row: SubscriptionPaymentRow): EnrichedSubscriptionPayment {
  return {
    ...row,
    ...parseSasPayMeta(row),
  };
}
