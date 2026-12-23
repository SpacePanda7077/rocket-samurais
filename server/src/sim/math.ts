export const clamp = (v: number, min: number, max: number) =>
    Math.min(max, Math.max(min, v));
/** Random number in [min, max). */
export const rand = (min: number, max: number) => min + Math.random() * (max - min);
