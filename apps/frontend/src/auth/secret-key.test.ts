import { beforeEach, describe, expect, test } from "vitest";
import { clearSecretKey, getSecretKey, setSecretKey } from "./secret-key";

describe("secret key helpers", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("returns null when no key is stored", () => {
    expect(getSecretKey()).toBeNull();
  });

  test("stores a trimmed secret key in localStorage", () => {
    setSecretKey("  secret  ");

    expect(window.localStorage.getItem("streammate.secretKey")).toBe("secret");
    expect(window.sessionStorage.getItem("streammate.secretKey")).toBeNull();
    expect(getSecretKey()).toBe("secret");
  });

  test("clears the key when an empty value is stored", () => {
    setSecretKey("secret");
    setSecretKey(" ");

    expect(getSecretKey()).toBeNull();
  });

  test("clears the key explicitly", () => {
    setSecretKey("secret");
    clearSecretKey();

    expect(getSecretKey()).toBeNull();
  });
});
