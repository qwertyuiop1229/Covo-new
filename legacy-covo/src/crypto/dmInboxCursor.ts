export interface DmInboxCursor {
  seconds: number;
  nanoseconds: number;
  id: string;
  idsAtTime?: string[];
}

export type DmInboxStart = { cursor?: DmInboxCursor; previousReceivedId?: string };

export function advanceDmInboxCursor(previous: DmInboxCursor | undefined, next: DmInboxCursor): DmInboxCursor | undefined {
  if (!previous || next.seconds > previous.seconds
    || (next.seconds === previous.seconds && next.nanoseconds > previous.nanoseconds)) {
    return { ...next, idsAtTime: [next.id] };
  }
  if (next.seconds !== previous.seconds || next.nanoseconds !== previous.nanoseconds) return undefined;
  // Older stores only know the highest ID they processed at this timestamp.
  if (!previous.idsAtTime) return next.id > previous.id ? next : undefined;
  if (previous.idsAtTime.includes(next.id)) return undefined;
  return { ...previous, id: next.id > previous.id ? next.id : previous.id, idsAtTime: [...previous.idsAtTime, next.id] };
}
