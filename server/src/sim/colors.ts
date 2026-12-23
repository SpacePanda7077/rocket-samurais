const hsvToRgb = (h: number, s: number, v: number) => {
    const f = (n: number) => {
        const k = (n + h / 60) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return (Math.round(f(5) * 255) << 16) | (Math.round(f(3) * 255) << 8) | Math.round(f(1) * 255);
};

const distance = (a: number, b: number) =>
    Math.hypot((a >> 16) - (b >> 16), ((a >> 8) & 255) - ((b >> 8) & 255), (a & 255) - (b & 255));

/** A bright random colour that doesn't look like any of the colours in `avoid`. */
export function randomBotColor(avoid: number[] = []) {
    let color = 0;
    for (let i = 0; i < 30; i++) {
        color = hsvToRgb(Math.random() * 360, 0.6 + Math.random() * 0.35, 0.95);
        if (avoid.every((a) => distance(color, a) > 120)) break;
    }
    return color;
}
