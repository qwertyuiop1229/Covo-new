const policies = {
  'pushRead:POST': { burst: 12, refill: 60 },
  'push:POST': { burst: 8, refill: 20 },
  'accountDeletion:POST': { burst: 10, refill: 10 },
  'platformRecovery:POST': { burst: 4, refill: 6 },
  'platformStorage:POST': { burst: 5, refill: 8 },
  'operationsStatus:GET': { burst: 4, refill: 8 },
  'platformOperations:POST': { burst: 8, refill: 12 },
  'registration:POST': { burst: 5, refill: 6 },
  'platformAccess:POST': { burst: 8, refill: 12 },
  'reports:POST': { burst: 5, refill: 5 },
  'platformReports:POST': { burst: 10, refill: 15 },
  'platformDiagnostics:POST': { burst: 10, refill: 12 },
  'diagnostics:POST': { burst: 3, refill: 3 },
  'attachments:GET': { burst: 10, refill: 20 },
  'attachments:POST': { burst: 15, refill: 4 },
  'attachments:DELETE': { burst: 15, refill: 10 },
  'lifecycle:GET': { burst: 20, refill: 60 },
  'lifecycle:POST': { burst: 10, refill: 30 },
  'serverAdmin:POST': { burst: 12, refill: 30 },
  'platform:GET': { burst: 4, refill: 12 },
  'platform:POST': { burst: 12, refill: 12 },
  'platformAudit:GET': { burst: 8, refill: 16 },
  'platformGrant:GET': { burst: 8, refill: 16 },
  'platformAdministration:GET': { burst: 10, refill: 16 },
  'platformDeletion:POST': { burst: 12, refill: 24 },
  'platformDeletion:GET': { burst: 8, refill: 12 },
  'mls:GET': { burst: 24, refill: 120 },
  'retention:POST': { burst: 3, refill: 6 },
  'mls:POST': { burst: 16, refill: 60 },
} as const;

type Operation = keyof typeof policies;
const minute = 60_000;

export function createRequestLimiter(now = () => performance.now(), maxEntries = 50_000) {
  const buckets = new Map<string, { tokens: number; updated: number }>();
  let nextCleanup = 0;
  return (uid: string, operation: Operation): number => {
    const time = now();
    if (time >= nextCleanup) {
      for (const [key, state] of buckets) {
        if (time - state.updated >= minute) buckets.delete(key);
      }
      nextCleanup = time + minute;
    }

    const key = operation + ':' + uid;
    const policy = policies[operation];
    const state = buckets.get(key);
    const tokens = state ? Math.min(policy.burst, state.tokens + (time - state.updated) * policy.refill / minute) : policy.burst;
    if (!state && buckets.size >= maxEntries) return Math.max(1, Math.ceil((nextCleanup - time) / 1000));
    if (tokens < 1) return Math.max(1, Math.ceil((1 - tokens) * minute / policy.refill / 1000));
    buckets.set(key, { tokens: tokens - 1, updated: time });
    return 0;
  };
}
