/**
 * All the numbers for rocket types, road types and pickups live here, so
 * adding a new one is mostly adding an entry to a table.
 */

export type RocketKind =
    | "normal"
    | "mega"
    | "cluster"
    | "mini" // the little ones a cluster rocket splits into
    | "homing"
    | "ice"
    | "electric"
    | "drill"
    | "gravity";

export type RoadKind = "normal" | "boost" | "fire";

export interface RocketSpec {
    label: string;
    color: number;
    size: [number, number];
    speedStart: number; // pixels per second at launch
    speedMax: number;
    accel: number;
    life: number; // seconds before it explodes on its own
    radius: number; // blast radius
    power: number; // knockback at the centre (negative = pulls in)
    damage: number; // damage at the centre
    cutRadius: number; // road segments this close to the blast are destroyed
    cooldown: number; // seconds before the next shot (at normal fire rate)
    homing?: number; // turn rate in radians per second
    splitAt?: number; // seconds after launch it splits into minis
    splitCount?: number;
    ice?: boolean; // traps whoever it hits in an ice block
    /** Drains energy from enemies near the rocket, plus `burst` if they're in the blast. */
    zap?: { radius: number; drainPerSec: number; burst: number };
    drill?: boolean; // flies through platforms (only the ground stops it)
    selfKnock?: boolean; // does the blast push the shooter? (default true)
}

export const ROCKETS: Record<RocketKind, RocketSpec> = {
    normal: {
        label: "ROCKET",
        color: 0xff6a00,
        size: [22, 6],
        speedStart: 450,
        speedMax: 1100,
        accel: 1800,
        life: 3,
        radius: 140,
        power: 900,
        damage: 50,
        cutRadius: 70,
        cooldown: 0.6,
    },
    mega: {
        label: "MEGA",
        color: 0xff2d2d,
        size: [34, 10],
        speedStart: 300,
        speedMax: 700,
        accel: 900,
        life: 4,
        radius: 260,
        power: 1500,
        damage: 90,
        cutRadius: 150,
        cooldown: 1.6,
    },
    cluster: {
        label: "CLUSTER",
        color: 0xffd000,
        size: [24, 7],
        speedStart: 450,
        speedMax: 1000,
        accel: 1500,
        life: 3,
        radius: 100,
        power: 600,
        damage: 25,
        cutRadius: 50,
        cooldown: 0.9,
        splitAt: 0.5,
        splitCount: 5,
    },
    mini: {
        label: "MINI",
        color: 0xffe680,
        size: [12, 4],
        speedStart: 600,
        speedMax: 900,
        accel: 1200,
        life: 2,
        radius: 80,
        power: 450,
        damage: 18,
        cutRadius: 40,
        cooldown: 0,
    },
    homing: {
        label: "HOMING",
        color: 0x55ff88,
        size: [22, 6],
        speedStart: 400,
        speedMax: 800,
        accel: 1200,
        life: 4,
        radius: 130,
        power: 800,
        damage: 45,
        cutRadius: 60,
        cooldown: 0.9,
        homing: 2.4,
    },
    ice: {
        label: "ICE",
        color: 0x9fe8ff,
        size: [22, 6],
        speedStart: 450,
        speedMax: 1000,
        accel: 1500,
        life: 3,
        radius: 90,
        power: 400,
        damage: 15,
        cutRadius: 0,
        cooldown: 0.8,
        ice: true,
    },
    electric: {
        label: "ELECTRIC",
        color: 0xfff36b,
        size: [22, 8],
        speedStart: 350, // slowish, so it stays near its target longer
        speedMax: 600,
        accel: 800,
        life: 3,
        radius: 130,
        power: 300,
        damage: 15,
        cutRadius: 0,
        cooldown: 0.9,
        zap: { radius: 160, drainPerSec: 150, burst: 60 },
    },
    drill: {
        label: "DRILL",
        color: 0xb066ff,
        size: [30, 6],
        speedStart: 500,
        speedMax: 1300,
        accel: 2000,
        life: 3,
        radius: 130,
        power: 800,
        damage: 50,
        cutRadius: 60,
        cooldown: 0.8,
        drill: true,
    },
    gravity: {
        label: "GRAVITY",
        color: 0x7a5cff,
        size: [24, 10],
        speedStart: 400,
        speedMax: 800,
        accel: 1000,
        life: 3,
        radius: 320,
        power: -900,
        damage: 8,
        cutRadius: 0,
        cooldown: 1.4,
    },
};

/** Colours of the special road types (normal roads use the builder's own colours). */
export const ROAD_STYLES: Record<
    Exclude<RoadKind, "normal">,
    { color: number; glow: number }
> = {
    boost: { color: 0xd9ff4c, glow: 0x8cff00 },
    fire: { color: 0xffb347, glow: 0xff4500 },
};

/** Speed multiplier while grinding on a road type. */
export const ROAD_SPEED: Record<RoadKind, number> = {
    normal: 1,
    boost: 1.6,
    fire: 1,
};

export interface PowerupDef {
    id: string;
    label: string;
    color: number;
    /** Gives this rocket type for `ammo` shots... */
    rocket?: RocketKind;
    ammo?: number;
    /** ...or makes your roads this type for `duration` seconds. */
    road?: RoadKind;
    duration?: number;
    /** ...or wraps you in a bubble with this much strength (rocket damage wears it down), for `duration` seconds. */
    shield?: number;
    /** How often a mystery box gives this one (default 1; lower = rarer). */
    weight?: number;
}

export const POWERUPS: PowerupDef[] = [
    {
        id: "mega",
        label: "MEGA",
        color: 0xff2d2d,
        rocket: "mega",
        ammo: 2,
        weight: 0.6,
    },
    {
        id: "cluster",
        label: "CLUSTER",
        color: 0xffd000,
        rocket: "cluster",
        ammo: 3,
    },
    {
        id: "homing",
        label: "HOMING",
        color: 0x55ff88,
        rocket: "homing",
        ammo: 3,
    },
    { id: "ice", label: "ICE", color: 0x9fe8ff, rocket: "ice", ammo: 4 },
    {
        id: "electric",
        label: "ELECTRIC",
        color: 0xfff36b,
        rocket: "electric",
        ammo: 3,
    },
    { id: "drill", label: "DRILL", color: 0xb066ff, rocket: "drill", ammo: 3 },
    {
        id: "gravity",
        label: "GRAVITY",
        color: 0x7a5cff,
        rocket: "gravity",
        ammo: 2,
        weight: 0.7,
    },
    {
        id: "boost",
        label: "BOOST ROAD",
        color: 0xd9ff4c,
        road: "boost",
        duration: 15,
    },
    {
        id: "fire",
        label: "FIRE ROAD",
        color: 0xff7a1a,
        road: "fire",
        duration: 15,
    },
    {
        id: "shield",
        label: "SHIELD",
        color: 0x3d8bff,
        shield: 150,
        duration: 15,
    },
];

/** What a mystery box gives: random, rarer ones less often. */
export function rollPowerup(): PowerupDef {
    const total = POWERUPS.reduce((sum, p) => sum + (p.weight ?? 1), 0);
    let r = Math.random() * total;
    for (const p of POWERUPS) {
        r -= p.weight ?? 1;
        if (r <= 0) return p;
    }
    return POWERUPS[0];
}
