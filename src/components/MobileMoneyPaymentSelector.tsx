import React from 'react';
import {
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import {
  SasPayNetwork,
  SasPayPaymentRecord,
  SasPayTxStatus,
} from '../lib/saspay.ts';
import { AlertBanner, Button, inputBaseClass } from './ui/DesignSystem.tsx';

export interface ActiveSasPayTransaction {
  payment: SasPayPaymentRecord;
  providerStatus: SasPayTxStatus;
  infoMessage?: string;
}

interface MobileMoneyPaymentSelectorProps {
  lang: 'fr' | 'en';
  networks: SasPayNetwork[];
  networksLoading: boolean;
  networksError: string | null;
  networksWarning?: string | null;
  selectedNetwork: string;
  onSelectNetwork: (code: string) => void;
  payerPhone: string;
  onChangePayerPhone: (phone: string) => void;
  onRefreshNetworks: () => void;
  activeTransaction: ActiveSasPayTransaction | null;
  verifyingId: number | null;
  onVerifyStatus: (paymentId: number) => void;
  onSyncWebhook: (paymentId: number) => void;
  onRetryPayment: () => void;
  onCloseModal?: () => void;
}

function getNetworkAccent(code: string) {
  const lower = code.toLowerCase();
  if (lower.includes('mtn')) {
    return {
      badge: 'MTN MoMo',
      dot: 'bg-amber-400',
      ring: 'border-amber-400 bg-amber-50/70 dark:bg-amber-950/30',
    };
  }
  if (lower.includes('moov')) {
    return {
      badge: 'Moov Money',
      dot: 'bg-sky-500',
      ring: 'border-sky-500 bg-sky-50/70 dark:bg-sky-950/30',
    };
  }
  return {
    badge: 'Mobile Money BJ',
    dot: 'bg-emerald-500',
    ring: 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30',
  };
}

export const MobileMoneyPaymentSelector: React.FC<MobileMoneyPaymentSelectorProps> = ({
  lang,
  networks,
  networksLoading,
  networksError,
  networksWarning,
  selectedNetwork,
  onSelectNetwork,
  payerPhone,
  onChangePayerPhone,
  onRefreshNetworks,
  activeTransaction,
  verifyingId,
  onVerifyStatus,
  onSyncWebhook,
  onRetryPayment,
  onCloseModal,
}) => {
  // Dynamic transaction status tracker: PENDING / SUCCESS / FAILED
  if (activeTransaction) {
    const { payment, providerStatus, infoMessage } = activeTransaction;
    const isVerifying = verifyingId === payment.id;

    return (
      <div className="space-y-4">
        {providerStatus === 'PENDING' && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2.5 text-amber-900 dark:text-amber-200">
            <div className="flex items-center gap-2 font-bold text-sm">
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              <span>
                {lang === 'fr'
                  ? 'STATUT : PENDING — En attente de confirmation Mobile Money'
                  : 'STATUS: PENDING — Waiting for Mobile Money confirmation'}
              </span>
            </div>
            <p className="leading-relaxed text-xs">{infoMessage}</p>
            <div className="font-mono-tabular text-[11px] space-y-0.5 text-amber-800 dark:text-amber-300">
              <p>
                {lang === 'fr' ? 'Facture' : 'Invoice'} : {payment.invoiceNumber}
              </p>
              <p>ID SasPay : {payment.externalPaymentId || payment.paymentReference}</p>
              <p>
                {lang === 'fr' ? 'Réseau / Téléphone' : 'Network / Phone'} : {payment.network} ·{' '}
                {payment.payerPhone}
              </p>
            </div>
          </div>
        )}

        {providerStatus === 'SUCCESS' && (
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 space-y-2 text-emerald-900 dark:text-emerald-200">
            <div className="flex items-center gap-2 font-bold text-sm">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {lang === 'fr'
                  ? 'STATUT : SUCCESS — Paiement confirmé & Abonnement activé'
                  : 'STATUS: SUCCESS — Payment confirmed & Subscription active'}
              </span>
            </div>
            <p className="leading-relaxed text-xs">{infoMessage}</p>
            <p className="font-mono-tabular text-[11px]">
              {lang === 'fr' ? 'Facture' : 'Invoice'} : {payment.invoiceNumber}
            </p>
          </div>
        )}

        {providerStatus === 'FAILED' && (
          <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-4 space-y-2 text-red-900 dark:text-red-200">
            <div className="flex items-center gap-2 font-bold text-sm">
              <XCircle className="h-4 w-4 shrink-0" />
              <span>
                {lang === 'fr'
                  ? 'STATUT : FAILED — Transaction refusée ou expirée'
                  : 'STATUS: FAILED — Transaction declined or expired'}
              </span>
            </div>
            <p className="leading-relaxed text-xs">{infoMessage}</p>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          {providerStatus === 'PENDING' && (
            <>
              <Button
                variant="outline"
                disabled={isVerifying}
                onClick={() => onSyncWebhook(payment.id)}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>
                  {lang === 'fr' ? 'Synchroniser Webhook' : 'Sync Webhook'}
                </span>
              </Button>
              <Button
                variant="primary"
                disabled={isVerifying}
                onClick={() => onVerifyStatus(payment.id)}
              >
                {isVerifying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>
                  {lang === 'fr' ? 'Vérifier le statut (API)' : 'Verify Status (API)'}
                </span>
              </Button>
            </>
          )}

          {providerStatus === 'FAILED' && (
            <Button variant="primary" onClick={onRetryPayment}>
              {lang === 'fr' ? 'Réessayer un paiement' : 'Try Again'}
            </Button>
          )}

          {onCloseModal && (
            <Button variant="outline" onClick={onCloseModal}>
              {lang === 'fr' ? 'Fermer' : 'Close'}
            </Button>
          )}
        </div>
      </div>
    );
  }

  // Mobile Money network selector cards + Benin phone number input
  return (
    <div className="space-y-3 rounded-xl border border-blue-200/80 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#082F5E] dark:text-blue-300">
          <Smartphone className="h-3.5 w-3.5" />
          <span>SasPay Softpay · Bénin (BJ / XOF · Sandbox)</span>
        </span>
        <button
          type="button"
          onClick={onRefreshNetworks}
          disabled={networksLoading}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0068C9] hover:underline cursor-pointer disabled:opacity-60"
        >
          {networksLoading && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>
            {networksLoading
              ? lang === 'fr'
                ? 'Chargement...'
                : 'Loading...'
              : lang === 'fr'
                ? 'Actualiser réseaux'
                : 'Refresh networks'}
          </span>
        </button>
      </div>

      {networksError && <AlertBanner type="error">{networksError}</AlertBanner>}
      {!networksError && networksWarning && (
        <AlertBanner type="info">{networksWarning}</AlertBanner>
      )}

      <div>
        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-2">
          {lang === 'fr'
            ? 'Choisissez votre réseau Mobile Money (Bénin BJ / XOF) *'
            : 'Choose your Mobile Money network (Benin BJ / XOF) *'}
        </label>

        {networks.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-3 text-center text-[11px] text-slate-500">
            {networksLoading
              ? lang === 'fr'
                ? 'Récupération des opérateurs SasPay...'
                : 'Loading SasPay networks...'
              : lang === 'fr'
                ? 'Aucun réseau disponible.'
                : 'No network available.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {networks.map((net) => {
              const selected = selectedNetwork === net.code;
              const accent = getNetworkAccent(net.code);
              return (
                <button
                  key={net.code}
                  type="button"
                  onClick={() => onSelectNetwork(net.code)}
                  className={`flex flex-col items-start rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                    selected
                      ? `${accent.ring} ring-1 ring-[#0068C9]/40`
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-900 dark:text-white">
                      <span className={`h-2 w-2 rounded-full ${accent.dot}`} />
                      <span className="truncate">{net.name}</span>
                    </span>
                    {selected && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0068C9]" />
                    )}
                  </div>
                  <span className="mt-1 font-mono-tabular text-[10px] text-slate-500 dark:text-slate-400">
                    {net.code} · {net.country}/{net.currency}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <label className="block font-semibold text-slate-700 dark:text-slate-300 mb-1">
          {lang === 'fr'
            ? 'Numéro Mobile Money Bénin (+229) *'
            : 'Benin Mobile Money Phone (+229) *'}
        </label>
        <input
          required
          type="tel"
          value={payerPhone}
          onChange={(e) => onChangePayerPhone(e.target.value)}
          placeholder="+229 01 97 00 00 00"
          className={inputBaseClass}
        />
      </div>
    </div>
  );
};
