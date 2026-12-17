import type { ReactNode } from 'react';

export function LoadingStatus({ children }: { children: ReactNode }) {
  return <p role="status" className="covo-loading">
    <span className="covo-spinner" aria-hidden="true" />
    <span>{children}</span>
  </p>;
}
