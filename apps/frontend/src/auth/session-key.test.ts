import { beforeEach, describe, expect, test } from "vitest";
import { clearSecretKey, getSecretKey, setSecretKey } from "./session-key";

describe("session key helpers", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  test("returns null when no key is stored", () => {
    expect(getSecretKey()).toBeNull();
  });

  test("stores a trimmed secret key in sessionStorage", () => {
    setSecretKey("  secret  ");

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
