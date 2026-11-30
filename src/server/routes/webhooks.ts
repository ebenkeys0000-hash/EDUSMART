import crypto from 'node:crypto';
import { Router, Request, Response } from 'express';
import { and, desc, eq, ne, or } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { schools, subscriptionPayments } from '../../db/schema.ts';
import { generateCode } from '../../lib/auth-crypto.ts';
import {
  BillingCycle,
  computeAnnualPricing,
  normalizePlanKey,
} from '../../lib/subscriptionCatalog.ts';
import { AuthRequest, requireAuth, requireRole, requireSchool } from '../../middleware/auth.ts';
import { logActivity } from '../helpers.ts';
import {
  createSasPaySoftpayPayment,
  DEFAULT_BJ_MOBILE_MONEY_NETWORKS,
  fetchSasPayBeninNetworks,
  normalizeBeninPhone,
  normalizeSasPayStatus,
  SasPayApiError,
  verifySasPayPayment,
  verifySasPayWebhookSignature,
} from '../saspayService.ts';
import {
  activateSchoolSubscriptionFromPayment,
  getPlanFromDb,
  markSubscriptionPaymentFailed,
  syncSchoolSubscriptionStatus,
} from '../subscriptionService.ts';
import { syncSubscriptionPaymentToFirestore } from '../firebasePaymentsSync.ts';
import {
  enrichSubscriptionPayment,
  formatSasPayNotes,
  parseSasPayMeta,
} from '../saspayMetadata.ts';

const router = Router();

/**
 * Initie une transaction SasPay Softpay (Sandbox BJ / XOF) de manière idempotente et sécurisée.
 * Ne considère jamais un HTTP 201 comme une confirmation de paiement.
 */
export async function initiateSasPaySoftpayForSchool(req: AuthRequest, res: Response) {
  try {
    const { school } = await syncSchoolSubscriptionStatus(req.school!);
    const {
      planKey,
      billingCycle = 'monthly',
      network,
      payerPhone,
      explicitAuthorization = false,
      clientIdempotencyKey = '',
    } = req.body || {};

    if (explicitAuthorization !== true) {
      return res.status(400).json({
        error:
          "Autorisation explicite requise. Aucun prélèvement n'est lancé sans votre confirmation.",
      });
    }

    if (!planKey || !network || !payerPhone) {
      return res.status(400).json({
        error: 'Forfait, réseau Mobile Money (Bénin) et numéro de téléphone requis.',
      });
    }

    const normalizedPhone = normalizeBeninPhone(String(payerPhone));
    const cleanNetwork = String(network).trim();

    let availableNetworks = DEFAULT_BJ_MOBILE_MONEY_NETWORKS;
    try {
      availableNetworks = await fetchSasPayBeninNetworks();
    } catch {
      // Allow validation against BJ default network codes if SasPay /networks requires live key;
      // createSasPaySoftpayPayment below still requires valid SASPAY_SECRET_KEY.
    }

    const matchedNetwork =
      availableNetworks.find((n) => n.code === cleanNetwork) ||
      DEFAULT_BJ_MOBILE_MONEY_NETWORKS.find((n) => n.code === cleanNetwork);

    if (!matchedNetwork) {
      return res.status(400).json({
        error: `Réseau Mobile Money "${cleanNetwork}" non supporté pour le Bénin (BJ / XOF).`,
      });
    }

    const plan = await getPlanFromDb(String(planKey));
    const cycle: BillingCycle = billingCycle === 'annual' ? 'annual' : 'monthly';
    const pricing = computeAnnualPricing(plan.monthlyPriceXof, plan.annualDiscountPercent);
    const amountXof = cycle === 'annual' ? plan.annualPriceXof : plan.monthlyPriceXof;
    const discountAmountXof = cycle === 'annual' ? pricing.savingsXof : 0;

    const cleanClientKey = String(clientIdempotencyKey || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 80);
    const scopedIdempotencyKey = cleanClientKey
      ? `edusmart-${school.id}-${cleanClientKey}`
      : `edusmart-${school.id}-${crypto.randomUUID()}`;

    const recentSasPayRows = await db
      .select()
      .from(subscriptionPayments)
      .where(
        and(
          eq(subscriptionPayments.schoolId, school.id),
          eq(subscriptionPayments.paymentMethod, 'saspay_momo')
        )
      )
      .orderBy(desc(subscriptionPayments.id))
      .limit(25);

    const enrichedRecent = recentSasPayRows.map(enrichSubscriptionPayment);

    if (cleanClientKey) {
      const existingByKey = enrichedRecent.find((p) => p.idempotencyKey === scopedIdempotencyKey);
      if (existingByKey) {
        return res.status(200).json({
          payment: existingByKey,
          providerStatus: existingByKey.providerStatus || 'PENDING',
          webhookEndpoint: '/api/webhooks/saspay',
          alreadyInitiated: true,
          message: 'Demande de paiement déjà initiée. Vérifiez le statut de la transaction.',
        });
      }
    }

    const twoMinutesAgo = Date.now() - 2 * 60 * 1000;
    const duplicatePending = enrichedRecent.find((p) => {
      const createdMs = p.createdAt ? new Date(p.createdAt).getTime() : 0;
      return (
        p.status === 'pending' &&
        createdMs >= twoMinutesAgo &&
        p.planKey === normalizePlanKey(plan.planKey) &&
        p.billingCycle === cycle &&
        p.network === cleanNetwork &&
        p.payerPhone === normalizedPhone &&
        Boolean(p.externalPaymentId)
      );
    });

    if (duplicatePending) {
      return res.status(200).json({
        payment: duplicatePending,
        providerStatus: 'PENDING',
        webhookEndpoint: '/api/webhooks/saspay',
        alreadyInitiated: true,
        message:
          'Une transaction Mobile Money identique est déjà en attente de confirmation (PENDING).',
      });
    }

    const today = new Date();
    const periodDays = cycle === 'annual' ? 365 : 30;
    const periodEnd = new Date(today.getTime() + periodDays * 86400 * 1000)
      .toISOString()
      .slice(0, 10);
    const invoiceNumber = `SUB-${today.getFullYear()}-${generateCode(5)}`;

    const fullNameParts = (req.dbUser?.fullName || school.name || 'EDUSMART Admin')
      .trim()
      .split(/\s+/);
    const firstName = fullNameParts[0] || 'EDUSMART';
    const lastName = fullNameParts.slice(1).join(' ') || 'School';

    const softpay = await createSasPaySoftpayPayment({
      amountXof,
      network: cleanNetwork,
      description: `EDUSMART ${plan.nameFr} (${cycle === 'annual' ? 'Annuel -20%' : 'Mensuel'}) — ${invoiceNumber}`,
      idempotencyKey: scopedIdempotencyKey,
      customer: {
        email: req.dbUser?.email || school.email || `school${school.id}@edusmart.app`,
        firstName,
        lastName,
        phone: normalizedPhone,
      },
      metadata: {
        schoolId: school.id,
        invoiceNumber,
        planKey: normalizePlanKey(plan.planKey),
        billingCycle: cycle,
      },
    });

    const initialStatus = softpay.status === 'FAILED' ? 'failed' : 'pending';
    const formattedNotes = formatSasPayNotes(
      `SasPay Sandbox (${matchedNetwork.name} · ${normalizedPhone}) — ${softpay.message}`,
      {
        network: cleanNetwork,
        payerPhone: normalizedPhone,
        idempotencyKey: scopedIdempotencyKey,
        providerStatus: softpay.status,
      }
    );

    const [created] = await db
      .insert(subscriptionPayments)
      .values({
        schoolId: school.id,
        planKey: normalizePlanKey(plan.planKey),
        billingCycle: cycle,
        amountXof,
        discountAmountXof,
        paymentMethod: 'saspay_momo',
        paymentReference: softpay.paymentId || softpay.reference,
        invoiceNumber,
        status: initialStatus,
        authorizedByUserId: req.dbUser!.id,
        authorizedExplicitly: true,
        periodStart: today.toISOString().slice(0, 10),
        periodEnd,
        paidAt: '',
        notes: formattedNotes,
      })
      .returning();

    const firestoreSync = await syncSubscriptionPaymentToFirestore(created, null);

    await logActivity(
      school.id,
      req.dbUser!.fullName,
      'Paiement SasPay initié (PENDING)',
      'subscription',
      `Facture ${invoiceNumber} · ${amountXof} XOF · ${matchedNetwork.name} (${normalizedPhone}) · ID ${softpay.paymentId}`
    );

    return res.status(201).json({
      payment: enrichSubscriptionPayment(created),
      providerStatus: softpay.status,
      softpayMessage: softpay.message,
      instructions: softpay.instructions,
      checkoutUrl: softpay.checkoutUrl,
      webhookEndpoint: '/api/webhooks/saspay',
      firestoreSynced: firestoreSync.synced,
    });
  } catch (error: any) {
    const status = error instanceof SasPayApiError ? error.statusCode : 400;
    const message = error?.message || "Échec de l'initiation du paiement SasPay Mobile Money.";
    console.warn('SasPay Softpay initiation rejected:', message);
    return res.status(status).json({ error: message });
  }
}

/**
 * Vérifie et applique le statut réel d'une transaction SasPay (`PENDING`, `SUCCESS`, `FAILED`).
 */
export async function verifyAndApplySasPayStatus(req: AuthRequest, res: Response) {
  try {
    const param = String(req.params.paymentId || '').trim();
    if (!param) {
      return res.status(400).json({ error: 'Identifiant de paiement requis.' });
    }

    const numericId = /^\d+$/.test(param) ? Number(param) : -1;
    const conditions = [
      eq(subscriptionPayments.paymentReference, param),
      eq(subscriptionPayments.invoiceNumber, param),
    ];
    if (numericId > 0) {
      conditions.push(eq(subscriptionPayments.id, numericId));
    }

    const whereClause =
      req.dbUser?.role === 'super_admin'
        ? or(...conditions)
        : and(eq(subscriptionPayments.schoolId, req.school!.id), or(...conditions));

    const found = await db.select().from(subscriptionPayments).where(whereClause).limit(1);
    if (found.length === 0) {
      return res.status(404).json({ error: 'Transaction introuvable pour cet établissement.' });
    }

    const payment = found[0];
    const enriched = enrichSubscriptionPayment(payment);

    if (payment.status === 'paid' && enriched.activatedAt) {
      const currentSchoolRows = await db
        .select()
        .from(schools)
        .where(eq(schools.id, payment.schoolId))
        .limit(1);
      const synced = currentSchoolRows[0]
        ? await syncSchoolSubscriptionStatus(currentSchoolRows[0])
        : null;

      return res.json({
        payment: enriched,
        school: synced?.school || req.school,
        subscriptionState: synced?.state,
        providerStatus: 'SUCCESS',
        activated: false,
        alreadyActivated: true,
      });
    }

    if (!enriched.externalPaymentId) {
      return res.status(400).json({
        error: 'Cette facture ne possède pas d’identifiant de transaction SasPay.',
      });
    }

    const verifyRes = await verifySasPayPayment(enriched.externalPaymentId);

    if (verifyRes.status === 'SUCCESS') {
      if (
        (verifyRes.currency && verifyRes.currency !== 'XOF') ||
        (verifyRes.amount > 0 && verifyRes.amount < payment.amountXof)
      ) {
        const failed = await markSubscriptionPaymentFailed(
          payment.id,
          `Échec vérification montant/devise (${verifyRes.amount} ${verifyRes.currency})`
        );
        return res.json({
          payment: failed || enriched,
          providerStatus: 'FAILED',
          activated: false,
          error: 'Le montant ou la devise confirmée par SasPay ne correspond pas à la facture.',
        });
      }

      const outcome = await activateSchoolSubscriptionFromPayment(
        payment.id,
        req.dbUser!.fullName,
        `SasPay Sandbox vérifié SUCCESS (${verifyRes.paymentId})`
      );

      const synced = outcome.school ? await syncSchoolSubscriptionStatus(outcome.school) : null;

      return res.json({
        payment: outcome.payment,
        school: synced?.school || outcome.school,
        subscriptionState: synced?.state,
        providerStatus: 'SUCCESS',
        activated: !outcome.alreadyActivated,
        alreadyActivated: outcome.alreadyActivated,
        firestoreSynced: outcome.firestoreSynced,
      });
    }

    if (verifyRes.status === 'FAILED') {
      const failed = await markSubscriptionPaymentFailed(
        payment.id,
        `Transaction SasPay échouée (${verifyRes.rawStatus})`
      );
      return res.json({
        payment: failed || { ...enriched, status: 'failed', providerStatus: 'FAILED' },
        providerStatus: 'FAILED',
        activated: false,
      });
    }

    const pendingNotes = formatSasPayNotes(payment.notes || 'Paiement SasPay en attente', {
      network: enriched.network,
      payerPhone: enriched.payerPhone,
      idempotencyKey: enriched.idempotencyKey,
      providerStatus: 'PENDING',
    });

    const [pendingUpdated] = await db
      .update(subscriptionPayments)
      .set({ status: 'pending', notes: pendingNotes })
      .where(
        and(
          eq(subscriptionPayments.id, payment.id),
          eq(subscriptionPayments.paidAt, ''),
          ne(subscriptionPayments.status, 'paid')
        )
      )
      .returning();

    const activeRow = pendingUpdated || payment;
    await syncSubscriptionPaymentToFirestore(activeRow, null);

    return res.json({
      payment: enrichSubscriptionPayment(activeRow),
      providerStatus: 'PENDING',
      activated: false,
    });
  } catch (error: any) {
    const status = error instanceof SasPayApiError ? error.statusCode : 502;
    const message = error?.message || 'Impossible de vérifier la transaction SasPay pour le moment.';
    console.warn('Verify SasPay payment warning:', message);
    return res.status(status).json({ error: message });
  }
}

/**
 * Contrôleur webhook public SasPay Sandbox.
 * Vérifie la signature HMAC-SHA256 avec SASPAY_WEBHOOK_SECRET (+ fenêtre anti-rejeu 300s)
 * puis recoupe le statut auprès de sandbox-api.saspay.me avant de mettre à jour la base.
 */
export async function handleSasPayWebhook(req: Request, res: Response) {
  try {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
    const verification = verifySasPayWebhookSignature(
      req.headers as Record<string, string | string[] | undefined>,
      rawBody
    );

    if (!verification.valid) {
      return res.status(401).json({
        error: verification.reason || 'Invalid SasPay webhook HMAC signature.',
      });
    }

    let eventPayload: any = req.body;
    if (!eventPayload || typeof eventPayload !== 'object') {
      try {
        eventPayload = JSON.parse(rawBody ? rawBody.toString('utf8') : '{}');
      } catch {
        return res.status(400).json({ error: 'Invalid JSON webhook payload.' });
      }
    }

    const eventData =
      eventPayload?.data && typeof eventPayload.data === 'object' ? eventPayload.data : eventPayload;

    const externalPaymentId = String(eventData?.id || eventData?.payment_id || '').trim();
    const invoiceNumber = String(
      eventData?.metadata?.invoice_number || eventData?.reference || ''
    ).trim();

    if (!externalPaymentId && !invoiceNumber) {
      return res.status(400).json({
        error: 'Webhook payload missing transaction identifier (id or invoice_number).',
      });
    }

    const conditions = [];
    if (externalPaymentId) {
      conditions.push(eq(subscriptionPayments.paymentReference, externalPaymentId));
    }
    if (invoiceNumber) {
      conditions.push(eq(subscriptionPayments.invoiceNumber, invoiceNumber));
    }

    const found = await db
      .select()
      .from(subscriptionPayments)
      .where(and(eq(subscriptionPayments.paymentMethod, 'saspay_momo'), or(...conditions)))
      .limit(1);

    if (found.length === 0) {
      return res.status(200).json({ received: true, matched: false });
    }

    const payment = found[0];
    const meta = parseSasPayMeta(payment);

    if (meta.activatedAt && payment.status === 'paid') {
      return res.status(200).json({
        received: true,
        matched: true,
        alreadyActivated: true,
        providerStatus: 'SUCCESS',
      });
    }

    let verifiedStatus = normalizeSasPayStatus(eventData?.status || eventPayload?.event);
    let verifiedAmount = Number(eventData?.amount || payment.amountXof);
    let verifiedCurrency = String(eventData?.currency || 'XOF').toUpperCase();

    const targetExternalId = meta.externalPaymentId || externalPaymentId;
    if (targetExternalId) {
      try {
        const liveVerify = await verifySasPayPayment(targetExternalId);
        verifiedStatus = liveVerify.status;
        if (liveVerify.amount > 0) verifiedAmount = liveVerify.amount;
        if (liveVerify.currency) verifiedCurrency = liveVerify.currency;
      } catch (verifyErr) {
        console.warn('Webhook SasPay live verify check warning:', (verifyErr as Error)?.message);
        return res.status(503).json({
          error: 'Unable to cross-verify payment status with SasPay right now; please retry webhook.',
        });
      }
    }

    if (verifiedStatus === 'SUCCESS') {
      if (verifiedCurrency !== 'XOF' || verifiedAmount < payment.amountXof) {
        await markSubscriptionPaymentFailed(
          payment.id,
          `Montant ou devise invalide (${verifiedAmount} ${verifiedCurrency} vs ${payment.amountXof} XOF)`
        );
        return res.status(200).json({ received: true, matched: true, providerStatus: 'FAILED' });
      }

      const outcome = await activateSchoolSubscriptionFromPayment(
        payment.id,
        'Webhook SasPay Sandbox',
        `Paiement SasPay Sandbox confirmé (${targetExternalId})`
      );
      return res.status(200).json({
        received: true,
        matched: true,
        providerStatus: 'SUCCESS',
        alreadyActivated: outcome.alreadyActivated,
        firestoreSynced: outcome.firestoreSynced,
      });
    }

    if (verifiedStatus === 'FAILED') {
      await markSubscriptionPaymentFailed(
        payment.id,
        `Paiement SasPay échoué / annulé (${targetExternalId})`
      );
      return res.status(200).json({ received: true, matched: true, providerStatus: 'FAILED' });
    }

    const pendingNotes = formatSasPayNotes(payment.notes || 'Paiement SasPay en attente', {
      network: meta.network,
      payerPhone: meta.payerPhone,
      idempotencyKey: meta.idempotencyKey,
      providerStatus: 'PENDING',
    });

    const [pendingRow] = await db
      .update(subscriptionPayments)
      .set({
        status: 'pending',
        notes: pendingNotes,
      })
      .where(
        and(
          eq(subscriptionPayments.id, payment.id),
          eq(subscriptionPayments.paidAt, ''),
          ne(subscriptionPayments.status, 'paid')
        )
      )
      .returning();

    if (pendingRow) {
      await syncSubscriptionPaymentToFirestore(pendingRow, null);
    }

    return res.status(200).json({ received: true, matched: true, providerStatus: 'PENDING' });
  } catch (error) {
    console.error('SasPay webhook error:', error);
    return res.status(500).json({ error: 'Failed to process SasPay webhook.' });
  }
}

// Authenticated school admin trigger to initiate SasPay Mobile Money payment & register webhook flow
router.post(
  '/saspay/trigger',
  requireAuth,
  requireSchool,
  requireRole(['school_admin', 'super_admin']),
  initiateSasPaySoftpayForSchool
);

// Authenticated school admin webhook status sync (re-checks real SasPay Sandbox API)
router.post(
  '/saspay/sync/:paymentId',
  requireAuth,
  requireSchool,
  verifyAndApplySasPayStatus
);

// Public HMAC-verified webhook endpoints from SasPay Sandbox
router.post('/saspay', handleSasPayWebhook);
router.post('/', handleSasPayWebhook);

export default router;
