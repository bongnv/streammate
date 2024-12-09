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

export function parseBytes(value: string): number {
    const input = value.replaceAll(/[\s,]/g, "").toLowerCase();
    let multiplier = 1;
    if (input.endsWith("gb")) {
        input.replace("gb", "");
        multiplier = 1 << 30;
    } else if (input.endsWith("mb")) {
        multiplier = 1 << 20;
        input.replace("mb", "");
    } else if (input.endsWith("kb")) {
        multiplier = 1 << 10;
        input.replace("kb", "");
    }

    return Math.floor(parseFloat(input) * multiplier);
}
