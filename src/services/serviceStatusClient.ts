import { doc, getDocFromServer } from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from '../firebase';
import { defaultServiceStatus, type EffectiveServiceStatus, type ServiceNotice, type ServiceStatus } from '../types/serviceOperations';
import { readStartupDocument } from './covoService';
import { requestSecurity, securityConfigured } from './securityApiClient';

export async function loadServiceStatus(user: User): Promise<EffectiveServiceStatus> {
  const snapshot = await readStartupDocument('serviceStatus', 'current');
  const data = (snapshot.data() ?? defaultServiceStatus()) as ServiceStatus;
  const needsAudience = data.notice?.audience === 'test' && data.notice.end > Date.now();
  if (securityConfigured && (needsAudience || Object.values(data.rollout).includes('test'))) {
    return requestSecurity<EffectiveServiceStatus>(user, 'operations/status', AbortSignal.timeout(10_000))
      .catch(() => ({ ...data, tester: false }));
  }
  return { ...data, tester: false };
}

export async function loadServiceNotice(revision: number): Promise<ServiceNotice | undefined> {
  const snapshot = await getDocFromServer(doc(db, 'serviceAnnouncements', 'current'));
  const data = snapshot.data();
  if (data?.revision === revision) return data as ServiceNotice;
}
