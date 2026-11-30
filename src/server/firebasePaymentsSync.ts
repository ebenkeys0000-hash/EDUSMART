import { getFirestore, Firestore } from 'firebase-admin/firestore';
import { and, eq, inArray } from 'drizzle-orm';
import { adminApp } from '../lib/firebase-admin.ts';
import { getServerFirebaseConfig } from '../lib/firebase-config-server.ts';
import { db } from '../db/index.ts';
import { schools, users } from '../db/schema.ts';
import { enrichSubscriptionPayment, SubscriptionPaymentRow } from './saspayMetadata.ts';

let cachedAdminDb: Firestore | null = null;

function getAdminFirestore(): Firestore | null {
  try {
    if (cachedAdminDb) return cachedAdminDb;
    const cfg = getServerFirebaseConfig();
    cachedAdminDb =
      cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== '(default)'
        ? getFirestore(adminApp, cfg.firestoreDatabaseId)
        : getFirestore(adminApp);
    return cachedAdminDb;
  } catch (err) {
    console.warn('Firestore Admin initialization skipped:', (err as Error)?.message || err);
    return null;
  }
}

async function resolveSchoolOwnerUid(
  schoolId: number,
  authorizedByUserId?: number | null
): Promise<string> {
  if (authorizedByUserId) {
    const authUser = await db
      .select({ uid: users.uid })
      .from(users)
      .where(eq(users.id, authorizedByUserId))
      .limit(1);
    if (authUser[0]?.uid) return authUser[0].uid;
  }

  const adminUsers = await db
    .select({ uid: users.uid })
    .from(users)
    .where(and(eq(users.schoolId, schoolId), inArray(users.role, ['school_admin', 'super_admin'])))
    .limit(1);

  return adminUsers[0]?.uid || `school_${schoolId}`;
}

export interface FirestoreSyncResult {
  synced: boolean;
  reason?: string;
}

export async function syncSubscriptionPaymentToFirestore(
  payment: SubscriptionPaymentRow,
  school?: typeof schools.$inferSelect | null
): Promise<FirestoreSyncResult> {
  const firestore = getAdminFirestore();
  if (!firestore) {
    return { synced: false, reason: 'Firestore Admin non initialisé.' };
  }

  try {
    const ownerUid = await resolveSchoolOwnerUid(payment.schoolId, payment.authorizedByUserId);
    const enriched = enrichSubscriptionPayment(payment);
    const nowIso = new Date().toISOString();

    await firestore
      .collection('subscription_payments')
      .doc(payment.invoiceNumber)
      .set(
        {
          schoolId: payment.schoolId,
          ownerUid,
          invoiceNumber: payment.invoiceNumber,
          planKey: payment.planKey,
          billingCycle: payment.billingCycle,
          amountXof: payment.amountXof,
          currency: 'XOF',
          country: 'BJ',
          gateway: enriched.gateway || payment.paymentMethod || 'saspay',
          network: enriched.network || '',
          payerPhone: enriched.payerPhone || '',
          externalPaymentId: enriched.externalPaymentId || payment.paymentReference || '',
          providerStatus: enriched.providerStatus,
          status: payment.status,
          periodStart: payment.periodStart || '',
          periodEnd: payment.periodEnd || '',
          activatedAt: enriched.activatedAt || '',
          updatedAt: nowIso,
        },
        { merge: true }
      );

    if (school) {
      await firestore
        .collection('school_subscriptions')
        .doc(String(school.id))
        .set(
          {
            schoolId: school.id,
            ownerUid,
            planKey: school.subscriptionPlan,
            billingCycle: school.billingCycle || 'monthly',
            subscriptionStatus: school.subscriptionStatus,
            subscriptionRenewsAt: school.subscriptionRenewsAt || '',
            lastInvoiceNumber: payment.invoiceNumber,
            updatedAt: nowIso,
          },
          { merge: true }
        );
    }

    return { synced: true };
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    // Spark / non-IAM environments cannot write via Admin SDK without FIREBASE_SERVICE_ACCOUNT_JSON or IAM grant.
    // PostgreSQL remains authoritative; log concisely without failing the SasPay flow.
    console.warn('Firestore payment sync skipped:', msg);
    return { synced: false, reason: msg };
  }
}
