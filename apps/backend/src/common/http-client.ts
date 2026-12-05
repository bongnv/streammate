/**
 * HTTP client built on native fetch with timeout and convenience methods.
 * Replaces axios to reduce bundle size (~300KB savings).
 *
 * Returns raw Response objects - callers decide whether to use .json() or .text()
 */

export interface HttpClientOptions {
    baseURL?: string;
    timeout?: number;
    headers?: Record<string, string>;
}

export interface RequestOptions {
    timeout?: number;
    headers?: Record<string, string>;
    params?: Record<string, string | number | boolean | string[]>;
    body?: unknown | string;
    includeErrorBody?: boolean;
}

export class HttpClient {
    private readonly baseURL: string;
    private readonly defaultTimeout: number;
    private readonly defaultHeaders: Record<string, string>;

    constructor(options: HttpClientOptions = {}) {
        this.baseURL = options.baseURL || "";
        this.defaultTimeout = options.timeout || 30000;
        this.defaultHeaders = options.headers || {};
    }

    async get(url: string, options: RequestOptions = {}): Promise<Response> {
        return this.request("GET", url, options);
    }

    async post(url: string, options: RequestOptions = {}): Promise<Response> {
        return this.request("POST", url, options);
    }

    async postForm(
        url: string,
        data: Record<string, string>,
        options: RequestOptions = {},
    ): Promise<Response> {
        const formBody = new URLSearchParams(data).toString();
        return this.request("POST", url, {
            ...options,
            body: formBody,
            headers: {
                ...options.headers,
                "Content-Type": "application/x-www-form-urlencoded",
            },
        });
    }

    private async request(
        method: string,
        url: string,
        options: RequestOptions = {},
    ): Promise<Response> {
        const timeout = options.timeout ?? this.defaultTimeout;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        try {
            const fullUrl = this.buildUrl(url, options.params);
            const headers = {
                ...this.defaultHeaders,
                ...options.headers,
            };

            // Only set Content-Type if not already set and body exists
            if (
                options.body &&
                !headers["Content-Type"] &&
                typeof options.body !== "string"
            ) {
                headers["Content-Type"] = "application/json";
            }

            const response = await fetch(fullUrl, {
                method,
                headers,
                body:
                    typeof options.body === "string"
                        ? options.body
                        : options.body
                          ? JSON.stringify(options.body)
                          : undefined,
                signal: controller.signal,
            });

            clearTimeout(timeoutId);

            if (!response.ok) {
                if (options.includeErrorBody === false) {
                    await response.body?.cancel();
                    throw new Error(`HTTP ${response.status}`);
                }
                const errorText = await response.text();
                throw new Error(
                    `HTTP ${response.status}: ${response.statusText}. ${errorText}`,
                );
            }

            return response;
        } catch (error) {
            clearTimeout(timeoutId);

            if (error instanceof Error && error.name === "AbortError") {
                throw new Error(`Request timeout after ${timeout}ms`, {
                    cause: error,
                });
            }

            throw error;
        }
    }

    private buildUrl(
        url: string,
        params?: Record<string, string | number | boolean | string[]>,
    ): string {
        const fullUrl = url.startsWith("http") ? url : `${this.baseURL}${url}`;

        if (!params || Object.keys(params).length === 0) {
            return fullUrl;
        }

        const urlObj = new URL(fullUrl);
        Object.entries(params).forEach(([key, value]) => {
            if (Array.isArray(value)) {
                // For arrays, append each value separately
                value.forEach((v) =>
                    urlObj.searchParams.append(key, String(v)),
                );
            } else {
                urlObj.searchParams.append(key, String(value));
            }
        });

        return urlObj.toString();
    }
}
