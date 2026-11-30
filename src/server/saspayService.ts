import crypto from 'node:crypto';

export type SasPayTxStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface SasPayNetwork {
  code: string;
  name: string;
  country: string;
  currency: string;
}

export interface SasPaySoftpayInput {
  amountXof: number;
  network: string;
  description: string;
  idempotencyKey: string;
  customer: {
    email: string;
    firstName: string;
    lastName: string;
    phone: string;
  };
  metadata: {
    schoolId: number;
    invoiceNumber: string;
    planKey: string;
    billingCycle: string;
  };
}

export interface SasPaySoftpayResult {
  paymentId: string;
  reference: string;
  rawStatus: string;
  status: 'PENDING' | 'FAILED';
  message: string;
  instructions: string;
  checkoutUrl: string;
  raw: unknown;
}

export interface SasPayVerifyResult {
  paymentId: string;
  reference: string;
  rawStatus: string;
  status: SasPayTxStatus;
  amount: number;
  currency: string;
  country: string;
  network: string;
  raw: unknown;
}

export const DEFAULT_BJ_MOBILE_MONEY_NETWORKS: SasPayNetwork[] = [
  { code: 'mtn_bj', name: 'MTN Mobile Money (Bénin)', country: 'BJ', currency: 'XOF' },
  { code: 'moov_bj', name: 'Moov Money (Bénin)', country: 'BJ', currency: 'XOF' },
  { code: 'celtiis_bj', name: 'Celtiis Cash (Bénin)', country: 'BJ', currency: 'XOF' },
];

export class SasPayApiError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = 'SasPayApiError';
    this.statusCode = statusCode;
  }
}

const DEFAULT_SASPAY_SANDBOX_URL = 'https://sandbox-api.saspay.me/api/v1';

let cachedNetworks: { items: SasPayNetwork[]; fetchedAt: number } | null = null;

function stripWrappingQuotes(value: string): string {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function sanitizeEnvSecret(rawValue: string | undefined, envVarName: string): string {
  let clean = stripWrappingQuotes(rawValue || '');
  const assignmentPrefix = new RegExp(`^${envVarName}\\s*=\\s*`, 'i');
  clean = stripWrappingQuotes(clean.replace(assignmentPrefix, ''));
  clean = clean.replace(/^Authorization\s*:\s*/i, '');
  clean = clean.replace(/^Bearer\s+/i, '');
  return clean.replace(/[\r\n\s]+/g, '').trim();
}

export type SasPaySecretFormat =
  | 'missing'
  | 'placeholder'
  | 'public_key'
  | 'live_key'
  | 'valid_sk_test'
  | 'custom_format';

export interface SasPayConfigDiagnostic {
  baseUrl: string;
  sandboxOnly: boolean;
  country: 'BJ';
  currency: 'XOF';
  hasSecretKey: boolean;
  secretKeyFormat: SasPaySecretFormat;
  secretKeyLength: number;
  hasWebhookSecret: boolean;
  webhookSecretLength: number;
}

export function classifySasPaySecretFormat(secretKey: string): SasPaySecretFormat {
  if (!secretKey) return 'missing';
  if (/^(MY_|REPLACE_|YOUR_|sk_test_xxx|xxx)/i.test(secretKey)) return 'placeholder';
  if (secretKey.startsWith('pk_')) return 'public_key';
  if (secretKey.startsWith('sk_live_')) return 'live_key';
  if (secretKey.startsWith('sk_test_')) return 'valid_sk_test';
  return 'custom_format';
}

export function diagnoseSasPayConfig(): SasPayConfigDiagnostic {
  const rawBaseUrl = stripWrappingQuotes(process.env.SASPAY_BASE_URL || DEFAULT_SASPAY_SANDBOX_URL);
  const baseUrl = rawBaseUrl.replace(/\/+$/, '');
  const secretKey = sanitizeEnvSecret(process.env.SASPAY_SECRET_KEY, 'SASPAY_SECRET_KEY');
  const webhookSecret = sanitizeEnvSecret(
    process.env.SASPAY_WEBHOOK_SECRET,
    'SASPAY_WEBHOOK_SECRET'
  );

  return {
    baseUrl,
    sandboxOnly: baseUrl.includes('sandbox-api.saspay.me'),
    country: 'BJ',
    currency: 'XOF',
    hasSecretKey: Boolean(secretKey),
    secretKeyFormat: classifySasPaySecretFormat(secretKey),
    secretKeyLength: secretKey.length,
    hasWebhookSecret: Boolean(webhookSecret),
    webhookSecretLength: webhookSecret.length,
  };
}

export function getSasPayConfig() {
  const rawBaseUrl = stripWrappingQuotes(process.env.SASPAY_BASE_URL || DEFAULT_SASPAY_SANDBOX_URL)
    .replace(/^SASPAY_BASE_URL\s*=\s*/i, '')
    .trim();
  const baseUrl = stripWrappingQuotes(rawBaseUrl).replace(/\/+$/, '');
  const secretKey = sanitizeEnvSecret(process.env.SASPAY_SECRET_KEY, 'SASPAY_SECRET_KEY');
  const webhookSecret = sanitizeEnvSecret(
    process.env.SASPAY_WEBHOOK_SECRET,
    'SASPAY_WEBHOOK_SECRET'
  );

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new SasPayApiError(
      'SASPAY_BASE_URL invalide. Utilisez https://sandbox-api.saspay.me/api/v1',
      500
    );
  }

  // Strictly enforce SANDBOX-only mode
  if (parsedUrl.hostname !== 'sandbox-api.saspay.me') {
    throw new SasPayApiError(
      `Mode Sandbox uniquement : SASPAY_BASE_URL doit pointer vers sandbox-api.saspay.me (reçu : ${parsedUrl.hostname}).`,
      500
    );
  }

  const keyFormat = classifySasPaySecretFormat(secretKey);
  if (keyFormat === 'live_key') {
    throw new SasPayApiError(
      'Clé live (sk_live_...) interdite en mode Sandbox. Utilisez votre clé Sandbox SASPAY_SECRET_KEY (sk_test_...).',
      400
    );
  }
  if (keyFormat === 'public_key') {
    throw new SasPayApiError(
      'Clé publique (pk_...) détectée dans SASPAY_SECRET_KEY. Utilisez votre clé secrète Sandbox (sk_test_...) avec scope PAYIN.',
      400
    );
  }
  if (keyFormat === 'placeholder') {
    throw new SasPayApiError(
      'SASPAY_SECRET_KEY contient une valeur exemple. Remplacez-la par votre vraie clé secrète SasPay Sandbox (sk_test_...).',
      503
    );
  }

  return {
    baseUrl,
    secretKey,
    webhookSecret,
    country: 'BJ' as const,
    currency: 'XOF' as const,
    sandboxOnly: true,
  };
}

export function normalizeSasPayStatus(rawStatus: unknown): SasPayTxStatus {
  const s = String(rawStatus || '')
    .trim()
    .toUpperCase();
  if (s === 'SUCCESS' || s === 'SUCCEEDED' || s === 'COMPLETED' || s === 'PAID') {
    return 'SUCCESS';
  }
  if (
    s === 'FAILED' ||
    s === 'FAIL' ||
    s === 'DECLINED' ||
    s === 'CANCELLED' ||
    s === 'CANCELED' ||
    s === 'EXPIRED' ||
    s === 'REJECTED' ||
    s === 'ERROR'
  ) {
    return 'FAILED';
  }
  return 'PENDING';
}

export function normalizeBeninPhone(rawPhone: string): string {
  const cleaned = String(rawPhone || '').replace(/[\s\-().]/g, '');
  if (!cleaned) {
    throw new Error('Numéro Mobile Money Bénin (+229) requis.');
  }

  let digits = cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  if (!digits.startsWith('229')) {
    if (/^\d{8,10}$/.test(digits)) {
      digits = `229${digits}`;
    }
  }

  if (!/^229\d{8,10}$/.test(digits)) {
    throw new Error(
      'Numéro Bénin invalide. Exemple : +229 01 97 00 00 00 ou +229 97 00 00 00.'
    );
  }

  return `+${digits}`;
}

function extractSasPayErrorMessage(json: any, fallbackStatus: number): string {
  if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  if (json?.error && typeof json.error === 'object') {
    const nested = json.error.detail || json.error.message || json.error.error;
    if (nested) return String(nested);
  }
  if (json?.message) return String(json.message);
  if (json?.detail) return String(json.detail);
  return `Erreur SasPay (${fallbackStatus})`;
}

function normalizeNetworkList(rawItems: any[]): SasPayNetwork[] {
  return rawItems
    .filter((net) => net && net.is_active !== false)
    .filter((net) => {
      const countryCode = String(
        net?.country_iso || net?.country_code || net?.country?.iso_code || net?.country || ''
      )
        .trim()
        .toUpperCase();
      const code = String(net?.code || net?.network_code || net?.slug || '').toLowerCase();
      if (countryCode && countryCode.length === 2) {
        return countryCode === 'BJ';
      }
      if (code) {
        return code.endsWith('_bj') || !code.includes('_');
      }
      return true;
    })
    .map((net) => ({
      code: String(net?.code || net?.network_code || net?.slug || net?.id || '').trim(),
      name: String(net?.name || net?.label || net?.title || net?.code || '').trim(),
      country: 'BJ',
      currency: String(net?.currency || net?.default_currency || 'XOF').toUpperCase(),
    }))
    .filter((net) => Boolean(net.code));
}

export async function fetchSasPayBeninNetworks(forceRefresh = false): Promise<SasPayNetwork[]> {
  const now = Date.now();
  if (!forceRefresh && cachedNetworks && now - cachedNetworks.fetchedAt < 5 * 60 * 1000) {
    return cachedNetworks.items;
  }

  const { baseUrl, secretKey } = getSasPayConfig();
  if (!secretKey) {
    throw new Error(
      'Clé API SasPay manquante côté serveur (SASPAY_SECRET_KEY). Configurez SASPAY_SECRET_KEY (Sandbox) pour récupérer les réseaux Mobile Money BJ.'
    );
  }

  const authHeaders = {
    Authorization: `Bearer ${secretKey}`,
    Accept: 'application/json',
  };

  const netResp = await fetch(`${baseUrl}/networks/?country=BJ`, {
    method: 'GET',
    headers: authHeaders,
    signal: AbortSignal.timeout(10000),
  });

  if (netResp.ok) {
    const netJson: any = await netResp.json().catch(() => ({}));
    const rawList: any[] = Array.isArray(netJson?.data)
      ? netJson.data
      : Array.isArray(netJson?.data?.networks)
        ? netJson.data.networks
        : Array.isArray(netJson?.results)
          ? netJson.results
          : Array.isArray(netJson)
            ? netJson
            : [];
    const normalized = normalizeNetworkList(rawList);
    if (normalized.length > 0) {
      cachedNetworks = { items: normalized, fetchedAt: now };
      return normalized;
    }
  } else if (netResp.status === 401 || netResp.status === 403) {
    const errJson = await netResp.json().catch(() => ({}));
    const detail = extractSasPayErrorMessage(errJson, netResp.status).replace(/\.+$/, '');
    throw new SasPayApiError(
      `Authentification SasPay Sandbox refusée (${netResp.status}) : ${detail}. Vérifiez que SASPAY_SECRET_KEY est une clé secrète Sandbox active (sk_test_...) avec scope PAYIN.`,
      502
    );
  }

  const countriesResp = await fetch(`${baseUrl}/countries/`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });

  if (!countriesResp.ok) {
    const errJson = await countriesResp.json().catch(() => ({}));
    throw new Error(
      `Impossible de récupérer les pays SasPay Sandbox (${countriesResp.status}): ${extractSasPayErrorMessage(errJson, countriesResp.status)}`
    );
  }

  const cJson: any = await countriesResp.json().catch(() => ({}));
  const countriesList: any[] = Array.isArray(cJson?.data)
    ? cJson.data
    : Array.isArray(cJson?.results)
      ? cJson.results
      : Array.isArray(cJson)
        ? cJson
        : [];

  const beninEntry = countriesList.find(
    (entry) =>
      String(entry?.iso_code || entry?.code || entry?.country_code || '')
        .trim()
        .toUpperCase() === 'BJ'
  );

  if (beninEntry && Array.isArray(beninEntry.networks)) {
    const items = normalizeNetworkList(beninEntry.networks);
    if (items.length > 0) {
      cachedNetworks = { items, fetchedAt: now };
      return items;
    }
  }

  if (beninEntry?.id) {
    const detailResp = await fetch(
      `${baseUrl}/countries/${encodeURIComponent(String(beninEntry.id))}/`,
      {
        method: 'GET',
        headers: authHeaders,
        signal: AbortSignal.timeout(10000),
      }
    );
    if (detailResp.ok) {
      const dJson: any = await detailResp.json().catch(() => ({}));
      const dData = dJson?.data || dJson;
      const rawDetailNets = Array.isArray(dData?.networks) ? dData.networks : [];
      const items = normalizeNetworkList(rawDetailNets);
      if (items.length > 0) {
        cachedNetworks = { items, fetchedAt: now };
        return items;
      }
    }
  }

  throw new Error(
    'Aucun réseau Mobile Money actif retourné pour le Bénin (BJ / XOF) par SasPay Sandbox.'
  );
}

export async function createSasPaySoftpayPayment(
  input: SasPaySoftpayInput
): Promise<SasPaySoftpayResult> {
  const { baseUrl, secretKey, country, currency } = getSasPayConfig();
  if (!secretKey) {
    throw new SasPayApiError(
      'Clé API SasPay manquante côté serveur (SASPAY_SECRET_KEY). Configurez votre clé Sandbox dans les variables d’environnement.',
      503
    );
  }

  if (!Number.isFinite(input.amountXof) || input.amountXof <= 0) {
    throw new SasPayApiError('Montant XOF invalide pour la création de transaction SasPay.', 400);
  }

  const normalizedPhone = normalizeBeninPhone(input.customer.phone);
  const amountDecimal = Number(input.amountXof).toFixed(2);

  const response = await fetch(`${baseUrl}/payments/softpay/`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      amount: amountDecimal,
      currency,
      country,
      network: input.network,
      description: input.description,
      customer: {
        email: input.customer.email,
        first_name: input.customer.firstName,
        last_name: input.customer.lastName,
        phone: normalizedPhone,
      },
      metadata: {
        school_id: String(input.metadata.schoolId),
        invoice_number: input.metadata.invoiceNumber,
        plan_key: input.metadata.planKey,
        billing_cycle: input.metadata.billingCycle,
      },
    }),
    signal: AbortSignal.timeout(15000),
  });

  const json: any = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) {
    const detail = extractSasPayErrorMessage(json, response.status).replace(/\.+$/, '');
    throw new SasPayApiError(
      `Authentification SasPay Sandbox refusée (${response.status}) : ${detail}. Vérifiez votre clé Sandbox SASPAY_SECRET_KEY (sk_test_...) côté serveur.`,
      502
    );
  }
  if (!response.ok || json?.success === false) {
    throw new SasPayApiError(extractSasPayErrorMessage(json, response.status), 400);
  }

  const data = json?.data && typeof json.data === 'object' ? json.data : json;
  const paymentId = String(data?.id || data?.payment_id || '').trim();
  if (!paymentId) {
    throw new Error('Réponse SasPay Softpay invalide : identifiant de transaction absent.');
  }

  const rawStatus = String(data?.status || 'PENDING');
  const status: 'PENDING' | 'FAILED' =
    normalizeSasPayStatus(rawStatus) === 'FAILED' ? 'FAILED' : 'PENDING';

  return {
    paymentId,
    reference: String(data?.reference || input.metadata.invoiceNumber),
    rawStatus,
    status,
    message: String(data?.message || 'Demande Mobile Money envoyée sur le téléphone.'),
    instructions: String(data?.instructions || ''),
    checkoutUrl: String(data?.checkout_url || ''),
    raw: json,
  };
}

export async function verifySasPayPayment(externalPaymentId: string): Promise<SasPayVerifyResult> {
  const { baseUrl, secretKey } = getSasPayConfig();
  if (!secretKey) {
    throw new SasPayApiError('Clé API SasPay manquante côté serveur (SASPAY_SECRET_KEY).', 503);
  }

  const cleanId = String(externalPaymentId || '').trim();
  if (!cleanId) {
    throw new SasPayApiError('Identifiant de transaction SasPay requis pour vérification.', 400);
  }

  const response = await fetch(
    `${baseUrl}/payments/${encodeURIComponent(cleanId)}/verify/`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    }
  );

  const json: any = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) {
    const detail = extractSasPayErrorMessage(json, response.status).replace(/\.+$/, '');
    throw new SasPayApiError(
      `Authentification SasPay Sandbox refusée (${response.status}) : ${detail}. Vérifiez SASPAY_SECRET_KEY.`,
      502
    );
  }
  if (!response.ok || json?.success === false) {
    throw new SasPayApiError(extractSasPayErrorMessage(json, response.status), 502);
  }

  const data = json?.data && typeof json.data === 'object' ? json.data : json;
  const rawStatus = String(data?.status || 'PENDING');

  return {
    paymentId: String(data?.id || cleanId),
    reference: String(data?.reference || ''),
    rawStatus,
    status: normalizeSasPayStatus(rawStatus),
    amount: Number(data?.amount || 0),
    currency: String(data?.currency || 'XOF').toUpperCase(),
    country: String(data?.country || 'BJ').toUpperCase(),
    network: String(data?.network || ''),
    raw: json,
  };
}

export function verifySasPayWebhookSignature(
  headers: Record<string, string | string[] | undefined>,
  rawBody: Buffer | string | undefined
): { valid: boolean; reason?: string } {
  const { webhookSecret } = getSasPayConfig();
  if (!webhookSecret) {
    return { valid: false, reason: 'SASPAY_WEBHOOK_SECRET non configuré côté serveur.' };
  }

  const getHeader = (name: string): string => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? String(val[0] || '').trim() : String(val || '').trim();
  };

  const signature = getHeader('x-webhook-signature')
    .toLowerCase()
    .replace(/^sha256=/, '');
  const timestampHeader = getHeader('x-webhook-timestamp');

  if (!signature || !timestampHeader) {
    return { valid: false, reason: 'En-têtes X-Webhook-Signature ou X-Webhook-Timestamp manquants.' };
  }

  const parsedTs = Number.parseInt(timestampHeader, 10);
  if (!Number.isFinite(parsedTs)) {
    return { valid: false, reason: 'Horodatage webhook invalide.' };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - parsedTs) > 300) {
    return { valid: false, reason: 'Horodatage webhook expiré (> 300s).' };
  }

  if (
    !rawBody ||
    (typeof rawBody === 'string' && rawBody.length === 0) ||
    (Buffer.isBuffer(rawBody) && rawBody.length === 0)
  ) {
    return { valid: false, reason: 'Corps brut de la requête webhook vide.' };
  }

  const rawBodyString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const signedPayload = `${timestampHeader}.${rawBodyString}`;
  const expectedHex = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload, 'utf8')
    .digest('hex')
    .toLowerCase();

  const receivedBuf = Buffer.from(signature, 'utf8');
  const expectedBuf = Buffer.from(expectedHex, 'utf8');

  if (receivedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(receivedBuf, expectedBuf)) {
    return { valid: false, reason: 'Signature HMAC-SHA256 du webhook invalide.' };
  }

  return { valid: true };
}
