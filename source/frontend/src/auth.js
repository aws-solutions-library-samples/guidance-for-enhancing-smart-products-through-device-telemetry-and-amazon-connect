/**
 * auth.js — Cognito OAuth2 PKCE helpers (no npm dependencies)
 *
 * Reads directly from import.meta.env (substituted by Vite at build time from .env.production):
 *   VITE_COGNITO_DOMAIN       — e.g. https://smart-products-demo-123456789012-us-east-1.auth.us-east-1.amazoncognito.com
 *   VITE_COGNITO_CLIENT_ID    — Cognito App Client ID
 *   VITE_COGNITO_REDIRECT_URI — e.g. https://<cloudfront-domain>/  (or http://localhost:5173/ for dev)
 *
 * Token storage: sessionStorage (cleared when the tab is closed).
 */

const DOMAIN       = import.meta.env.VITE_COGNITO_DOMAIN;
const CLIENT_ID    = import.meta.env.VITE_COGNITO_CLIENT_ID;
const REDIRECT_URI = import.meta.env.VITE_COGNITO_REDIRECT_URI || (window.location.origin + '/');

const KEY_ID_TOKEN     = 'sp_id_token';
const KEY_ACCESS_TOKEN = 'sp_access_token';
const KEY_EXPIRES_AT   = 'sp_expires_at';
const KEY_PKCE_VERIFIER = 'sp_pkce_verifier';
const KEY_PKCE_STATE   = 'sp_pkce_state';

// ── PKCE helpers ─────────────────────────────────────────────────────────────

async function generateVerifier() {
  const array = new Uint8Array(48);
  crypto.getRandomValues(array);
  return base64url(array);
}

async function deriveChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64url(new Uint8Array(digest));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

function randomState() {
  const array = new Uint8Array(16);
  crypto.getRandomValues(array);
  return base64url(array);
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Redirect the browser to the Cognito Hosted UI (PKCE authorization request).
 * Stores the code_verifier in sessionStorage so handleCallback() can use it.
 */
export async function login() {
  const verifier  = await generateVerifier();
  const challenge = await deriveChallenge(verifier);
  const state     = randomState();

  sessionStorage.setItem(KEY_PKCE_VERIFIER, verifier);
  sessionStorage.setItem(KEY_PKCE_STATE, state);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id:     CLIENT_ID,
    redirect_uri:  REDIRECT_URI,
    scope:         'openid email profile',
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });

  window.location.href = `${DOMAIN}/oauth2/authorize?${params}`;
}

/**
 * Exchange the authorization code (from the URL ?code= param) for tokens.
 * Call this on the redirect-back page; it clears the code from the URL
 * and stores tokens in sessionStorage.
 * Returns true if a code was present and exchanged, false otherwise.
 */
export async function handleCallback() {
  const url   = new URL(window.location.href);
  const code  = url.searchParams.get('code');
  const state = url.searchParams.get('state');

  if (!code) return false;

  const storedState = sessionStorage.getItem(KEY_PKCE_STATE);
  if (storedState && state !== storedState) {
    console.error('OAuth state mismatch — possible CSRF attack');
    return false;
  }

  const verifier = sessionStorage.getItem(KEY_PKCE_VERIFIER);
  if (!verifier) {
    console.error('Missing PKCE verifier — cannot exchange authorization code');
    return false;
  }

  const body = new URLSearchParams({
    grant_type:    'authorization_code',
    client_id:     CLIENT_ID,
    redirect_uri:  REDIRECT_URI,
    code,
    code_verifier: verifier,
  });

  const resp = await fetch(`${DOMAIN}/oauth2/token`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    body.toString(),
  });

  if (!resp.ok) {
    console.error('Token exchange failed:', await resp.text());
    return false;
  }

  const tokens = await resp.json();
  const expiresAt = Date.now() + tokens.expires_in * 1000;

  sessionStorage.setItem(KEY_ID_TOKEN,     tokens.id_token);
  sessionStorage.setItem(KEY_ACCESS_TOKEN, tokens.access_token);
  sessionStorage.setItem(KEY_EXPIRES_AT,   String(expiresAt));

  sessionStorage.removeItem(KEY_PKCE_VERIFIER);
  sessionStorage.removeItem(KEY_PKCE_STATE);

  // Remove the ?code= from the URL bar without a page reload
  window.history.replaceState({}, document.title, REDIRECT_URI);

  return true;
}

/**
 * Returns the stored id_token if it is still valid (60-second buffer),
 * or null if absent / expired.
 */
export function getIdToken() {
  const token     = sessionStorage.getItem(KEY_ID_TOKEN);
  const expiresAt = Number(sessionStorage.getItem(KEY_EXPIRES_AT) ?? '0');
  if (!token || Date.now() > expiresAt - 60_000) return null;
  return token;
}

/**
 * Returns true when a valid (non-expired) token is present.
 */
export function isAuthenticated() {
  return getIdToken() !== null;
}

/**
 * Decode the id_token payload and return basic user claims (display-only).
 */
export function getUser() {
  const token = getIdToken();
  if (!token) return null;
  try {
    const payload = token.split('.')[1];
    const padded  = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json    = decodeURIComponent(
      atob(padded)
        .split('')
        .map(c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
        .join(''),
    );
    const claims = JSON.parse(json);
    return {
      sub:      claims['sub'] ?? '',
      email:    claims['email'],
      username: claims['cognito:username'] ?? claims['preferred_username'],
    };
  } catch {
    return null;
  }
}

/**
 * Clear all stored tokens and redirect to the Cognito logout endpoint.
 */
export function logout() {
  sessionStorage.removeItem(KEY_ID_TOKEN);
  sessionStorage.removeItem(KEY_ACCESS_TOKEN);
  sessionStorage.removeItem(KEY_EXPIRES_AT);

  const params = new URLSearchParams({
    client_id:  CLIENT_ID,
    logout_uri: REDIRECT_URI,
  });
  window.location.href = `${DOMAIN}/logout?${params}`;
}
