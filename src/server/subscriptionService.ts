import { and, asc, eq, ne } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { schools, subscriptionPlans } from '../db/schema.ts';
import {
  computeAnnualPricing,
  computeTrialAndSubscriptionState,
  DEFAULT_SUBSCRIPTION_PLANS,
  normalizePlanKey,
  SubscriptionPlanConfig,
  SubscriptionPlanKey,
  SubscriptionRuntimeState,
  TRIAL_DURATION_DAYS,
} from '../lib/subscriptionCatalog.ts';
import {
  enrichSubscriptionPayment,
  EnrichedSubscriptionPayment,
  formatSasPayNotes,
  parseSasPayMeta,
} from './saspayMetadata.ts';

function safeJsonArray(raw: string | null | undefined, fallback: string[]): string[] {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : fallback;
  } catch {
    return fallback;
  }
}

export function mapDbPlanToConfig(row: typeof subscriptionPlans.$inferSelect): SubscriptionPlanConfig {
  const fallback =
    DEFAULT_SUBSCRIPTION_PLANS.find((p) => p.planKey === row.planKey) || DEFAULT_SUBSCRIPTION_PLANS[3];
  const pricing = computeAnnualPricing(row.monthlyPriceXof, row.annualDiscountPercent);
  return {
    id: row.id,
    planKey: normalizePlanKey(row.planKey),
    nameFr: row.nameFr,
    nameEn: row.nameEn,
    subtitleFr: row.subtitleFr || fallback.subtitleFr,
    subtitleEn: row.subtitleEn || fallback.subtitleEn,
    monthlyPriceXof: row.monthlyPriceXof,
    annualDiscountPercent: row.annualDiscountPercent,
    annualPriceXof: row.annualPriceXof || pricing.annualPriceXof,
    regularAnnualXof: pricing.regularAnnualXof,
    savingsXof: pricing.regularAnnualXof - (row.annualPriceXof || pricing.annualPriceXof),
    featuresFr: safeJsonArray(row.featuresFrJson, fallback.featuresFr),
    featuresEn: safeJsonArray(row.featuresEnJson, fallback.featuresEn),
    levels: safeJsonArray(row.levelsJson, fallback.levels),
    isPopular: row.isPopular,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
  };
}

export async function ensureDefaultSubscriptionPlans(): Promise<SubscriptionPlanConfig[]> {
  const existing = await db
    .select()
    .from(subscriptionPlans)
    .orderBy(asc(subscriptionPlans.sortOrder), asc(subscriptionPlans.id));

  const existingKeys = new Set(existing.map((r) => r.planKey));
  const missing = DEFAULT_SUBSCRIPTION_PLANS.filter((p) => !existingKeys.has(p.planKey));

  if (missing.length > 0) {
    for (const plan of missing) {
      await db
        .insert(subscriptionPlans)
        .values({
          planKey: plan.planKey,
          nameFr: plan.nameFr,
          nameEn: plan.nameEn,
          subtitleFr: plan.subtitleFr,
          subtitleEn: plan.subtitleEn,
          monthlyPriceXof: plan.monthlyPriceXof,
          annualDiscountPercent: plan.annualDiscountPercent,
          annualPriceXof: plan.annualPriceXof,
          featuresFrJson: JSON.stringify(plan.featuresFr),
          featuresEnJson: JSON.stringify(plan.featuresEn),
          levelsJson: JSON.stringify(plan.levels),
          isPopular: plan.isPopular,
          isActive: plan.isActive,
          sortOrder: plan.sortOrder,
        })
        .onConflictDoNothing({ target: subscriptionPlans.planKey });
    }
  }

  const finalRows = await db
    .select()
    .from(subscriptionPlans)
    .orderBy(asc(subscriptionPlans.sortOrder), asc(subscriptionPlans.id));

  return finalRows.map(mapDbPlanToConfig);
}

export async function getPlanFromDb(planKey: string): Promise<SubscriptionPlanConfig> {
  const plans = await ensureDefaultSubscriptionPlans();
  const normalized: SubscriptionPlanKey = normalizePlanKey(planKey);
  return plans.find((p) => p.planKey === normalized) || plans[plans.length - 1];
}

export function buildNewTrialWindow(now = new Date()) {
  const trialStartedAt = now.toISOString();
  const trialEndsDate = new Date(now.getTime() + TRIAL_DURATION_DAYS * 86400 * 1000);
  const trialEndsAt = trialEndsDate.toISOString();
  return {
    subscriptionStatus: 'trial' as const,
    trialStartedAt,
    trialEndsAt,
    trialUsed: true,
    subscriptionRenewsAt: trialEndsAt.slice(0, 10),
  };
}

export async function syncSchoolSubscriptionStatus(
  school: typeof schools.$inferSelect
): Promise<{
  school: typeof schools.$inferSelect;
  state: SubscriptionRuntimeState;
}> {
  const state = computeTrialAndSubscriptionState(school);
  let current = school;

  // Persist automatic expiration transition (never resets trialStartedAt/trialEndsAt)
  if (
    state.status === 'expired' &&
    school.subscriptionStatus !== 'expired' &&
    school.subscriptionStatus !== 'suspended'
  ) {
    const [updated] = await db
      .update(schools)
      .set({ subscriptionStatus: 'expired' })
      .where(eq(schools.id, school.id))
      .returning();
    if (updated) current = updated;
  }

  return { school: current, state };
}

export interface ActivationOutcome {
  payment: EnrichedSubscriptionPayment;
  school: typeof schools.$inferSelect | null;
  alreadyActivated: boolean;
  firestoreSynced: boolean;
}

/**
 * Atomically marks a verified payment as paid/SUCCESS and activates or extends the school's subscription.
 * Guarded by `(paid_at = '' AND status != 'paid')` inside a SQL transaction so concurrent webhook + polling calls
 * can never trigger double activation.
 */
export async function activateSchoolSubscriptionFromPayment(
  paymentId: number,
  actorName: string,
  extraNotes?: string
): Promise<ActivationOutcome> {
  const { schools: schoolsTable, subscriptionPayments: paymentsTable, activityLogs } = await import(
    '../db/schema.ts'
  );
  const { syncSubscriptionPaymentToFirestore } = await import('./firebasePaymentsSync.ts');

  const todayIso = new Date().toISOString().slice(0, 10);

  const txResult = await db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(paymentsTable)
      .where(eq(paymentsTable.id, paymentId))
      .limit(1);

    if (existingRows.length === 0) {
      throw new Error(`Paiement d'abonnement introuvable (#${paymentId}).`);
    }

    const currentPayment = existingRows[0];
    const currentMeta = parseSasPayMeta(currentPayment);
    const nextNotes = formatSasPayNotes(extraNotes || currentPayment.notes || 'Paiement SasPay confirmé', {
      network: currentMeta.network,
      payerPhone: currentMeta.payerPhone,
      idempotencyKey: currentMeta.idempotencyKey,
      providerStatus: 'SUCCESS',
    });

    // Atomic compare-and-set on (paid_at = '' AND status != 'paid') guarantees zero double activation
    const claimed = await tx
      .update(paymentsTable)
      .set({
        status: 'paid',
        paidAt: currentPayment.paidAt || todayIso,
        notes: nextNotes,
      })
      .where(
        and(
          eq(paymentsTable.id, paymentId),
          eq(paymentsTable.paidAt, ''),
          ne(paymentsTable.status, 'paid')
        )
      )
      .returning();

    if (claimed.length === 0) {
      const existingSchoolRows = await tx
        .select()
        .from(schoolsTable)
        .where(eq(schoolsTable.id, currentPayment.schoolId))
        .limit(1);

      return {
        rawPayment: currentPayment,
        school: existingSchoolRows[0] || null,
        alreadyActivated: true,
      };
    }

    const updatedPayment = claimed[0];
    const schoolRows = await tx
      .select()
      .from(schoolsTable)
      .where(eq(schoolsTable.id, updatedPayment.schoolId))
      .limit(1);

    const targetSchool = schoolRows[0];
    let updatedSchool: typeof schoolsTable.$inferSelect | null = null;

    if (targetSchool) {
      const periodDays = updatedPayment.billingCycle === 'annual' ? 365 : 30;
      const baseMs =
        targetSchool.subscriptionRenewsAt &&
        Date.parse(targetSchool.subscriptionRenewsAt) > Date.now() &&
        targetSchool.subscriptionStatus === 'active'
          ? Date.parse(targetSchool.subscriptionRenewsAt)
          : Date.now();

      const nextRenewsAt = new Date(baseMs + periodDays * 86400 * 1000)
        .toISOString()
        .slice(0, 10);

      const updatedSchools = await tx
        .update(schoolsTable)
        .set({
          subscriptionPlan: normalizePlanKey(updatedPayment.planKey),
          billingCycle: updatedPayment.billingCycle === 'annual' ? 'annual' : 'monthly',
          subscriptionStatus: 'active',
          subscriptionStartedAt: targetSchool.subscriptionStartedAt || todayIso,
          subscriptionRenewsAt: nextRenewsAt,
        })
        .where(eq(schoolsTable.id, targetSchool.id))
        .returning();

      updatedSchool = updatedSchools[0] || null;

      await tx.insert(activityLogs).values({
        schoolId: targetSchool.id,
        actorName: actorName || 'SasPay Sandbox',
        action: 'Abonnement activé (SasPay SUCCESS)',
        entityType: 'subscription',
        details: `Facture ${updatedPayment.invoiceNumber} confirmée (${updatedPayment.amountXof} FCFA) jusqu’au ${nextRenewsAt}`,
      });
    }

    return {
      rawPayment: updatedPayment,
      school: updatedSchool,
      alreadyActivated: false,
    };
  });

  const syncRes = await syncSubscriptionPaymentToFirestore(txResult.rawPayment, txResult.school);

  return {
    payment: enrichSubscriptionPayment(txResult.rawPayment),
    school: txResult.school,
    alreadyActivated: txResult.alreadyActivated,
    firestoreSynced: syncRes.synced,
  };
}

export async function markSubscriptionPaymentFailed(
  paymentId: number,
  reasonNotes?: string
): Promise<EnrichedSubscriptionPayment | null> {
  const { subscriptionPayments: paymentsTable } = await import('../db/schema.ts');
  const { syncSubscriptionPaymentToFirestore } = await import('./firebasePaymentsSync.ts');

  const existing = await db
    .select()
    .from(paymentsTable)
    .where(eq(paymentsTable.id, paymentId))
    .limit(1);

  if (existing.length === 0) return null;

  const current = existing[0];
  const currentMeta = parseSasPayMeta(current);
  const nextNotes = formatSasPayNotes(
    reasonNotes || current.notes || 'Paiement SasPay échoué ou annulé.',
    {
      network: currentMeta.network,
      payerPhone: currentMeta.payerPhone,
      idempotencyKey: currentMeta.idempotencyKey,
      providerStatus: 'FAILED',
    }
  );

  const updated = await db
    .update(paymentsTable)
    .set({
      status: 'failed',
      notes: nextNotes,
    })
    .where(
      and(
        eq(paymentsTable.id, paymentId),
        eq(paymentsTable.paidAt, ''),
        ne(paymentsTable.status, 'paid')
      )
    )
    .returning();

  if (updated[0]) {
    await syncSubscriptionPaymentToFirestore(updated[0], null);
    return enrichSubscriptionPayment(updated[0]);
  }

  return null;
}
