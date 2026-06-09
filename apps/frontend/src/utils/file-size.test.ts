import { describe, expect, test } from "vitest";
import { formatFileSize, parseFileSize } from "./file-size";

describe("file size utilities", () => {
  describe("parseFileSize", () => {
    test("parses human-readable sizes into bytes", () => {
      expect(parseFileSize("1.4GB")).toBe(Math.floor(1.4 * (1 << 30)));
      expect(parseFileSize("700 MB")).toBe(700 * (1 << 20));
      expect(parseFileSize("1,000 KB")).toBe(1000 * (1 << 10));
    });

    test("treats unitless values as bytes", () => {
      expect(parseFileSize("1024")).toBe(1024);
    });

    test("rejects invalid sizes", () => {
      expect(() => parseFileSize("")).toThrow("Invalid file size");
      expect(() => parseFileSize("abc")).toThrow("Invalid file size");
      expect(() => parseFileSize("1 PB")).toThrow("Invalid file size");
    });
  });

  describe("formatFileSize", () => {
    test("formats bytes as a readable size", () => {
      expect(formatFileSize(1024)).toBe("1 KB");
      expect(formatFileSize(1536)).toBe("1.5 KB");
      expect(formatFileSize(1 << 30)).toBe("1 GB");
    });

    test("formats values smaller than one KB as bytes", () => {
      expect(formatFileSize(512)).toBe("512 B");
    });

    test("rejects invalid byte counts", () => {
      expect(() => formatFileSize(-1)).toThrow("Invalid file size");
      expect(() => formatFileSize(Number.NaN)).toThrow("Invalid file size");
    });
  });
});
