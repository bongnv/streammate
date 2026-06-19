export const CATALOG_ROUTE =
    "/:secretKey/catalog/:contentType{(movie|series)}/:catalogIdFile{[\\w-]+\\.json}";

export const CATALOG_EXTRA_ROUTE =
    "/:secretKey/catalog/:contentType{(movie|series)}/:catalogId{[\\w-]+}/:extraArgsFile{[^/]+\\.json}";

export const STREAM_ROUTE =
    "/:secretKey/stream/:contentType{(movie|series)}/:mediaIdFile{[^/]+\\.json}";

const JSON_SUFFIX = ".json";

export function getCatalogRouteArgs({
    catalogId,
    catalogIdFile,
    extraArgsFile,
    querySkip,
}: {
    catalogId?: string;
    catalogIdFile?: string;
    extraArgsFile?: string;
    querySkip?: string;
}): { catalogId: string; skip: number } {
    const id = catalogId || stripJsonSuffix(catalogIdFile || "");
    const extraArgs = parseExtraArgs(extraArgsFile);
    const skipValue = extraArgs.get("skip") || querySkip || "0";

    return {
        catalogId: id,
        skip: parseSkip(skipValue),
    };
}

function parseExtraArgs(extraArgsFile?: string): URLSearchParams {
    if (!extraArgsFile) {
        return new URLSearchParams();
    }

    return new URLSearchParams(stripJsonSuffix(extraArgsFile));
}

function stripJsonSuffix(value: string): string {
    return value.endsWith(JSON_SUFFIX)
        ? value.slice(0, -JSON_SUFFIX.length)
        : value;
}

function parseSkip(value: string): number {
    const skip = parseInt(value, 10);
    return Number.isFinite(skip) && skip > 0 ? skip : 0;
}
