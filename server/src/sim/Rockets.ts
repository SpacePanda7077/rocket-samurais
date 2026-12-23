import {
    Collider,
    QueryFilterFlags,
    Ray,
    World,
} from "@dimforge/rapier2d-compat";
import type { RocketKind, RocketSpec } from "./Powerups";
import { ROCKETS } from "./Powerups";
import { GlideRoadBuilder } from "./GlideRoad";
import { glidePassable } from "./Collision";
import { clamp } from "./math";
import type { Emit } from "./events";

type P = { x: number; y: number };

/** Shortest signed difference between two angles, in (-PI, PI]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Sent to listeners when something blows up. */
export interface Explosion {
    x: number;
    y: number;
    radius: number;
    /** Knockback at the centre. Negative pulls towards the centre. */
    power: number;
    /** Damage at the centre (fades to 0 at the edge). */
    damage: number;
    /** Collider of whoever fired the rocket (to skip self-damage). */
    owner?: Collider;
    kind: RocketKind;
    /** Does the blast push its own shooter? (rocket jumps yes) */
    selfKnock: boolean;
}

/** What a bot needs to know about a rocket that is flying around. */
export interface RocketInfo {
    pos: P;
    dir: P;
    speed: number;
}

/** Something homing rockets can chase. */
export interface RocketTarget {
    pos: P;
    collider: Collider;
    /** Present while a shield bubble is up: rockets stop at this radius. */
    shield?: { radius: number; hit: (damage: number) => void };
    /** Take energy away (electric rockets). */
    drain?: (amount: number) => void;
}

interface Rocket {
    id: number;
    kind: RocketKind;
    spec: RocketSpec;
    owner?: Collider; // shooter's collider: the rocket flies through it
    /** 1 = full aim assist, lower = weaker (bots use less). */
    assist: number;
    pos: P;
    dir: P; // unit vector
    speed: number;
    life: number; // seconds left before it self-destructs
    age: number;
    alive: boolean;
}

/**
 * Owns every rocket in the match: flying, steering, splitting, hitting walls,
 * being absorbed by shields, exploding, and the visual effects. What
 * each rocket type does comes from the table in Powerups.ts. Anything that
 * wants to react to a blast (knockback, damage, breakable blocks...)
 * subscribes with onExplode().
 *
 *   rockets.fire(origin, angle, muzzleDist, ownerCollider, "homing");
 *   rockets.update(dtSec);   // every frame
 */
export class RocketManager {
    /**
     * Aim assist for every rocket (homing ones have their own, stronger turn):
     * a rocket nudges towards a character that is roughly in front of it.
     * `aimAssist` is the turn rate in radians per second (0 = off, homing
     * rockets use ~2.4), `assistCone` how far off-target it may be (radians,
     * each side) and `assistRange` how far it looks (pixels).
     */
    aimAssist = 1.0;
    assistCone = 0.5;
    assistRange = 800;

    private rockets: Rocket[] = [];
    private pending: Rocket[] = []; // spawned while updating (cluster minis)
    private listeners: ((e: Explosion) => void)[] = [];
    private targets: (() => RocketTarget | null)[] = [];
    private nextId = 1;
    private readonly notPassable = (c: Collider) =>
        !glidePassable(this.world).has(c.handle);
    constructor(
        private world: World,
        private emit: Emit,
    ) {}

    /** Homing rockets chase everything registered here (return null while dead). */
    registerTarget(locator: () => RocketTarget | null) {
        this.targets.push(locator);
    }

    /** Subscribe to explosions. Returns an unsubscribe function. */
    onExplode(listener: (e: Explosion) => void) {
        this.listeners.push(listener);
        return () => {
            this.listeners = this.listeners.filter((l) => l !== listener);
        };
    }

    /**
     * Launch a rocket from `from` towards `angle` (radians).
     * `muzzleDist` is how far in front of `from` the barrel ends. The rocket
     * is swept that far right away, so you can't shoot through a wall you
     * are standing next to. `owner` is the shooter's collider. `assist` scales
     * the aim assist for this shot (1 = full, 0 = none).
     */
    fire(
        from: P,
        angle: number,
        muzzleDist = 0,
        owner?: Collider,
        kind: RocketKind = "normal",
        assist = 1,
    ) {
        const rocket = this.spawn(from, angle, kind, owner);

        rocket.assist = assist;
        this.rockets.push(rocket);

        if (muzzleDist > 0) {
            (this.world as any).updateSceneQueries?.();
            this.advance(rocket, muzzleDist);
        }
    }

    /** Call every frame. dtSec = delta / 1000. */
    update(dtSec: number) {
        if (this.rockets.length === 0) return;
        // Make sure the query pipeline knows about the latest colliders.
        (this.world as any).updateSceneQueries?.();

        for (const r of this.rockets) {
            if (!r.alive) continue;
            const spec = r.spec;

            r.age += dtSec;
            r.speed = Math.min(spec.speedMax, r.speed + spec.accel * dtSec);
            if (spec.homing) {
                this.steer(r, dtSec, spec.homing, Math.PI, 900);
            } else if (
                this.aimAssist > 0 &&
                r.assist > 0 &&
                r.kind !== "mini"
            ) {
                // Weaker shooters (bots) get a gentler pull and a narrower cone.
                this.steer(
                    r,
                    dtSec,
                    this.aimAssist * r.assist,
                    this.assistCone * r.assist,
                    this.assistRange,
                );
            }

            this.advance(r, r.speed * dtSec);
            if (!r.alive) continue;

            r.life -= dtSec;
            if (r.life <= 0) {
                this.explode(r);
                continue;
            }

            if (spec.splitAt !== undefined && r.age >= spec.splitAt) {
                this.split(r);
                continue;
            }

            if (spec.zap) this.zap(r, spec.zap, dtSec);
        }

        // Drop the rockets that are gone, add the ones born this frame.
        this.rockets = this.rockets.filter((r) => r.alive);
        if (this.pending.length) {
            this.rockets.push(...this.pending);
            this.pending = [];
        }
    }

    /** Rockets within `radius` of `pos`, not counting `ignoreOwner`'s own. */
    nearbyRockets(
        pos: P,
        radius: number,
        ignoreOwner?: Collider,
    ): RocketInfo[] {
        return this.rockets
            .filter(
                (r) =>
                    r.alive &&
                    r.owner !== ignoreOwner &&
                    Math.hypot(r.pos.x - pos.x, r.pos.y - pos.y) <= radius,
            )
            .map((r) => ({
                pos: { x: r.pos.x, y: r.pos.y },
                dir: r.dir,
                speed: r.speed,
            }));
    }

    /** Remove every rocket without exploding them. */
    clear() {
        this.rockets = [];
        this.pending = [];
    }

    /** Plain data for the room state. */
    snapshot() {
        return this.rockets.map((r) => ({
            id: r.id,
            kind: r.kind,
            x: r.pos.x,
            y: r.pos.y,
            angle: Math.atan2(r.dir.y, r.dir.x),
        }));
    }

    // ------------------------------------------------------------ behaviour

    private spawn(from: P, angle: number, kind: RocketKind, owner?: Collider) {
        const spec = ROCKETS[kind];
        const rocket: Rocket = {
            id: this.nextId++,
            kind,
            spec,
            owner,
            assist: 1,
            pos: { x: from.x, y: from.y },
            dir: { x: Math.cos(angle), y: Math.sin(angle) },
            speed: spec.speedStart,
            life: spec.life,
            age: 0,
            alive: true,
        };
        this.emit({ type: "fire", x: from.x, y: from.y, kind });
        return rocket;
    }

    /**
     * Turn towards the nearest character (not the shooter) that is within
     * `range` and within `cone` radians of where the rocket is heading, at up
     * to `turnRate` radians per second. Homing uses a full circle and a high
     * turn rate; aim assist uses a narrow cone and a gentle one.
     */
    private steer(
        r: Rocket,
        dtSec: number,
        turnRate: number,
        cone: number,
        range: number,
    ) {
        const cur = Math.atan2(r.dir.y, r.dir.x);
        let best: P | null = null;
        let bestDist = range;
        for (const locate of this.targets) {
            const t = locate();
            if (!t || t.collider === r.owner) continue;
            const dx = t.pos.x - r.pos.x;
            const dy = t.pos.y - r.pos.y;
            const d = Math.hypot(dx, dy);
            if (d >= bestDist) continue;
            if (Math.abs(wrap(Math.atan2(dy, dx) - cur)) > cone) continue;
            bestDist = d;
            best = t.pos;
        }
        if (!best) return;

        const want = Math.atan2(best.y - r.pos.y, best.x - r.pos.x);
        const maxTurn = turnRate * dtSec;
        const diff = clamp(wrap(want - cur), -maxTurn, maxTurn);
        const a = cur + diff;
        r.dir = { x: Math.cos(a), y: Math.sin(a) };
    }

    /** Cluster: the rocket becomes a fan of little ones. */
    private split(r: Rocket) {
        r.alive = false;
        const count = r.spec.splitCount ?? 5;
        const base = Math.atan2(r.dir.y, r.dir.x);
        for (let i = 0; i < count; i++) {
            const a = base + (i - (count - 1) / 2) * 0.3;
            const mini = this.spawn(r.pos, a, "mini", r.owner);
            this.pending.push(mini);
        }
        this.emit({ type: "split", x: r.pos.x, y: r.pos.y });
    }

    /** Fly `dist` pixels forward, or stop at the first thing in the way. */
    private advance(r: Rocket, dist: number) {
        if (dist <= 0) return;

        const from = { x: r.pos.x, y: r.pos.y };
        const to = {
            x: from.x + r.dir.x * dist,
            y: from.y + r.dir.y * dist,
        };

        // 1) solid world. Drills ignore platforms; rails are sensors and ignored.
        const hit = this.world.castRay(
            new Ray(from, r.dir),
            dist,
            true,
            QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            r.owner, // don't hit the shooter
            undefined,
            r.spec.drill ? this.notPassable : undefined,
        );
        // The hit distance is called timeOfImpact on newer rapier, toi on older.
        const tWorld = hit
            ? ((hit as any).timeOfImpact ?? (hit as any).toi ?? 0)
            : Infinity;

        // 2) shield bubbles of other players
        const shield = this.shieldHit(from, r.dir, dist, r.owner);

        if (shield && shield.t < tWorld) {
            r.pos.x += r.dir.x * shield.t;
            r.pos.y += r.dir.y * shield.t;
            // No blast: the bubble just wears down.
            r.alive = false;
            shield.hit(r.spec.damage);
            this.emit({ type: "absorb", x: r.pos.x, y: r.pos.y });
            return;
        }

        if (hit) {
            r.pos.x += r.dir.x * tWorld;
            r.pos.y += r.dir.y * tWorld;
            this.explode(r);
            return;
        }

        r.pos.x = to.x;
        r.pos.y = to.y;
    }

    /** Drain every enemy near an electric rocket. */
    private zap(
        r: Rocket,
        { radius, drainPerSec }: NonNullable<RocketSpec["zap"]>,
        dtSec: number,
    ) {
        for (const locate of this.targets) {
            const t = locate();
            if (!t?.drain || t.shield || t.collider === r.owner) continue;
            if (Math.hypot(t.pos.x - r.pos.x, t.pos.y - r.pos.y) > radius) continue;
            t.drain(drainPerSec * dtSec);
            this.emit({ type: "zap", x: r.pos.x, y: r.pos.y, tx: t.pos.x, ty: t.pos.y });
        }
    }

    /** First enemy shield bubble within `dist` along the flight path. */
    private shieldHit(from: P, dir: P, dist: number, owner?: Collider) {
        let best: { t: number; hit: (damage: number) => void } | null = null;
        for (const locate of this.targets) {
            const target = locate();
            if (!target?.shield || target.collider === owner) continue;
            const { radius, hit } = target.shield;
            const dx = target.pos.x - from.x;
            const dy = target.pos.y - from.y;
            const along = dx * dir.x + dy * dir.y;
            const off2 = dx * dx + dy * dy - along * along;
            if (off2 > radius * radius) continue;
            const half = Math.sqrt(radius * radius - off2);
            if (along + half < 0) continue; // bubble is behind us
            const t = Math.max(0, along - half);
            if (t <= dist && (!best || t < best.t)) best = { t, hit };
        }
        return best;
    }

    private explode(r: Rocket) {
        if (!r.alive) return;
        r.alive = false;
        this.detonate(r.pos.x, r.pos.y, r.kind, r.owner);
    }

    /** The actual blast: effects, listeners, cutting roads. */
    private detonate(x: number, y: number, kind: RocketKind, owner?: Collider) {
        const spec = ROCKETS[kind];

        this.emit({ type: "explode", x, y, kind, radius: spec.radius });

        const e: Explosion = {
            x,
            y,
            radius: spec.radius,
            power: spec.power,
            damage: spec.damage,
            owner,
            kind,
            selfKnock: spec.selfKnock ?? true,
        };
        for (const l of this.listeners) l(e);

        // Sabotage: blasts destroy other players' road pieces near them.
        if (spec.cutRadius > 0) {
            GlideRoadBuilder.cutAll(this.world, x, y, spec.cutRadius, owner);
        }
    }
}
