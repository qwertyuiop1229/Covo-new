import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { recordDiagnostic } from '../security/diagnostics';
import { startupRecoveryUrl } from '../utils/startupRecovery';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || '予期しないエラーが発生しました',
    };
  }

  componentDidCatch() {
    recordDiagnostic('react', 'render-failed');
    document.getElementById('covo-launch')?.remove();
  }

  render() {
    if (this.state.hasError) {
      let friendly = '画面の描画または通信処理で問題が発生しました。';
      try {
        const parsed = JSON.parse(this.state.errorMessage) as { error?: string; path?: string };
        if (parsed.error?.includes('permission') || parsed.error?.includes('insufficient')) {
          friendly = `アクセス権限エラーが発生しました（${parsed.path ?? 'Firestore'}）。ログイン状態やメール認証をご確認ください。`;
        } else if (parsed.error?.includes('Quota exceeded')) {
          friendly = 'Firebase無料枠の1日あたり利用上限に達しました。翌日に自動リセットされます。';
        }
      } catch {
        // Not structured JSON
      }

      return (
        <div
          className="h-dvh w-full overflow-auto p-4 sm:p-6"
          style={{ backgroundColor: 'var(--dc-bg-frame)', color: 'var(--dc-text-primary)' }}
        >
          <div
            className="mx-auto my-6 max-w-md w-full rounded-2xl border p-4 sm:p-6 space-y-4 text-center"
            style={{
              backgroundColor: 'var(--dc-bg-floating)',
              borderColor: 'var(--dc-border-strong)',
              boxShadow: 'var(--dc-shadow-floating)',
            }}
          >
            <div className="w-12 h-12 rounded-full bg-[#F23F42]/15 text-[#F23F42] flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h1 className="text-lg font-bold">Covoでエラーが発生しました</h1>
            <p className="text-xs leading-relaxed text-[var(--dc-text-secondary)]">{friendly}</p>
            <button
              type="button"
              onClick={() => navigator.onLine ? window.location.replace(startupRecoveryUrl()) : window.location.reload()}
              className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>再読み込みする</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
