export function padZero(n: number, digits: number): string {
    return n.toString().padStart(digits, "0");
}

export function safeParseInt(val: string): number {
    if (val === "NaN") {
        return 0;
    }

    try {
        return parseInt(val, 10);
    } catch (e) {
        console.info(`Failed to parse ${val} due to`, e);
        return 0;
    }
}
