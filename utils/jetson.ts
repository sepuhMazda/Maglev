/**
 * Minimal client and local configuration for forwarding downloads/streams to a
 * remote Jenaela download-agent instance (LAN or Tailscale).
 *
 * The endpoint URL is stored in expo-sqlite kv-store; the Bearer token lives in
 * expo-secure-store and is never logged or persisted in plain kv prefs.
 */
import { useSyncExternalStore } from 'react';
import * as SecureStore from 'expo-secure-store';
import type { HeaderMap } from '../components/browser/downloadHeaders';
import { hostOf, isOwnNetworkHost } from './ownNetwork';
import { kvGet, kvRemove, kvSet } from './prefs/kv';

const ENDPOINT_KEY = 'jetson.endpoint.v1';
const HAS_TOKEN_KEY = 'jetson.has_token.v1';
const TOKEN_STORE_KEY = 'jetson_api_token_v1';

const REQUEST_TIMEOUT_MS = 10_000;
const HEALTH_TIMEOUT_MS = 6_000;
const MAX_SEND_ATTEMPTS = 2;

const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function normalizeJetsonEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

/** Accepts https:// to any host, or http:// only on LAN/Tailscale/local hosts. */
export function validateJetsonEndpoint(raw: string): { ok: true; endpoint: string } | { ok: false; error: string } {
  const endpoint = normalizeJetsonEndpoint(raw);
  if (!endpoint) return { ok: false, error: 'Server endpoint is required.' };
  const lower = endpoint.toLowerCase();
  const isHttps = lower.startsWith('https://');
  const isHttp = lower.startsWith('http://');
  if (!isHttps && !isHttp) {
    return { ok: false, error: 'Endpoint must start with http:// or https://.' };
  }
  const host = hostOf(endpoint);
  if (!host) return { ok: false, error: 'Endpoint is missing a valid hostname or IP.' };
  if (isHttp && !isOwnNetworkHost(host) && !host.endsWith('.ts.net')) {
    return { ok: false, error: 'Plain http:// is only allowed for LAN, local, or Tailscale addresses.' };
  }
  return { ok: true, endpoint };
}

export function getJetsonEndpoint(): string {
  return kvGet(ENDPOINT_KEY) ?? '';
}

export function hasJetsonToken(): boolean {
  return kvGet(HAS_TOKEN_KEY) === '1';
}

export function isJetsonConfigured(): boolean {
  return getJetsonEndpoint().length > 0 && hasJetsonToken();
}

export function useJetsonEndpoint(): string {
  return useSyncExternalStore(subscribe, getJetsonEndpoint, getJetsonEndpoint);
}

export function useJetsonConfigured(): boolean {
  return useSyncExternalStore(subscribe, isJetsonConfigured, isJetsonConfigured);
}

export function jetsonStatusUrl(): string | null {
  const ep = getJetsonEndpoint();
  return ep ? `${ep}/status` : null;
}

export function canSendUrlToJetson(url: string | null | undefined): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

export async function getJetsonToken(): Promise<string> {
  try {
    return (await SecureStore.getItemAsync(TOKEN_STORE_KEY)) ?? '';
  } catch {
    return '';
  }
}

export async function saveJetsonConfig(
  rawEndpoint: string,
  rawToken: string,
): Promise<{ ok: true; endpoint: string } | { ok: false; error: string }> {
  const check = validateJetsonEndpoint(rawEndpoint);
  if (!check.ok) return check;
  const trimmedToken = rawToken.trim();
  if (!trimmedToken && !hasJetsonToken()) {
    return { ok: false, error: 'API token is required.' };
  }
  try {
    if (trimmedToken) {
      await SecureStore.setItemAsync(TOKEN_STORE_KEY, trimmedToken);
      kvSet(HAS_TOKEN_KEY, '1');
    }
    kvSet(ENDPOINT_KEY, check.endpoint);
    notify();
    return { ok: true, endpoint: check.endpoint };
  } catch {
    return { ok: false, error: 'Failed to save configuration securely on this device.' };
  }
}

export async function clearJetsonConfig(): Promise<void> {
  kvRemove(ENDPOINT_KEY);
  kvRemove(HAS_TOKEN_KEY);
  try {
    await SecureStore.deleteItemAsync(TOKEN_STORE_KEY);
  } catch {
    // Already absent or unavailable.
  }
  notify();
}

function cleanHeaderValue(v: string): string {
  return v.replace(/[\r\n\0]+/g, '').trim();
}

export function flattenJetsonHeaders(headers?: HeaderMap | null): string[] {
  if (!headers) return [];
  const out: string[] = [];
  const pairs: readonly [string, string | undefined][] = [
    ['User-Agent', headers['User-Agent']],
    ['Referer', headers.Referer],
    ['Origin', headers.Origin],
    ['Cookie', headers.Cookie],
  ];
  for (const [k, v] of pairs) {
    if (!v) continue;
    const cleaned = cleanHeaderValue(v);
    if (cleaned) out.push(`${k}: ${cleaned}`);
  }
  return out;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function testJetsonConnection(
  rawEndpoint: string,
  rawToken?: string,
): Promise<{ ok: true; detail: string } | { ok: false; error: string }> {
  const check = validateJetsonEndpoint(rawEndpoint);
  if (!check.ok) return check;
  const ep = check.endpoint;

  try {
    const resp = await fetchWithTimeout(`${ep}/healthz`, { method: 'GET' }, HEALTH_TIMEOUT_MS);
    const data = (await resp.json().catch(() => null)) as { status?: string; aria2?: string; stream_worker?: string; detail?: string } | null;
    if (!resp.ok || !data || data.status !== 'ok') {
      return { ok: false, error: data?.detail || `Server responded HTTP ${resp.status}.` };
    }

    const token = (rawToken ?? '').trim() || (await getJetsonToken());
    if (token) {
      const authResp = await fetchWithTimeout(
        `${ep}/api/jobs`,
        { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
        HEALTH_TIMEOUT_MS,
      );
      if (authResp.status === 401) {
        return { ok: false, error: 'Server reachable, but API token was rejected (HTTP 401).' };
      }
      if (!authResp.ok) {
        return { ok: false, error: `Auth check failed (HTTP ${authResp.status}).` };
      }
    }

    const parts = [`aria2: ${data.aria2 || 'ok'}`];
    if (data.stream_worker) parts.push(`stream: ${data.stream_worker}`);
    return { ok: true, detail: `Connected (${parts.join(', ')}).` };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'AbortError') return { ok: false, error: `Connection timed out (${HEALTH_TIMEOUT_MS / 1000}s).` };
    return { ok: false, error: `Unable to reach server: ${err instanceof Error ? err.message : 'network error'}.` };
  }
}

export interface JetsonSendRequest {
  url: string;
  filename?: string | null;
  mode: 'auto' | 'aria2' | 'stream';
  headers?: HeaderMap | null;
  expectedSize?: number | null;
  qualityHeight?: number | null;
  audioOnly?: boolean;
  audioLang?: string | null;
}

export type JetsonSendResult =
  | { ok: true; id: string; engine: string; filename: string }
  | { ok: false; error: string };

export async function sendToJetson(req: JetsonSendRequest): Promise<JetsonSendResult> {
  if (!canSendUrlToJetson(req.url)) {
    return { ok: false, error: 'Only http:// and https:// links can be sent to Jetson.' };
  }
  const ep = getJetsonEndpoint();
  const check = validateJetsonEndpoint(ep);
  if (!check.ok) {
    return { ok: false, error: 'Configure Jetson endpoint in Settings first.' };
  }
  const token = await getJetsonToken();
  if (!token) {
    return { ok: false, error: 'Configure Jetson API token in Settings first.' };
  }

  const requestId = `mg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payload: Record<string, unknown> = {
    url: req.url.trim(),
    mode: req.mode,
    request_id: requestId,
  };
  const fname = (req.filename ?? '').trim();
  if (fname) payload.filename = fname;
  const flat = flattenJetsonHeaders(req.headers);
  if (flat.length > 0) payload.headers = flat;
  if (req.headers?.Cookies && req.headers.Cookies.length > 0) payload.cookies = req.headers.Cookies;
  if (req.expectedSize != null && req.expectedSize > 0) payload.expected_size = Math.round(req.expectedSize);
  if (req.qualityHeight != null && req.qualityHeight > 0) payload.quality_height = Math.round(req.qualityHeight);
  if (req.audioOnly) payload.audio_only = true;
  if (req.audioLang) payload.audio_lang = req.audioLang.trim();

  let lastError = 'Failed to reach Jetson.';
  for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
    try {
      const resp = await fetchWithTimeout(
        `${check.endpoint}/api/downloads`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        },
        REQUEST_TIMEOUT_MS,
      );
      const data = (await resp.json().catch(() => null)) as {
        accepted?: boolean;
        gid?: string;
        job_id?: string;
        engine?: string;
        filename?: string;
        error?: string;
        detail?: string;
      } | null;

      if (resp.ok && data && data.accepted === true && (data.gid || data.job_id)) {
        return {
          ok: true,
          id: data.job_id || data.gid || '',
          engine: data.engine || 'aria2',
          filename: data.filename || fname || 'download',
        };
      }
      // Deterministic server rejection: do not retry.
      const reason = data?.error || data?.detail || `HTTP ${resp.status}`;
      return { ok: false, error: reason };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      lastError =
        name === 'AbortError'
          ? `Connection timed out (${REQUEST_TIMEOUT_MS / 1000}s).`
          : `Network error: ${err instanceof Error ? err.message : 'unreachable'}.`;
      if (attempt < MAX_SEND_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  return { ok: false, error: lastError };
}
