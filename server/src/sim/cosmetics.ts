/**
 * Everything players can buy. Shared by the client (menu, drawing) and the
 * server (which only checks that an id exists, so it can tell other players).
 */
export type Anim = "pulse" | "flash" | "rainbow";

export interface SkinDef {
    id: string;
    name: string;
    price: number;
    /** Tint of the character. */
    color: number;
    anim?: Anim;
    /** Second colour for "pulse" and "flash". */
    alt?: number;
}

export interface RoadDef {
    id: string;
    name: string;
    price: number;
    color: number;
    glow: number;
    anim?: Anim;
    altColor?: number;
    altGlow?: number;
}

export const SKINS: SkinDef[] = [
    // Free starters. ("classic" keeps its id so older saves still work.)
    { id: "classic", name: "Snow", price: 0, color: 0xffffff },
    { id: "sky", name: "Sky", price: 0, color: 0x6ec6ff },
    { id: "rose", name: "Rose", price: 0, color: 0xff8fb3 },
    { id: "crimson", name: "Crimson", price: 200, color: 0xff3b3b },
    { id: "ocean", name: "Ocean", price: 200, color: 0x2e9bff },
    { id: "jungle", name: "Jungle", price: 200, color: 0x3ddc84 },
    { id: "sunset", name: "Sunset", price: 300, color: 0xff9a3c },
    { id: "violet", name: "Violet", price: 300, color: 0xb05cff },
    { id: "ember", name: "Ember", price: 500, color: 0xff3b1a, alt: 0xffc23c, anim: "pulse" },
    { id: "gold", name: "Gold", price: 600, color: 0xffd23c, alt: 0xffffff, anim: "pulse" },
    { id: "neon", name: "Neon", price: 800, color: 0xff4cf0, alt: 0x4cfff0, anim: "flash" },
    { id: "rainbow", name: "Rainbow", price: 1200, color: 0xffffff, anim: "rainbow" },
];

export const ROADS: RoadDef[] = [
    { id: "ice", name: "Ice", price: 0, color: 0x9fe8ff, glow: 0x4cc9f0 },
    { id: "lava", name: "Lava", price: 300, color: 0xff7a3c, glow: 0xff3b1a },
    { id: "toxic", name: "Toxic", price: 300, color: 0x9dff6a, glow: 0x2bd62b },
    { id: "royal", name: "Royal", price: 300, color: 0xc79bff, glow: 0x8a4dff },
    { id: "shadow", name: "Shadow", price: 400, color: 0x9a9ab4, glow: 0x1c1c2a },
    { id: "gold", name: "Gold", price: 600, color: 0xffe27a, glow: 0xffb400 },
    { id: "candy", name: "Candy", price: 800, color: 0xff7ad9, glow: 0xff2bb0, altColor: 0x7affff, altGlow: 0x2bd6ff, anim: "flash" },
    { id: "rainbow", name: "Rainbow", price: 1200, color: 0xffffff, glow: 0xffffff, anim: "rainbow" },
];

export const findSkin = (id: unknown) => SKINS.find((s) => s.id === id);
export const findRoad = (id: unknown) => ROADS.find((r) => r.id === id);

const mix = (a: number, b: number, k: number) => {
    const ch = (s: number) => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * k);
    return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

const hue = (h: number, s: number, v: number) => {
    const f = (n: number) => {
        const k = (n + h * 6) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return (Math.round(f(5) * 255) << 16) | (Math.round(f(3) * 255) << 8) | Math.round(f(1) * 255);
};

/** The colour for time `t` (seconds): animated ones change with it. */
function animate(anim: Anim | undefined, base: number, alt: number | undefined, t: number, rainbowSat = 0.55) {
    if (anim === "rainbow") return hue((t * 0.35) % 1, rainbowSat, 1);
    if (anim === "pulse") return mix(base, alt ?? 0xffffff, 0.5 + 0.5 * Math.sin(t * 4));
    if (anim === "flash") return Math.floor(t * 3) % 2 ? (alt ?? base) : base;
    return base;
}

export const skinTint = (skin: SkinDef, t: number) => animate(skin.anim, skin.color, skin.alt, t);

export function roadColors(road: RoadDef, t: number) {
    if (!road.anim) return { color: road.color, glow: road.glow };
    return {
        color: animate(road.anim, road.color, road.altColor, t),
        glow: animate(road.anim, road.glow, road.altGlow, t, 0.9),
    };
}
