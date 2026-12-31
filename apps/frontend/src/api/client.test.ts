import { beforeEach, describe, expect, test, vi } from "vitest";
import { setSecretKey, getSecretKey } from "../auth/secret-key";
import { apiRequest } from "./client";
import { ApiAuthenticationError, ApiError } from "./errors";

describe("apiRequest", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  test("requires a secret key before making requests", async () => {
    await expect(apiRequest("/api/torrents")).rejects.toBeInstanceOf(
      ApiAuthenticationError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("sends bearer auth and JSON bodies", async () => {
    setSecretKey("secret");
    fetchMock.mockResolvedValue(jsonResponse({ hash: "a".repeat(40) }));

    const result = await apiRequest("/api/torrents", {
      method: "POST",
      body: { name: "torrent" },
    });

    expect(result).toEqual({ hash: "a".repeat(40) });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/torrents",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "torrent" }),
      }),
    );
  });

  test("creates API errors from failed responses", async () => {
    setSecretKey("secret");
    fetchMock.mockResolvedValue(jsonResponse({ message: "Bad input" }, 400));

    await expect(apiRequest("/api/torrents")).rejects.toMatchObject({
      status: 400,
      message: "Bad input",
    });
  });

  test("a delayed rejection does not remove a replacement key", async () => {
    setSecretKey("old");
    fetchMock.mockResolvedValue(jsonResponse({}, 401));
    const request = apiRequest("/api/torrents");
    setSecretKey("replacement");
    await expect(request).rejects.toBeInstanceOf(ApiAuthenticationError);
    expect(getSecretKey()).toBe("replacement");
  });

  test("clears stored secret key on authentication failures", async () => {
    setSecretKey("secret");
    fetchMock.mockResolvedValue(
      jsonResponse({ message: "Invalid bearer token" }, 403),
    );

    await expect(apiRequest("/api/torrents")).rejects.toBeInstanceOf(ApiError);
    expect(getSecretKey()).toBeNull();
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}
