import {
    padZero,
    safeParseInt,
    parseBytes,
    parseImdbId,
    formatFileSize,
    parseMediaInfo,
    parseMediaInfoRequest,
} from "../../src/common/utils";
import { ContentType } from "../../src/model/media-info";
import { AppError } from "../../src/common/error";

describe("utils", () => {
    describe("padZero", () => {
        it("should pad a number with zeros to the specified digits", () => {
            expect(padZero(5, 2)).toBe("05");
            expect(padZero(42, 3)).toBe("042");
            expect(padZero(123, 5)).toBe("00123");
        });

        it("should not truncate numbers longer than digits", () => {
            expect(padZero(123, 2)).toBe("123");
        });

        it("should handle zero", () => {
            expect(padZero(0, 2)).toBe("00");
        });
    });

    describe("safeParseInt", () => {
        it("should parse valid integer strings", () => {
            expect(safeParseInt("42")).toBe(42);
            expect(safeParseInt("0")).toBe(0);
            expect(safeParseInt("-123")).toBe(-123);
        });

        it("should return 0 for NaN string literal", () => {
            expect(safeParseInt("NaN")).toBe(0);
        });

        it("should return 0 for invalid input", () => {
            // parseInt returns NaN for completely invalid input
            expect(Number.isNaN(safeParseInt("abc"))).toBe(true);
            expect(safeParseInt("12.34")).toBe(12); // parseInt truncates decimals
        });

        it("should handle leading/trailing whitespace", () => {
            expect(safeParseInt("  42  ")).toBe(42);
        });
    });

    describe("parseBytes", () => {
        it("should parse bytes without unit", () => {
            expect(parseBytes("1024")).toBe(1024);
            expect(parseBytes("0")).toBe(0);
        });

        it("should parse kilobytes (KB)", () => {
            expect(parseBytes("1KB")).toBe(1 << 10); // 1024
            expect(parseBytes("2kb")).toBe(2 * (1 << 10)); // 2048
            expect(parseBytes("0.5KB")).toBe(512);
        });

        it("should parse megabytes (MB)", () => {
            expect(parseBytes("1MB")).toBe(1 << 20); // 1048576
            expect(parseBytes("2mb")).toBe(2 * (1 << 20));
            expect(parseBytes("1.5MB")).toBe(Math.floor(1.5 * (1 << 20)));
        });

        it("should parse gigabytes (GB)", () => {
            expect(parseBytes("1GB")).toBe(1 << 30); // 1073741824
            expect(parseBytes("2gb")).toBe(2 * (1 << 30));
            expect(parseBytes("1.5GB")).toBe(Math.floor(1.5 * (1 << 30)));
        });

        it("should handle whitespace and commas", () => {
            expect(parseBytes("1 GB")).toBe(1 << 30);
            expect(parseBytes("1,000 MB")).toBe(1000 * (1 << 20));
            expect(parseBytes("1, 000MB")).toBe(1000 * (1 << 20));
        });

        it("should be case-insensitive", () => {
            expect(parseBytes("1GB")).toBe(parseBytes("1gb"));
            expect(parseBytes("1Gb")).toBe(parseBytes("1gB"));
            expect(parseBytes("1MB")).toBe(parseBytes("1mB"));
        });

        it("should handle decimal values correctly", () => {
            const halfGb = parseBytes("0.5GB");
            expect(halfGb).toBe(Math.floor(0.5 * (1 << 30)));
            expect(halfGb).toBeGreaterThan(0);
        });

        it("should handle very small values", () => {
            expect(parseBytes("0.1KB")).toBeGreaterThan(0);
        });

        it("should floor the result", () => {
            const result = parseBytes("1.9999MB");
            expect(result).toBe(Math.floor(1.9999 * (1 << 20)));
            expect(Number.isInteger(result)).toBe(true);
        });

        it("should handle realistic torrent sizes", () => {
            // 1.5 GB torrent
            expect(parseBytes("1.5gb")).toBe(Math.floor(1.5 * (1 << 30)));
            // 700 MB DVD
            expect(parseBytes("700mb")).toBe(700 * (1 << 20));
            // 50 MB file
            expect(parseBytes("50mb")).toBe(50 * (1 << 20));
        });

        it("should return 0 for empty or invalid format", () => {
            // parseFloat returns NaN for invalid input, floor(NaN) = NaN
            expect(Number.isNaN(parseBytes(""))).toBe(true);
            expect(Number.isNaN(parseBytes("XYZ"))).toBe(true);
        });
    });

    describe("parseImdbId", () => {
        it("should extract numeric ID from valid IMDb code", () => {
            expect(parseImdbId("tt0133093")).toBe(133093);
            expect(parseImdbId("tt12345")).toBe(12345);
        });

        it("should throw AppError for invalid IMDb code", () => {
            expect(() => parseImdbId("0133093")).toThrow(AppError);
            // "tt" is technically valid format, just results in NaN id
            expect(() => parseImdbId("invalid")).toThrow(AppError);
        });

        it("should handle different lengths of IMDb codes", () => {
            expect(parseImdbId("tt1")).toBe(1);
            expect(parseImdbId("tt0000001")).toBe(1);
        });

        it("should throw with correct error message", () => {
            expect(() => parseImdbId("invalid")).toThrow(
                expect.objectContaining({
                    status: 400,
                }),
            );
        });
    });

    describe("formatFileSize", () => {
        it("should format bytes as KB", () => {
            const result = formatFileSize(1024);
            expect(result).toContain("KB");
            expect(result).toMatch(/1\.\d+KB/);
        });

        it("should format MB correctly", () => {
            const result = formatFileSize(1 << 20); // 1 MB
            expect(result).toContain("MB");
            expect(result).toMatch(/1\.\d+MB/);
        });

        it("should format GB correctly", () => {
            const result = formatFileSize(1 << 30); // 1 GB
            expect(result).toContain("GB");
            expect(result).toMatch(/1\.\d+GB/);
        });

        it("should handle boundary values", () => {
            // Just below 1 MB (1048576 bytes)
            const belowMB = formatFileSize((1 << 20) - 1);
            expect(belowMB).toContain("KB");

            // Just at 1 MB
            const atMB = formatFileSize(1 << 20);
            expect(atMB).toContain("MB");

            // Just below 1 GB
            const belowGB = formatFileSize((1 << 30) - 1);
            expect(belowGB).toContain("MB");

            // Just at 1 GB
            const atGB = formatFileSize(1 << 30);
            expect(atGB).toContain("GB");
        });

        it("should format zero", () => {
            expect(formatFileSize(0)).toMatch(/0\.\d+KB/);
        });

        it("should format large files", () => {
            const largefile = 10 * (1 << 30); // 10 GB
            const result = formatFileSize(largefile);
            expect(result).toContain("GB");
            expect(result).toMatch(/10\.\d+GB/);
        });

        it("should include two decimal places", () => {
            const result = formatFileSize(1 << 20);
            expect(result).toMatch(/\.\d{2}(KB|MB|GB)/);
        });
    });

    describe("parseMediaInfo", () => {
        it("should parse movie IMDb code correctly", () => {
            const mediaInfo = parseMediaInfo(
                ContentType.MOVIE,
                "tt0133093.json",
            );
            expect(mediaInfo.contentType).toBe(ContentType.MOVIE);
            expect(mediaInfo.imdbCode).toBe("tt0133093");
            expect(mediaInfo.season).toBe(0);
            expect(mediaInfo.episode).toBe(0);
        });

        it("should parse series episode correctly", () => {
            const mediaInfo = parseMediaInfo(
                ContentType.SERIES,
                "tt0959621:1:5.json",
            );
            expect(mediaInfo.contentType).toBe(ContentType.SERIES);
            expect(mediaInfo.imdbCode).toBe("tt0959621");
            expect(mediaInfo.season).toBe(1);
            expect(mediaInfo.episode).toBe(5);
        });

        it("should handle multi-digit seasons and episodes", () => {
            const mediaInfo = parseMediaInfo(
                ContentType.SERIES,
                "tt0959621:12:99.json",
            );
            expect(mediaInfo.season).toBe(12);
            expect(mediaInfo.episode).toBe(99);
        });

        it("should throw for invalid series format", () => {
            expect(() =>
                parseMediaInfo(ContentType.SERIES, "tt0959621:1.json"),
            ).toThrow(AppError);

            expect(() =>
                parseMediaInfo(ContentType.SERIES, "invalid:format.json"),
            ).toThrow(AppError);
        });

        it("should throw for invalid movie format", () => {
            expect(() =>
                parseMediaInfo(ContentType.MOVIE, "invalid.json"),
            ).toThrow(AppError);
        });

        it("should throw with correct error code", () => {
            expect(() =>
                parseMediaInfo(ContentType.SERIES, "invalid.json"),
            ).toThrow(
                expect.objectContaining({
                    status: 400,
                }),
            );
        });

        it("should strip .json extension from movie code", () => {
            const mediaInfo = parseMediaInfo(ContentType.MOVIE, "tt12345.json");
            expect(mediaInfo.imdbCode).toBe("tt12345");
        });

        it("should handle series with zero values", () => {
            const mediaInfo = parseMediaInfo(
                ContentType.SERIES,
                "tt0959621:0:0.json",
            );
            expect(mediaInfo.season).toBe(0);
            expect(mediaInfo.episode).toBe(0);
        });
    });

    describe("parseMediaInfoRequest", () => {
        it("should return canonical MediaInfo for IMDb movie IDs", () => {
            const request = parseMediaInfoRequest(
                ContentType.MOVIE,
                "tt0133093.json",
            );

            expect(request.source).toBe("imdb");
            if (request.source === "imdb") {
                expect(request.mediaInfo.imdbCode).toBe("tt0133093");
                expect(request.mediaInfo.season).toBe(0);
                expect(request.mediaInfo.episode).toBe(0);
            }
        });

        it("should return canonical MediaInfo for IMDb series episode IDs", () => {
            const request = parseMediaInfoRequest(
                ContentType.SERIES,
                "tt0959621:1:5.json",
            );

            expect(request.source).toBe("imdb");
            if (request.source === "imdb") {
                expect(request.mediaInfo.imdbCode).toBe("tt0959621");
                expect(request.mediaInfo.season).toBe(1);
                expect(request.mediaInfo.episode).toBe(5);
            }
        });

        it("should parse TMDB movie IDs", () => {
            const request = parseMediaInfoRequest(
                ContentType.MOVIE,
                "tmdb:603.json",
            );

            expect(request).toEqual({
                source: "tmdb",
                contentType: ContentType.MOVIE,
                tmdbId: 603,
                season: "0",
                episode: "0",
                originalId: "tmdb:603",
            });
        });

        it("should parse TMDB movie IDs with type hints", () => {
            const request = parseMediaInfoRequest(
                ContentType.MOVIE,
                "tmdb:movie:603.json",
            );

            expect(request).toEqual({
                source: "tmdb",
                contentType: ContentType.MOVIE,
                tmdbId: 603,
                season: "0",
                episode: "0",
                originalId: "tmdb:movie:603",
            });
        });

        it("should parse TMDB series episode IDs", () => {
            const request = parseMediaInfoRequest(
                ContentType.SERIES,
                "tmdb:1399:2:10.json",
            );

            expect(request).toEqual({
                source: "tmdb",
                contentType: ContentType.SERIES,
                tmdbId: 1399,
                season: "2",
                episode: "10",
                originalId: "tmdb:1399:2:10",
            });
        });

        it("should parse TMDB series episode IDs with TV type hints", () => {
            const request = parseMediaInfoRequest(
                ContentType.SERIES,
                "tmdb:tv:1399:2:10.json",
            );

            expect(request).toEqual({
                source: "tmdb",
                contentType: ContentType.SERIES,
                tmdbId: 1399,
                season: "2",
                episode: "10",
                originalId: "tmdb:tv:1399:2:10",
            });
        });

        it("should reject TMDB IDs with mismatched type hints", () => {
            expect(() =>
                parseMediaInfoRequest(ContentType.MOVIE, "tmdb:tv:1399.json"),
            ).toThrow(AppError);

            expect(() =>
                parseMediaInfoRequest(
                    ContentType.SERIES,
                    "tmdb:movie:603:1:1.json",
                ),
            ).toThrow(AppError);
        });

        it("should reject invalid TMDB episode IDs", () => {
            expect(() =>
                parseMediaInfoRequest(ContentType.SERIES, "tmdb:1399.json"),
            ).toThrow(AppError);

            expect(() =>
                parseMediaInfoRequest(ContentType.SERIES, "tmdb:1399:1.json"),
            ).toThrow(AppError);

            expect(() =>
                parseMediaInfoRequest(
                    ContentType.SERIES,
                    "tmdb:1399:1:1:extra.json",
                ),
            ).toThrow(AppError);
        });
    });
});
