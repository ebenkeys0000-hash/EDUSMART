import { apiRequest } from './api.ts';

export type SasPayTxStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface SasPayNetwork {
  code: string;
  name: string;
  country: string;
  currency: string;
}

export interface SasPayPaymentRecord {
  id: number;
  planKey: string;
  billingCycle: string;
  amountXof: number;
  discountAmountXof: number;
  paymentMethod: string;
  gateway?: string;
  paymentReference: string;
  externalPaymentId?: string;
  network?: string;
  payerPhone?: string;
  providerStatus?: SasPayTxStatus | string;
  invoiceNumber: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  paidAt: string;
  activatedAt?: string;
  notes: string;
  createdAt?: string;
}

export interface SasPayNetworksResponse {
  country: 'BJ' | string;
  currency: 'XOF' | string;
  sandboxOnly: boolean;
  configured?: boolean;
  source?: 'saspay_api' | 'fallback_bj';
  warning?: string | null;
  diagnostic?: {
    baseUrl: string;
    sandboxOnly: boolean;
    hasSecretKey: boolean;
    secretKeyFormat: string;
    hasWebhookSecret: boolean;
  };
  networks: SasPayNetwork[];
}

export interface SasPayInitiatePayload {
  planKey: string;
  billingCycle: 'monthly' | 'annual';
  network: string;
  payerPhone: string;
  explicitAuthorization: boolean;
  clientIdempotencyKey: string;
}

export interface SasPayInitiateResponse {
  payment: SasPayPaymentRecord;
  providerStatus: SasPayTxStatus;
  softpayMessage?: string;
  instructions?: string;
  checkoutUrl?: string;
  webhookEndpoint?: string;
  alreadyInitiated?: boolean;
  firestoreSynced?: boolean;
  message?: string;
}

export interface SasPayVerifyStatusResponse {
  payment: SasPayPaymentRecord;
  school?: any;
  subscriptionState?: any;
  providerStatus: SasPayTxStatus;
  activated?: boolean;
  alreadyActivated?: boolean;
  firestoreSynced?: boolean;
  error?: string;
}

/**
 * Récupère les réseaux Mobile Money disponibles au Bénin (BJ / XOF) via le backend EDUSMART.
 */
export async function fetchSasPayAvailableNetworks(): Promise<SasPayNetworksResponse> {
  return apiRequest<SasPayNetworksResponse>('/api/subscriptions/saspay/networks');
}

/**
 * Déclenche le processus de paiement Mobile Money SasPay via le contrôleur backend webhooks.ts
 * (`/api/webhooks/saspay/trigger`), sans jamais exposer de clé secrète côté client.
 */
export async function triggerSasPayMobileMoneyProcess(
  payload: SasPayInitiatePayload
): Promise<SasPayInitiateResponse> {
  return apiRequest<SasPayInitiateResponse>('/api/webhooks/saspay/trigger', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/**
 * Vérifie dynamiquement le statut d'une transaction SasPay (`PENDING`, `SUCCESS` ou `FAILED`)
 * via l'API backend (`/api/subscriptions/saspay/verify/:paymentId`).
 */
export async function verifySasPayTransactionStatus(
  paymentId: number | string
): Promise<SasPayVerifyStatusResponse> {
  const cleanId = encodeURIComponent(String(paymentId).trim());
  return apiRequest<SasPayVerifyStatusResponse>(`/api/subscriptions/saspay/verify/${cleanId}`);
}

/**
 * Déclenche une resynchronisation serveur signée via `src/server/routes/webhooks.ts`
 * pour vérifier l'état réel auprès de SasPay Sandbox et activer l'abonnement uniquement sur SUCCESS.
 */
export async function syncSasPayTransactionViaWebhook(
  paymentId: number | string
): Promise<SasPayVerifyStatusResponse> {
  const cleanId = encodeURIComponent(String(paymentId).trim());
  return apiRequest<SasPayVerifyStatusResponse>(`/api/webhooks/saspay/sync/${cleanId}`, {
    method: 'POST',
  });
}
