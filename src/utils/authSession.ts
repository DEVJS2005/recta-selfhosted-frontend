import type { AppUser, AuthMode } from '../types';

/**
 * Auth mode discovery + local (self-hosted) session storage.
 *
 * The backend decides the mode: GET /auth/config returns
 * { authMode: 'local' | 'firebase', requiresEmailVerification,
 *   registrationAllowed?: boolean }.
 * `registrationAllowed` may be absent on older backends; absent means allowed.
 * VITE_AUTH_MODE=local|firebase can force the mode (offline dev / fallback
 * when the config endpoint is unreachable).
 */

/**
 * Resolve the API base URL against the app base (VITE_BASE).
 *
 * A root-relative value such as '/api' (the Docker default) is interpreted
 * UNDER the app base: with VITE_BASE=/recta/ it becomes '/recta/api', so the
 * Bearer token is never sent to whatever else lives at the origin root
 * (e.g. another app sharing the host). Use an absolute http(s) URL for a
 * split deployment. Anything unparseable or non-http(s) falls back to the
 * base-relative default instead of being trusted.
 */
export function resolveApiBaseUrl(
  raw: string | undefined,
  baseUrl: string = import.meta.env.BASE_URL || '/'
): string {
  const strippedBase = baseUrl.replace(/^\/+|\/+$/g, '');
  const base = strippedBase ? `/${strippedBase}/` : '/';
  const fallback = `${base}api`;
  const value = (raw || '').trim().replace(/\/+$/, '');
  if (!value) return fallback;
  if (value.startsWith('//')) return fallback; // protocol-relative: reject
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? value : fallback;
    } catch {
      return fallback;
    }
  }
  if (value.startsWith('/')) {
    if (base === '/') return value;
    return value === base.slice(0, -1) || value.startsWith(base)
      ? value
      : `${base}${value.slice(1)}`;
  }
  return `${base}${value}`;
}

export const API_BASE_URL = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

export interface AuthConfig {
  authMode: AuthMode;
  requiresEmailVerification: boolean;
  registrationAllowed: boolean;
  /**
   * True when the backend config could not be obtained or did not match the
   * forced mode. Fail closed: credential submission (login/signup) is blocked
   * while this is set; an already-stored session may still be restored so the
   * installed PWA keeps working offline.
   */
  configUnavailable: boolean;
}

const forcedMode = (): AuthMode | null => {
  const value = import.meta.env.VITE_AUTH_MODE;
  return value === 'local' || value === 'firebase' ? value : null;
};

const hasFirebaseEnv = (): boolean =>
  Boolean(
    import.meta.env.VITE_FIREBASE_API_KEY &&
      import.meta.env.VITE_FIREBASE_AUTH_DOMAIN &&
      import.meta.env.VITE_FIREBASE_PROJECT_ID &&
      import.meta.env.VITE_FIREBASE_APP_ID
  );

let configPromise: Promise<AuthConfig> | null = null;

export function fetchAuthConfig(): Promise<AuthConfig> {
  if (!configPromise) {
    configPromise = (async (): Promise<AuthConfig> => {
      const forced = forcedMode();
      // Best-effort mode used ONLY to restore an existing session when the
      // config endpoint is unreachable; never to submit credentials.
      const restoreMode: AuthMode =
        forced ?? (getLocalToken() ? 'local' : hasFirebaseEnv() ? 'firebase' : 'local');
      try {
        const response = await fetch(`${API_BASE_URL}/auth/config`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as {
          authMode?: string;
          requiresEmailVerification?: boolean;
          registrationAllowed?: boolean;
        };
        if (data.authMode !== 'local' && data.authMode !== 'firebase') {
          throw new Error('Invalid auth config');
        }
        if (forced && forced !== data.authMode) {
          // Build-time override disagrees with the backend: fail closed
          // instead of silently sending credentials to the wrong provider.
          return {
            authMode: restoreMode,
            requiresEmailVerification: true,
            registrationAllowed: false,
            configUnavailable: true,
          };
        }
        const authMode: AuthMode = data.authMode;
        return {
          authMode,
          requiresEmailVerification:
            authMode === 'local' ? Boolean(data.requiresEmailVerification) : true,
          registrationAllowed: data.registrationAllowed !== false,
          configUnavailable: false,
        };
      } catch {
        return {
          authMode: restoreMode,
          requiresEmailVerification: true,
          registrationAllowed: false,
          configUnavailable: !forced,
        };
      }
    })();
  }
  return configPromise;
}

// ---------------------------------------------------------------------------
// Local session (JWT issued by the self-hosted backend)
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'recta.auth.token';
const EXPIRES_AT_KEY = 'recta.auth.expiresAt';
const USER_KEY = 'recta.auth.user';

export const AUTH_EXPIRED_EVENT = 'recta:auth-expired';

interface LocalAuthResponse {
  token: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
    emailVerified?: boolean;
    householdId?: string;
  };
}

const toAppUser = (user: LocalAuthResponse['user']): AppUser => ({
  uid: user.id,
  id: user.id,
  email: user.email,
  emailVerified: user.emailVerified ?? true,
  displayName: null,
  providerData: [{ providerId: 'local' }],
  householdId: user.householdId,
});

export function getLocalToken(): string | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return null;
    const expiresAt = Number(localStorage.getItem(EXPIRES_AT_KEY) || 0);
    if (expiresAt && Date.now() >= expiresAt) {
      clearLocalSession();
      return null;
    }
    return token;
  } catch {
    return null;
  }
}

export function getStoredLocalUser(): AppUser | null {
  if (!getLocalToken()) return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AppUser) : null;
  } catch {
    return null;
  }
}

// Cached per-user data written outside this module (profile cache and the
// selected household). Cleared together with the session so a 401, an
// expired token or an account deletion cannot leave the previous user's
// data behind for the next login on a shared device/browser profile.
const CACHED_USER_KEYS = [
  'user_data',
  'user_data_timestamp',
  'household_id',
  'household_id_timestamp',
  'recta_pending_join_code',
  'recta_pending_oauth_authorize',
];

export function clearLocalSession(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(EXPIRES_AT_KEY);
    localStorage.removeItem(USER_KEY);
    for (const key of CACHED_USER_KEYS) localStorage.removeItem(key);
  } catch {
    // storage unavailable; nothing to clear
  }
}

/**
 * Drop every Cache Storage entry (app shell included; it is re-cached on the
 * next load) plus the stored session/user data. Called on logout and on a
 * 401 so no authenticated response or profile data survives the session.
 */
export async function clearCachedUserData(): Promise<void> {
  clearLocalSession();
  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
    }
  } catch {
    // cache storage unavailable; session keys above are already cleared
  }
  try {
    if (typeof navigator !== 'undefined' && navigator.serviceWorker?.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_CACHES' });
    }
  } catch {
    // no controlling worker; direct cache deletion above already ran
  }
}

function storeLocalSession(data: LocalAuthResponse): AppUser {
  const user = toAppUser(data.user);
  try {
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(
      EXPIRES_AT_KEY,
      String(Date.now() + Math.max(0, data.expiresIn) * 1000)
    );
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // storage unavailable; session lives only for this page load
  }
  return user;
}

async function postLocalAuth(
  path: '/auth/login' | '/auth/register',
  email: string,
  password: string
): Promise<AppUser> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    throw new Error('Erro de conexao. Verifique sua internet.');
  }
  const payload = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: LocalAuthResponse;
    error?: { message?: string } | string;
    message?: string;
  } | null;
  if (!response.ok || !payload?.data?.token) {
    const message =
      (typeof payload?.error === 'object' ? payload.error?.message : payload?.error) ||
      payload?.message ||
      'Email ou senha incorretos.';
    throw new Error(message);
  }
  return storeLocalSession(payload.data);
}

export const localLogin = (email: string, password: string): Promise<AppUser> =>
  postLocalAuth('/auth/login', email, password);

export const localRegister = (email: string, password: string): Promise<AppUser> =>
  postLocalAuth('/auth/register', email, password);

/**
 * Validate the stored token against GET /auth/me and refresh the stored user.
 * Returns null when the token is rejected (401); throws on network errors so
 * callers can keep the stored session while offline.
 */
export async function fetchLocalMe(): Promise<AppUser | null> {
  const token = getLocalToken();
  if (!token) return null;
  const response = await fetch(`${API_BASE_URL}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) {
    await clearCachedUserData();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event(AUTH_EXPIRED_EVENT));
    }
    return null;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as {
    data?: {
      id: string;
      email: string;
      households?: { id: string }[];
    };
  };
  if (!payload.data) return getStoredLocalUser();
  const previous = getStoredLocalUser();
  const user: AppUser = {
    uid: payload.data.id,
    id: payload.data.id,
    email: payload.data.email,
    emailVerified: previous?.emailVerified ?? true,
    displayName: previous?.displayName ?? null,
    providerData: [{ providerId: 'local' }],
    householdId: previous?.householdId ?? payload.data.households?.[0]?.id,
  };
  try {
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    // ignore storage failures
  }
  return user;
}
