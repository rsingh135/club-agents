import { useEffect, type JSX } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import type { Toast } from '../../state/slices/ui.js';
import './Toasts.css';

export const TOAST_AUTO_DISMISS_MS = 6000;

function ToastItem({ toast }: { toast: Toast }): JSX.Element {
  const store = useAppStoreApi();
  useEffect(() => {
    if (toast.level === 'error') return undefined;
    const timer = setTimeout(() => {
      store.getState().ui.dismissToast(toast.id);
    }, TOAST_AUTO_DISMISS_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [store, toast.id, toast.level]);

  const agentId = toast.agentId;
  const body = (
    <>
      <span className="toast__title">{toast.title}</span>
      {toast.detail ? <span className="toast__detail">{toast.detail}</span> : null}
    </>
  );
  return (
    <div
      className={`toast toast--${toast.level}`}
      role={toast.level === 'error' ? 'alert' : 'status'}
    >
      {agentId ? (
        <button
          type="button"
          className="toast__body toast__body--link"
          onClick={() => {
            store.getState().ui.openChat(agentId);
            store.getState().ui.dismissToast(toast.id);
          }}
        >
          {body}
        </button>
      ) : (
        <div className="toast__body">{body}</div>
      )}
      <button
        type="button"
        className="btn btn--ghost btn--sm btn--icon toast__close"
        aria-label="Dismiss notification"
        onClick={() => {
          store.getState().ui.dismissToast(toast.id);
        }}
      >
        ×
      </button>
    </div>
  );
}

export function Toasts(): JSX.Element | null {
  const toasts = useAppStore((state) => state.ui.toasts);
  return (
    <div className="toasts" aria-label="Notifications" role="region" aria-live="polite">
      {toasts.map((toast) => (
        <ToastItem key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
