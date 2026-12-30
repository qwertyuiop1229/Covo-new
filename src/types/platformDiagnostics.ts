import type { DiagnosticReport, DiagnosticSource } from '../security/diagnosticSchema';

export const diagnosticPermissions = {
  list: 'global.diagnostics.read',
  export: 'global.diagnostics.export',
  status: 'global.diagnostics.manage',
  delete: 'global.diagnostics.manage',
} as const;

export type DiagnosticStatus = 'new' | 'reviewed';
export type DiagnosticPosition = { expiresAt: number; uid: string; id: string };
export type DiagnosticFilters = { source?: DiagnosticSource; code?:string; version?: string; uid?: string; status?: DiagnosticStatus };
export type DiagnosticQuery = {
  op: 'list';
  filters: DiagnosticFilters;
  after?: DiagnosticPosition;
};
export type DiagnosticOperation = {op:"status"|"delete";status?:"reviewed";targets:(DiagnosticPosition&{expected:DiagnosticStatus})[]} | DiagnosticQuery | { op: 'export'; mode?: 'copy'; targets: DiagnosticPosition[] } | {op:'delete';target:DiagnosticPosition} | {
  op: 'status'; target: DiagnosticPosition; expected: DiagnosticStatus; status: DiagnosticStatus;
};
export type PlatformDiagnostic = DiagnosticPosition & { report: DiagnosticReport; status: DiagnosticStatus };
export type PlatformDiagnosticPage = {
  entries: PlatformDiagnostic[];
  next: DiagnosticPosition | null;
  versions: { version: string; reports: number; occurrences: number; firstExpiry: number }[];
  asOf: number;
};
// When the entire result fits on one page, both the inbox and the UI can
// aggregate the projected rows without another SQL scan or a network refresh.
export function summarizeDiagnostics(entries: PlatformDiagnostic[], source?: DiagnosticSource) {
  const versions = new Map<string, PlatformDiagnosticPage['versions'][number]>();
  for (const { report, expiresAt } of entries) {
    const version = report.appVersion;
    const row = versions.get(version) ?? { version, reports: 0, occurrences: 0, firstExpiry: expiresAt };
    row.reports++;
    row.firstExpiry = Math.min(row.firstExpiry, expiresAt);
    for (const error of report.errors) {
      if (!source || error.source === source) row.occurrences += error.count;
    }
    versions.set(version, row);
  }
  return [...versions.values()].sort((a, b) => b.reports - a.reports || (a.version < b.version ? -1 : 1));
}

export type DiagnosticExport = {
  entries: Pick<PlatformDiagnostic, 'uid' | 'expiresAt' | 'report' | 'status'>[];
  asOf: number;
};
