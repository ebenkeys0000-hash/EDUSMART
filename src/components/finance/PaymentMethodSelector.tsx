import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import {
  fetchSasPayAvailableNetworks,
  SasPayInitiateResponse,
  SasPayNetwork,
  SasPayPaymentRecord,
  SasPayTxStatus,
  SasPayVerifyStatusResponse,
  syncSasPayTransactionViaWebhook,
  triggerSasPayMobileMoneyProcess,
  verifySasPayTransactionStatus,
} from '../../lib/saspay.ts';
import { AlertBanner, Button, inputBaseClass } from '../ui/DesignSystem.tsx';

export interface ActiveSasPayTransaction {
  payment: SasPayPaymentRecord;
  providerStatus: SasPayTxStatus;
  infoMessage?: string;
}

interface PaymentMethodSelectorProps {
  lang?: 'fr' | 'en';
  planKey?: string;
  billingCycle?: 'monthly' | 'annual';
  amountLabel?: string;
  networks?: SasPayNetwork[];
  networksLoading?: boolean;
  networksError?: string | null;
  networksWarning?: string | null;
  saspayConfigured?: boolean;
  selectedNetwork?: string;
  onSelectNetwork?: (code: string) => void;
  payerPhone?: string;
  onChangePayerPhone?: (phone: string) => void;
  explicitAuthorization?: boolean;
  onChangeExplicitAuthorization?: (checked: boolean) => void;
  onRefreshNetworks?: () => void;
  onInitiated?: (response: SasPayInitiateResponse) => void;
  onVerified?: (response: SasPayVerifyStatusResponse) => void;
  onError?: (message: string) => void;
  onCancel?: () => void;
  activeTransaction?: ActiveSasPayTransaction | null;
  onChangeActiveTransaction?: (tx: ActiveSasPayTransaction | null) => void;
  submitLabel?: string;
}

function getNetworkAccent(code: string) {
  const lower = code.toLowerCase();
  if (lower.includes('mtn')) {
    return {
      dot: 'bg-amber-400',
      ring: 'border-amber-400 bg-amber-50/70 dark:bg-amber-950/30',
    };
  }
  if (lower.includes('moov')) {
    return {
      dot: 'bg-sky-500',
      ring: 'border-sky-500 bg-sky-50/70 dark:bg-sky-950/30',
    };
  }
  return {
    dot: 'bg-emerald-500',
    ring: 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30',
  };
}

function createClientIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const PaymentMethodSelector: React.FC<PaymentMethodSelectorProps> = ({
  lang = 'fr',
  planKey = 'college',
  billingCycle = 'monthly',
  amountLabel,
  networks: externalNetworks,
  networksLoading: externalLoading,
  networksError: externalError,
  networksWarning: externalWarning,
  saspayConfigured: externalConfigured,
  selectedNetwork: externalSelectedNetwork,
  onSelectNetwork,
  payerPhone: externalPayerPhone,
  onChangePayerPhone,
  explicitAuthorization: externalExplicitAuth,
  onChangeExplicitAuthorization,
  onRefreshNetworks,
  onInitiated,
  onVerified,
  onError,
  onCancel,
  activeTransaction: externalActiveTx,
  onChangeActiveTransaction,
  submitLabel,
}) => {
  const [internalNetworks, setInternalNetworks] = useState<SasPayNetwork[]>([]);
  const [internalLoading, setInternalLoading] = useState(false);
  const [internalError, setInternalError] = useState<string | null>(null);
  const [internalWarning, setInternalWarning] = useState<string | null>(null);
  const [internalConfigured, setInternalConfigured] = useState(true);
  const [internalSelectedNetwork, setInternalSelectedNetwork] = useState('');
  const [internalPhone, setInternalPhone] = useState('+229');
  const [internalExplicitAuth, setInternalExplicitAuth] = useState(false);
  const [internalActiveTx, setInternalActiveTx] = useState<ActiveSasPayTransaction | null>(null);

  const [initiating, setInitiating] = useState(false);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(createClientIdempotencyKey);
  const pollTimerRef = useRef<number | null>(null);

  const networks = externalNetworks ?? internalNetworks;
  const networksLoading = externalLoading ?? internalLoading;
  const networksError = externalError !== undefined ? externalError : internalError;
  const networksWarning = externalWarning !== undefined ? externalWarning : internalWarning;
  const saspayConfigured = externalConfigured !== undefined ? externalConfigured : internalConfigured;
  const selectedNetwork = externalSelectedNetwork ?? internalSelectedNetwork;
  const payerPhone = externalPayerPhone ?? internalPhone;
  const explicitAuth = externalExplicitAuth ?? internalExplicitAuth;
  const activeTx = externalActiveTx !== undefined ? externalActiveTx : internalActiveTx;

  const setActiveTx = useCallback(
    (next: ActiveSasPayTransaction | null) => {
      if (onChangeActiveTransaction) {
        onChangeActiveTransaction(next);
      } else {
        setInternalActiveTx(next);
      }
    },
    [onChangeActiveTransaction]
  );

  const selectNetwork = useCallback(
    (code: string) => {
      if (onSelectNetwork) {
        onSelectNetwork(code);
      } else {
        setInternalSelectedNetwork(code);
      }
    },
    [onSelectNetwork]
  );

  const updatePhone = (val: string) => {
    if (onChangePayerPhone) {
      onChangePayerPhone(val);
    } else {
      setInternalPhone(val);
    }
  };

  const updateExplicitAuth = (checked: boolean) => {
    if (onChangeExplicitAuthorization) {
      onChangeExplicitAuthorization(checked);
    } else {
      setInternalExplicitAuth(checked);
    }
  };

  const loadNetworksFromBackend = useCallback(async () => {
    if (onRefreshNetworks) {
      onRefreshNetworks();
      return;
    }
    setInternalLoading(true);
    setInternalError(null);
    setInternalWarning(null);
    try {
      const res = await fetchSasPayAvailableNetworks();
      const list = res.networks || [];
      setInternalNetworks(list);
      setInternalConfigured(res.configured !== false);
      if (res.warning) {
        setInternalWarning(res.warning);
      }
      if (list.length > 0 && !list.some((n) => n.code === selectedNetwork)) {
        selectNetwork(list[0].code);
      }
    } catch (err: any) {
      setInternalError(
        err?.message ||
          (lang === 'fr'
            ? 'Impossible de récupérer les réseaux Mobile Money depuis le backend.'
            : 'Unable to load Mobile Money networks from backend.')
      );
    } finally {
      setInternalLoading(false);
    }
  }, [lang, onRefreshNetworks, selectNetwork, selectedNetwork]);

  // Self-load networks on mount if parent did not supply them
  useEffect(() => {
    if (externalNetworks === undefined) {
      void loadNetworksFromBackend();
    }
  }, [externalNetworks, loadNetworksFromBackend]);

  const verifyStatus = useCallback(
    async (paymentId: number, silent = false, useWebhookSync = false) => {
      if (!silent) setVerifyingId(paymentId);
      try {
        const res = useWebhookSync
          ? await syncSasPayTransactionViaWebhook(paymentId)
          : await verifySasPayTransactionStatus(paymentId);

        setActiveTx({
          payment: res.payment,
          providerStatus: res.providerStatus,
          infoMessage:
            res.providerStatus === 'SUCCESS'
              ? lang === 'fr'
                ? 'Paiement confirmé (SUCCESS) ! Votre abonnement EDUSMART est maintenant actif.'
                : 'Payment confirmed (SUCCESS)! Your EDUSMART subscription is now active.'
              : res.providerStatus === 'FAILED'
                ? res.error ||
                  (lang === 'fr'
                    ? 'Transaction échouée ou annulée (FAILED). Vous pouvez réessayer.'
                    : 'Transaction failed or cancelled (FAILED). You may retry.')
                : lang === 'fr'
                  ? 'Transaction en attente de validation sur votre téléphone (PENDING)...'
                  : 'Transaction waiting for mobile confirmation (PENDING)...',
        });

        onVerified?.(res);
      } catch (err: any) {
        if (!silent) {
          const msg = err?.message || 'Erreur lors de la vérification du statut SasPay.';
          setLocalError(msg);
          onError?.(msg);
        }
      } finally {
        if (!silent) setVerifyingId(null);
      }
    },
    [lang, onError, onVerified, setActiveTx]
  );

  // Automatic polling while an active transaction is PENDING
  useEffect(() => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    if (!activeTx || activeTx.providerStatus !== 'PENDING') {
      return;
    }

    const targetId = activeTx.payment.id;
    let attempts = 0;
    pollTimerRef.current = window.setInterval(() => {
      attempts += 1;
      if (attempts > 30) {
        if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
        return;
      }
      void verifyStatus(targetId, true, false);
    }, 4000);

    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [activeTx, verifyStatus]);

  const handleInitiatePayment = async () => {
    if (initiating || !saspayConfigured || !selectedNetwork || !payerPhone.trim() || !explicitAuth) {
      return;
    }

    setLocalError(null);
    setInitiating(true);
    try {
      const res = await triggerSasPayMobileMoneyProcess({
        planKey,
        billingCycle,
        network: selectedNetwork,
        payerPhone,
        explicitAuthorization: explicitAuth,
        clientIdempotencyKey: idempotencyKey,
      });

      const status: SasPayTxStatus =
        res.providerStatus === 'FAILED'
          ? 'FAILED'
          : res.providerStatus === 'SUCCESS'
            ? 'SUCCESS'
            : 'PENDING';

      setActiveTx({
        payment: res.payment,
        providerStatus: status,
        infoMessage:
          res.instructions ||
          res.softpayMessage ||
          res.message ||
          (lang === 'fr'
            ? 'Validez la demande Mobile Money sur votre téléphone. L’abonnement sera activé uniquement après confirmation SUCCESS.'
            : 'Confirm the Mobile Money prompt on your phone. Subscription activates strictly after SUCCESS confirmation.'),
      });

      onInitiated?.(res);
    } catch (err: any) {
      const msg =
        err?.message ||
        (lang === 'fr'
          ? "Échec de l'initiation du paiement Mobile Money SasPay."
          : 'Failed to initiate SasPay Mobile Money payment.');
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setInitiating(false);
    }
  };

  if (activeTx) {
    const { payment, providerStatus, infoMessage } = activeTx;
    const isVerifying = verifyingId === payment.id;

    return (
      <div className="space-y-4">
        {localError && <AlertBanner type="error">{localError}</AlertBanner>}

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
                onClick={() => void verifyStatus(payment.id, false, true)}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>{lang === 'fr' ? 'Synchroniser Webhook' : 'Sync Webhook'}</span>
              </Button>
              <Button
                variant="primary"
                disabled={isVerifying}
                onClick={() => void verifyStatus(payment.id, false, false)}
              >
                {isVerifying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>{lang === 'fr' ? 'Vérifier le statut (API)' : 'Verify Status (API)'}</span>
              </Button>
            </>
          )}

          {providerStatus === 'FAILED' && (
            <Button
              variant="primary"
              onClick={() => {
                setActiveTx(null);
                setLocalError(null);
                setIdempotencyKey(createClientIdempotencyKey());
              }}
            >
              {lang === 'fr' ? 'Réessayer un paiement' : 'Try Again'}
            </Button>
          )}

          {onCancel && (
            <Button variant="outline" onClick={onCancel}>
              {lang === 'fr' ? 'Fermer' : 'Close'}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {localError && <AlertBanner type="error">{localError}</AlertBanner>}

      <div className="space-y-3 rounded-xl border border-blue-200/80 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[#082F5E] dark:text-blue-300">
            <Smartphone className="h-3.5 w-3.5" />
            <span>SasPay Softpay · Bénin (BJ / XOF · Sandbox)</span>
          </span>
          <button
            type="button"
            onClick={() => void loadNetworksFromBackend()}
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
          <AlertBanner type="warning">{networksWarning}</AlertBanner>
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
                    onClick={() => selectNetwork(net.code)}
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
                      {selected && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#0068C9]" />}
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
            onChange={(e) => updatePhone(e.target.value)}
            placeholder="+229 01 97 00 00 00"
            className={inputBaseClass}
          />
        </div>
      </div>

      <label className="flex items-start gap-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 cursor-pointer">
        <input
          type="checkbox"
          checked={explicitAuth}
          onChange={(e) => updateExplicitAuth(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#082F5E]"
        />
        <span className="text-[11px] leading-relaxed text-slate-800 dark:text-slate-200">
          <strong>{lang === 'fr' ? 'Autorisation explicite :' : 'Explicit authorization:'}</strong>{' '}
          {amountLabel
            ? lang === 'fr'
              ? `Je confirme souhaiter initier ce paiement Mobile Money de ${amountLabel}.`
              : `I explicitly authorize initiating this Mobile Money payment of ${amountLabel}.`
            : lang === 'fr'
              ? 'Je confirme souhaiter initier cette demande de paiement Mobile Money SasPay Sandbox.'
              : 'I explicitly authorize initiating this SasPay Sandbox Mobile Money payment request.'}
        </span>
      </label>

      <div className="flex justify-end gap-2.5 pt-1">
        {onCancel && (
          <Button variant="outline" onClick={onCancel}>
            {lang === 'fr' ? 'Annuler' : 'Cancel'}
          </Button>
        )}
        <Button
          type="button"
          variant="primary"
          disabled={
            initiating ||
            !saspayConfigured ||
            !explicitAuth ||
            !selectedNetwork ||
            !payerPhone.trim()
          }
          onClick={() => void handleInitiatePayment()}
        >
          {initiating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          <span>
            {initiating
              ? lang === 'fr'
                ? 'Initiation en cours...'
                : 'Initiating...'
              : !saspayConfigured
                ? lang === 'fr'
                  ? 'Clé SASPAY_SECRET_KEY Sandbox requise'
                  : 'Valid SASPAY_SECRET_KEY Required'
                : submitLabel ||
                  (lang === 'fr' ? 'Payer via SasPay Sandbox' : 'Pay via SasPay Sandbox')}
          </span>
        </Button>
      </div>
    </div>
  );
};

export default PaymentMethodSelector;
