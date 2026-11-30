import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  Unsubscribe,
} from 'firebase/firestore';
import { auth, db } from './firebase.ts';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testFirestoreConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

export interface FirestorePaymentSnapshot {
  invoiceNumber: string;
  providerStatus: 'PENDING' | 'SUCCESS' | 'FAILED';
  status: string;
  externalPaymentId?: string;
}

/**
 * Listens in read-only mode to Firestore payment mirrors belonging to the currently signed-in
 * verified Firebase school administrator. Never throws unhandled errors into React render.
 */
export function subscribeToSchoolPaymentsMirror(
  schoolId: number,
  onUpdate: (snapshots: FirestorePaymentSnapshot[]) => void
): Unsubscribe | null {
  const currentUser = auth.currentUser;
  if (!currentUser?.uid || !currentUser.emailVerified || !schoolId) {
    return null;
  }

  void testFirestoreConnection();
  const path = 'subscription_payments';

  try {
    const q = query(
      collection(db, path),
      where('ownerUid', '==', currentUser.uid),
      where('schoolId', '==', schoolId)
    );

    return onSnapshot(
      q,
      (snap) => {
        const rows: FirestorePaymentSnapshot[] = snap.docs.map((d) => {
          const data = d.data() || {};
          return {
            invoiceNumber: String(data.invoiceNumber || d.id),
            providerStatus: (data.providerStatus as 'PENDING' | 'SUCCESS' | 'FAILED') || 'PENDING',
            status: String(data.status || 'pending'),
            externalPaymentId: data.externalPaymentId ? String(data.externalPaymentId) : undefined,
          };
        });
        onUpdate(rows);
      },
      (err) => {
        // Log structured Firestore context without crashing the UI if rules or permissions are pending deploy
        try {
          handleFirestoreError(err, OperationType.LIST, path);
        } catch {
          // Handled cleanly via structured log
        }
      }
    );
  } catch {
    return null;
  }
}
