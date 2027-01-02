import { clearSecretKey, getSecretKey } from "../auth/secret-key";
import { getApiUrl } from "../config";
import {
  ApiAuthenticationError,
  createApiError,
  isApiAuthenticationStatus,
} from "./errors";

type ApiRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  body?: unknown;
};

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const secretKey = getSecretKey();
  if (!secretKey) {
    throw new ApiAuthenticationError(401, "Missing secret key");
  }

  const response = await fetch(getApiUrl(path), {
    method: options.method || "GET",
    headers: buildHeaders(secretKey, options.body !== undefined),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });

  if (!response.ok) {
    if (
      isApiAuthenticationStatus(response.status) &&
      getSecretKey() === secretKey
    ) {
      clearSecretKey();
    }

    throw await createApiError(response);
  }

  return (await response.json()) as T;
}

function buildHeaders(
  secretKey: string,
  hasJsonBody: boolean,
): Record<string, string> {
  return {
    Authorization: `Bearer ${secretKey}`,
    ...(hasJsonBody ? { "Content-Type": "application/json" } : {}),
  };
}
