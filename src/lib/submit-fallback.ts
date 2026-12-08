/**
 * Client-side fallback for public form submits when the backend is down.
 *
 * The visitor's answers are kept ONLY in their own browser (localStorage,
 * 24h expiry, removed on a successful send or when they discard it) so they
 * can press "send again" later. Nothing is copied anywhere else.
 *
 * Kept free of React/DOM globals (storage is injected) so it is unit-tested.
 */

export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const INQUIRY_DRAFT_KEY = "ra_inquiry_draft_v1";

/** Shown when the server answered 503 or the request never reached it. */
export const SUBMIT_UNAVAILABLE_MESSAGE =
  "Our system is temporarily unavailable. Your answers are saved on this device — please try again in a few minutes.";

type MinimalStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type SubmitOutcome = "ok" | "unavailable" | "rejected";

/**
 * Classify a submit result. `status` is the HTTP status, or null when fetch
 * itself threw (offline, DNS, connection reset). Gateway / timeout statuses
 * and a thrown fetch mean "try again later"; other 4xx/5xx are real errors
 * the visitor must see (validation, rate limit).
 */
export function classifySubmit(status: number | null): SubmitOutcome {
  if (status === null) return "unavailable";
  if (status >= 200 && status < 300) return "ok";
  if (status === 502 || status === 503 || status === 504) return "unavailable";
  if (status >= 520 && status <= 530) return "unavailable";
  return "rejected";
}

interface StoredDraft<T> {
  payload: T;
  savedAt: number;
}

export function saveDraft<T>(
  storage: MinimalStorage | null | undefined,
  key: string,
  payload: T,
  now: number = Date.now()
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, JSON.stringify({ payload, savedAt: now } satisfies StoredDraft<T>));
    return true;
  } catch {
    // storage full / blocked (private mode) — nothing else we may do
    return false;
  }
}

/** Pure parse of a stored draft string (no storage side effects). */
export function parseDraft<T>(
  raw: string | null | undefined,
  now: number = Date.now()
): { payload: T; savedAt: number } | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredDraft<T>>;
    if (
      typeof parsed?.savedAt !== "number" ||
      parsed.payload === undefined ||
      now - parsed.savedAt > DRAFT_TTL_MS
    ) {
      return null;
    }
    return { payload: parsed.payload as T, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}

export function loadDraft<T>(
  storage: MinimalStorage | null | undefined,
  key: string,
  now: number = Date.now()
): { payload: T; savedAt: number } | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const draft = parseDraft<T>(raw, now);
    if (!draft) storage.removeItem(key); // expired or corrupt
    return draft;
  } catch {
    return null;
  }
}

export function clearDraft(storage: MinimalStorage | null | undefined, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

/**
 * Same-tab change notification for drafts (the native "storage" event only
 * fires in other tabs). Used with useSyncExternalStore.
 */
export const DRAFT_CHANGE_EVENT = "ra-draft-change";

export function notifyDraftChange(): void {
  try {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(DRAFT_CHANGE_EVENT));
  } catch {
    // ignore
  }
}

export function subscribeDraftChanges(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(DRAFT_CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(DRAFT_CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** window.localStorage when available (client), else null. */
export function browserStorage(): MinimalStorage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
