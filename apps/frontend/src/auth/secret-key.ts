const STORAGE_KEY = "streammate.secretKey";
const KEY_CHANGED = "streammate:secret-key-changed";

export function getSecretKey(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.trim() || null;
  } catch {
    // Browsers may deny storage access. Stay on the login form in that case.
    return null;
  }
}

export function setSecretKey(secretKey: string): void {
  const normalized = secretKey.trim();
  if (!normalized) return clearSecretKey();
  window.localStorage.setItem(STORAGE_KEY, normalized);
  window.dispatchEvent(new Event(KEY_CHANGED));
}

export function clearSecretKey(): void {
  window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(KEY_CHANGED));
}

export function subscribeToSecretKey(listener: () => void) {
  // The browser only sends storage events to other tabs.
  window.addEventListener("storage", listener);
  window.addEventListener(KEY_CHANGED, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(KEY_CHANGED, listener);
  };
}
