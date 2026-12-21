import {
    Collider,
    QueryFilterFlags,
    Ray,
    World,
} from "@dimforge/rapier2d-compat";
import { GameObjects, Math as PMath, Scene } from "phaser";
import { ROCKETS } from "./Powerups";
import type { RocketKind, RocketSpec } from "./Powerups";
import { GlideRoadBuilder } from "./map/GlideRoad";
import { glidePassable } from "./map/Collision";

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
    trailTimer: number;
    sprite: GameObjects.Rectangle;
    alive: boolean;
}

/**
 * Owns every rocket in the scene: flying, steering, splitting, hitting walls,
 * being absorbed by shields, exploding, and the visual effects. What
 * each rocket type does comes from the table in Powerups.ts. Anything that
 * wants to react to a blast (knockback, damage, breakable blocks...)
 * subscribes with onExplode().
 *
 *   rockets.fire(origin, angle, muzzleDist, ownerCollider, "homing");
 *   rockets.update(dtSec);   // every frame
 */
export class RocketManager {
    shake = true;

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
    private ignore?: Collider;
    private readonly notPassable = (c: Collider) =>
        !glidePassable.has(c.handle);
    blast:
        | Phaser.Sound.NoAudioSound
        | Phaser.Sound.HTML5AudioSound
        | Phaser.Sound.WebAudioSound;

    constructor(
        private scene: Scene,
        private world: World,
    ) {}

    /** Rockets pass through this collider (the shooter's own body). */
    setIgnoreCollider(collider: Collider) {
        this.ignore = collider;
    }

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
            this.place(rocket);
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

            this.place(r);
            r.trailTimer -= dtSec;
            if (spec.zap) this.zap(r, spec.zap, dtSec, r.trailTimer <= 0);
            if (r.trailTimer <= 0) {
                r.trailTimer = 0.02;
                this.puff(r);
            }
        }

        // Drop the rockets that are gone, add the ones born this frame.
        this.rockets = this.rockets.filter((r) => {
            if (r.alive) return true;
            r.sprite.destroy();
            return false;
        });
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

    /** Remove every rocket without exploding them (level restart, etc). */
    clear() {
        for (const r of [...this.rockets, ...this.pending]) r.sprite.destroy();
        this.rockets = [];
        this.pending = [];
    }

    // ------------------------------------------------------------ behaviour

    private spawn(from: P, angle: number, kind: RocketKind, owner?: Collider) {
        const spec = ROCKETS[kind];
        const sprite = this.scene.add
            .rectangle(from.x, from.y, spec.size[0], spec.size[1], spec.color)
            .setRotation(angle)
            .setDepth(5);
        const rocket: Rocket = {
            kind,
            spec,
            owner,
            assist: 1,
            pos: { x: from.x, y: from.y },
            dir: { x: Math.cos(angle), y: Math.sin(angle) },
            speed: spec.speedStart,
            life: spec.life,
            age: 0,
            trailTimer: 0,
            sprite,
            alive: true,
        };
        this.scene.sound.play(`rocket-blast-${PMath.Between(1, 3)}`, {
            volume: 0.5,
        });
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
        const diff = PMath.Clamp(wrap(want - cur), -maxTurn, maxTurn);
        const a = cur + diff;
        r.dir = { x: Math.cos(a), y: Math.sin(a) };
        r.sprite.setRotation(a);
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
        this.sparkFx(r.pos.x, r.pos.y, r.spec.color);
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
            r.owner ?? this.ignore, // don't hit the shooter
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
            this.sparkFx(r.pos.x, r.pos.y, 0x6fb0ff);
            return;
        }

        if (hit) {
            r.pos.x += r.dir.x * tWorld;
            r.pos.y += r.dir.y * tWorld;
            this.explode(r);
            this.scene.sound.play("explosion-1");
            return;
        }

        r.pos.x = to.x;
        r.pos.y = to.y;
    }

    /** Drain every enemy near an electric rocket, with an arc to show it. */
    private zap(
        r: Rocket,
        { radius, drainPerSec }: NonNullable<RocketSpec["zap"]>,
        dtSec: number,
        drawArc: boolean,
    ) {
        for (const locate of this.targets) {
            const t = locate();
            if (!t?.drain || t.shield || t.collider === r.owner) continue;
            const dx = t.pos.x - r.pos.x;
            const dy = t.pos.y - r.pos.y;
            if (Math.hypot(dx, dy) > radius) continue;
            t.drain(drainPerSec * dtSec);
            if (!drawArc) continue;

            const arc = this.scene.add.graphics().setDepth(101);
            arc.lineStyle(2, r.spec.color, 1).beginPath();
            arc.moveTo(r.pos.x, r.pos.y);
            for (let i = 1; i < 5; i++) {
                arc.lineTo(
                    r.pos.x + (dx * i) / 5 + PMath.FloatBetween(-10, 10),
                    r.pos.y + (dy * i) / 5 + PMath.FloatBetween(-10, 10),
                );
            }
            arc.lineTo(t.pos.x, t.pos.y).strokePath();
            this.scene.time.delayedCall(40, () => arc.destroy());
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

    private place(r: Rocket) {
        r.sprite.setPosition(r.pos.x, r.pos.y);
    }

    private explode(r: Rocket) {
        if (!r.alive) return;
        r.alive = false;
        this.detonate(r.pos.x, r.pos.y, r.kind, r.owner);
    }

    /** The actual blast: effects, listeners, cutting roads. */
    private detonate(x: number, y: number, kind: RocketKind, owner?: Collider) {
        const spec = ROCKETS[kind];

        this.explosionFx(x, y, spec.radius, spec.color);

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
            GlideRoadBuilder.cutAll(x, y, spec.cutRadius, owner);
        }
    }

    // ------------------------------------------------------------------ fx

    /** Little smoke puff behind the rocket. */
    private puff(r: Rocket) {
        const x = r.pos.x - r.dir.x * 12 + PMath.FloatBetween(-3, 3);
        const y = r.pos.y - r.dir.y * 12 + PMath.FloatBetween(-3, 3);
        const puff = this.scene.add.circle(x, y, 4, 0xcccccc, 0.6).setDepth(4);
        this.scene.tweens.add({
            targets: puff,
            scale: 2.2,
            alpha: 0,
            duration: 400,
            onComplete: () => puff.destroy(),
        });
    }

    /** A few sparks (rocket split, or a shield soaking a hit). */
    private sparkFx(x: number, y: number, color: number) {
        for (let i = 0; i < 8; i++) {
            const a = PMath.FloatBetween(0, Math.PI * 2);
            const d = PMath.FloatBetween(20, 50);
            const spark = this.scene.add
                .rectangle(x, y, 6, 3, color)
                .setRotation(a)
                .setDepth(6);
            this.scene.tweens.add({
                targets: spark,
                x: x + Math.cos(a) * d,
                y: y + Math.sin(a) * d,
                alpha: 0,
                duration: 250,
                onComplete: () => spark.destroy(),
            });
        }
    }

    private explosionFx(x: number, y: number, radius: number, color: number) {
        // Fireball.
        const flash = this.scene.add
            .circle(x, y, radius, color, 0.85)
            .setScale(0.25)
            .setDepth(6);
        this.scene.tweens.add({
            targets: flash,
            scale: 1,
            alpha: 0,
            duration: 260,
            ease: "Cubic.easeOut",
            onComplete: () => flash.destroy(),
        });

        // White shockwave ring.
        const ring = this.scene.add
            .circle(x, y, radius)
            .setStrokeStyle(4, 0xffffff, 0.9)
            .setScale(0.2)
            .setDepth(6);
        this.scene.tweens.add({
            targets: ring,
            scale: 1.15,
            alpha: 0,
            duration: 320,
            ease: "Cubic.easeOut",
            onComplete: () => ring.destroy(),
        });

        // Sparks flying out.
        for (let i = 0; i < 14; i++) {
            const a = PMath.FloatBetween(0, Math.PI * 2);
            const d = PMath.FloatBetween(radius * 0.5, radius * 1.3);
            const spark = this.scene.add
                .rectangle(x, y, 8, 3, color)
                .setRotation(a)
                .setDepth(6);
            this.scene.tweens.add({
                targets: spark,
                x: x + Math.cos(a) * d,
                y: y + Math.sin(a) * d,
                alpha: 0,
                duration: PMath.FloatBetween(250, 450),
                ease: "Quad.easeOut",
                onComplete: () => spark.destroy(),
            });
        }

        // Bigger blast, bigger shake.
        if (this.shake) {
            this.scene.cameras.main.shake(
                100 + radius * 0.4,
                0.003 + radius * 0.00002,
            );
        }
    }
}
