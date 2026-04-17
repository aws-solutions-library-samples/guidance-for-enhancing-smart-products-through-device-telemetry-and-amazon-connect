/**
 * LoginGate — wraps the entire app and enforces Cognito authentication.
 *
 * Behaviour:
 *  1. On mount: if the URL contains ?code= (Cognito redirect-back),
 *     exchange the code for tokens via handleCallback(), then render children.
 *  2. If a valid token is already in sessionStorage, render children immediately.
 *  3. Otherwise show a centred sign-in card with a "Sign in with Cognito" button.
 */

import { useEffect, useState } from 'react';
import { login, handleCallback, isAuthenticated } from '../auth';

export default function LoginGate({ children }) {
  // 'checking'  — resolving the callback / verifying stored token
  // 'authed'    — valid token present, render children
  // 'unauthed'  — no valid token, show sign-in card
  const [state, setState] = useState('checking');

  useEffect(() => {
    (async () => {
      const hasCode = new URL(window.location.href).searchParams.has('code');
      if (hasCode) {
        const ok = await handleCallback();
        if (ok) {
          setState('authed');
          return;
        }
      }

      if (isAuthenticated()) {
        setState('authed');
        return;
      }

      setState('unauthed');
    })();
  }, []);

  if (state === 'checking') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (state === 'authed') {
    return <>{children}</>;
  }

  // ── Sign-in card ──────────────────────────────────────────────────────────
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gray-50 px-4">
      <div className="bg-white rounded-2xl shadow-lg p-8 w-full max-w-sm flex flex-col items-center gap-6">
        <div className="flex flex-col items-center gap-2 text-center">
          <h1 className="text-xl font-bold text-gray-900">Smart Products Telemetry Driven X Demo</h1>
          <p className="text-sm text-gray-500">
            Sign in to access the demo.
          </p>
        </div>

        <button
          onClick={() => void login()}
          className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-lg transition-colors"
        >
          {/* Lock icon */}
          <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
          Sign in with Cognito
        </button>
      </div>
    </div>
  );
}
