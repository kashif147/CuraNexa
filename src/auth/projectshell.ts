/*
 * ProjectShell authentication adapter (reuses kashif147/ProjectShell-1 + user-service; no new auth built here).
 * Flow mirrors ProjectShell-1 src/pages/auth/Login.js: Entra ID authorize with PKCE → POST {USER_SERVICE}/auth/azure-crm
 * {code, codeVerifier, redirectUri} → accessToken (plain JWT, or ProjectShell's AES-GCM "iv:tag:data" wrapper) →
 * decode claims {sub, tenantId, email, roles[{code}], permissions[]}. Refresh: POST /auth/refresh. Logout: POST /auth/logout.
 * Signature verification happens server-side in user-service/gateway; the browser only reads claims for UI decisions.
 */
import { PS_ROLE_CODES } from './roleMap';
import type { Role } from '../domain/types';

export interface PsConfig {
  userServiceUrl: string; // e.g. https://host/user-service/api  (REACT_APP_BASE_URL_DEV equivalent)
  azureTenantId: string;
  azureClientId: string;
  redirectUri: string;
  tokenKey?: string; // only if user-service still returns encrypted tokens (see docs/projectshell-auth.md risk note)
  tenantMap: Record<string, string>; // ProjectShell tenantId → platform tenant id
}

export interface PsClaims { sub: string; id?: string; tenantId: string; email?: string; userType?: string; roles: { id?: string; code: string; name?: string }[]; permissions: string[]; exp?: number }

const env = (import.meta as any).env ?? {};
export function psConfigFromEnv(): PsConfig | null {
  if (!env.VITE_PS_USER_SERVICE_URL) return null;
  let tenantMap: Record<string, string> = {};
  try { tenantMap = JSON.parse(env.VITE_PS_TENANT_MAP ?? '{}'); } catch { /* ignore */ }
  return {
    userServiceUrl: String(env.VITE_PS_USER_SERVICE_URL).replace(/\/+$/, ''), azureTenantId: env.VITE_PS_AZURE_TENANT_ID ?? '', azureClientId: env.VITE_PS_AZURE_CLIENT_ID ?? '',
    redirectUri: env.VITE_PS_REDIRECT_URI ?? `${location.origin}/`, tokenKey: env.VITE_PS_TOKEN_KEY, tenantMap,
  };
}

function b64url(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

export async function beginLogin(cfg: PsConfig) {
  const { verifier, challenge } = await pkce();
  const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  sessionStorage.setItem('ps_pkce_verifier', verifier);
  sessionStorage.setItem('ps_state', state);
  const u = new URL(`https://login.microsoftonline.com/${cfg.azureTenantId}/oauth2/v2.0/authorize`);
  Object.entries({ client_id: cfg.azureClientId, response_type: 'code', redirect_uri: cfg.redirectUri, scope: 'openid profile email offline_access', code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'login' })
    .forEach(([k, v]) => u.searchParams.set(k, v));
  location.href = u.toString();
}

export function decodeJwt(token: string): PsClaims {
  const part = token.replace(/^Bearer\s+/, '').split('.')[1];
  const json = decodeURIComponent(atob(part.replace(/-/g, '+').replace(/_/g, '/')).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
  return JSON.parse(json);
}

/** Same derivation as ProjectShell-1 decryptTokenReact (PBKDF2-SHA256, 100k, salt = SHA-256(secret)). */
async function decryptWrapped(wrapped: string, secret: string) {
  const [iv, tag, data] = wrapped.split(':');
  const b = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const sec = new TextEncoder().encode(secret);
  const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', sec));
  const km = await crypto.subtle.importKey('raw', sec, 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, km, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const enc = b(data); const t = b(tag); const comb = new Uint8Array(enc.length + t.length); comb.set(enc); comb.set(t, enc.length);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b(iv), tagLength: 128 }, key, comb));
}

export async function completeLogin(cfg: PsConfig, search = location.search): Promise<PsSession | null> {
  const q = new URLSearchParams(search);
  const code = q.get('code');
  if (!code) return null;
  if (q.get('state') !== sessionStorage.getItem('ps_state')) throw new Error('Sign-in state mismatch — please try again');
  const codeVerifier = sessionStorage.getItem('ps_pkce_verifier');
  history.replaceState({}, document.title, location.pathname);
  const r = await fetch(`${cfg.userServiceUrl}/auth/azure-crm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, codeVerifier, redirectUri: cfg.redirectUri }) });
  if (!r.ok) throw new Error(`ProjectShell sign-in failed: ${r.status}`);
  const data = await r.json();
  let token: string = data.accessToken;
  if (token.split(':').length === 3 && !token.includes('.')) {
    if (!cfg.tokenKey) throw new Error('user-service returned an encrypted token; set VITE_PS_TOKEN_KEY or (recommended) return plain JWT over TLS');
    token = await decryptWrapped(token, cfg.tokenKey);
  }
  const s: PsSession = { token: token.replace(/^Bearer\s+/, ''), refreshToken: data.refresh_token ?? data.refreshToken, claims: decodeJwt(token) };
  sessionStorage.setItem('ps_session', JSON.stringify(s));
  return s;
}

export interface PsSession { token: string; refreshToken?: string; claims: PsClaims }
export function storedSession(): PsSession | null {
  try { const s = JSON.parse(sessionStorage.getItem('ps_session') ?? 'null') as PsSession | null; if (s?.claims.exp && s.claims.exp * 1000 < Date.now()) return null; return s; } catch { return null; }
}
export async function logout(cfg: PsConfig) {
  const s = storedSession();
  sessionStorage.removeItem('ps_session');
  if (s) await fetch(`${cfg.userServiceUrl}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${s.token}` } }).catch(() => undefined);
}

/** Map JWT claims to platform principal options (one per PC_* role held in the token's tenant). */
export function principalsFromClaims(c: PsClaims, cfg: Pick<PsConfig, 'tenantMap'>) {
  const tenantId = cfg.tenantMap[c.tenantId] ?? c.tenantId;
  const roles = c.roles.map((r) => PS_ROLE_CODES[r.code]).filter((r): r is Role => !!r);
  return { userId: `PS-${c.sub ?? c.id}`, email: c.email, tenantId, roles, grantedPermissions: c.permissions.map((p) => p.toLowerCase()) };
}
