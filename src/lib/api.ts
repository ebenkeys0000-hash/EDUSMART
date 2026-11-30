const AUTH_TOKEN_STORAGE_KEY = 'edusmart_auth_token';

function readStoredToken(): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
  return null;
}

let inMemoryToken: string | null = readStoredToken();
let firebaseTokenProvider: ((forceRefresh?: boolean) => Promise<string | null>) | null = null;

export function setMemoryAuthToken(token: string | null) {
  inMemoryToken = token;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (token) {
        window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      } else {
        window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
      }
    }
  } catch {
    // ignore storage errors
  }
}

export function setFirebaseTokenProvider(
  provider: ((forceRefresh?: boolean) => Promise<string | null>) | null
) {
  firebaseTokenProvider = provider;
}

export async function getActiveAuthToken(forceRefresh = false): Promise<string | null> {
  if (inMemoryToken) return inMemoryToken;
  const persisted = readStoredToken();
  if (persisted) {
    inMemoryToken = persisted;
    return persisted;
  }
  if (firebaseTokenProvider) {
    return await firebaseTokenProvider(forceRefresh);
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const executeFetch = async (token: string | null) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(options.headers as Record<string, string> | undefined),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers,
    });
  };

  const initialToken = await getActiveAuthToken(false);
  let res = await executeFetch(initialToken);

  // If Firebase ID token expired right before request, refresh once and retry
  if (res.status === 401 && !inMemoryToken && firebaseTokenProvider) {
    const refreshedToken = await firebaseTokenProvider(true);
    if (refreshedToken) {
      res = await executeFetch(refreshedToken);
    }
  } else if (res.status === 401 && inMemoryToken && path === '/api/auth/me') {
    setMemoryAuthToken(null);
  }

  const rawText = await res.text();
  let data: any = {};
  let jsonParseFailed = false;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      jsonParseFailed = true;
      data = {};
    }
  }

  if (!res.ok) {
    const cleanText = rawText ? rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
    const message =
      data?.error ||
      (res.status === 404 && !data?.error
        ? `API route not found (404) for ${path}. ${cleanText ? cleanText.slice(0, 120) : ''}`.trim()
        : cleanText
        ? cleanText.slice(0, 180)
        : `Request failed (${res.status})`);
    throw new ApiError(message, res.status);
  }

  if (jsonParseFailed) {
    const looksHtml = /<!doctype|<html/i.test(rawText);
    throw new ApiError(
      looksHtml
        ? `La route ${path} a renvoyé une page HTML au lieu de JSON (HTTP ${res.status}). Actualisez la page ou vérifiez le routage serveur /api.`
        : `Unexpected non-JSON response from ${path} (HTTP ${res.status}).`,
      res.status
    );
  }

  return data as T;
}
