export class ApiError extends Error {
  public readonly status: number;
  public readonly details: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

export class ApiAuthenticationError extends ApiError {
  constructor(status: number, message: string, details?: unknown) {
    super(status, message, details);
    this.name = "ApiAuthenticationError";
  }
}

export function isApiAuthenticationStatus(status: number): boolean {
  return status === 401 || status === 403;
}

export async function createApiError(response: Response): Promise<ApiError> {
  const details = await parseErrorDetails(response);
  const message = getErrorMessage(details) || response.statusText;

  return isApiAuthenticationStatus(response.status)
    ? new ApiAuthenticationError(response.status, message, details)
    : new ApiError(response.status, message, details);
}

async function parseErrorDetails(response: Response): Promise<unknown> {
  const contentType = response.headers.get("Content-Type") || "";
  if (!contentType.includes("application/json")) {
    return await response.text();
  }

  try {
    return await response.json();
  } catch {
    return null;
  }
}

function getErrorMessage(details: unknown): string | null {
  if (
    typeof details === "object" &&
    details !== null &&
    "message" in details &&
    typeof details.message === "string"
  ) {
    return details.message;
  }

  if (typeof details === "string" && details.trim().length > 0) {
    return details;
  }

  return null;
}
