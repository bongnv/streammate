const SECRET_KEY_STORAGE_KEY = "streammate.secretKey";

export function getSecretKey(): string | null {
  if (!hasSessionStorage()) {
    return null;
  }

  const secretKey = window.sessionStorage.getItem(SECRET_KEY_STORAGE_KEY);
  return secretKey && secretKey.length > 0 ? secretKey : null;
}

export function setSecretKey(secretKey: string): void {
  if (!hasSessionStorage()) {
    return;
  }

  const normalizedSecretKey = secretKey.trim();
  if (!normalizedSecretKey) {
    clearSecretKey();
    return;
  }

  window.sessionStorage.setItem(SECRET_KEY_STORAGE_KEY, normalizedSecretKey);
}

export function clearSecretKey(): void {
  if (!hasSessionStorage()) {
    return;
  }

  window.sessionStorage.removeItem(SECRET_KEY_STORAGE_KEY);
}

function hasSessionStorage(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.sessionStorage !== "undefined"
  );
}
