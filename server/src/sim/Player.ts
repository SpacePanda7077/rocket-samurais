import type { World } from "@dimforge/rapier2d-compat";
import { Physics } from "./Physics";
import { GlideRoadBuilder } from "./GlideRoad";
import type { RocketManager, Explosion } from "./Rockets";
import { ROCKETS, POWERUPS } from "./Powerups";
import type { PowerupDef, RoadKind, RocketKind } from "./Powerups";
import type { FullInput } from "./Controls";
import type { Emit } from "./events";

type P = { x: number; y: number };

/** Distance from the player's centre to the end of the launcher barrel. */
const MUZZLE_DIST = 80; // launcher is 100 wide with origin 0.2 -> 80 px sticks out

/**
 * Distance from the player's centre to the top of a road they are standing
 * on: capsule half-height 24 + half the road thickness 3.
 */
const STAND_GAP = 27;

const FREEZE_TIME = 2.5; // seconds stuck in an ice block
const FREEZE_IMMUNITY = 1; // seconds after thawing before you can freeze again
const SHIELD_RADIUS = 48; // bubble that covers the whole character

/**
 * Snap an aim vector to one of 8 directions (or {0,0} if barely pushed).
 * Without this, an analog aim (mouse / stick) changes by a tiny amount every
 * frame and the road would start a new segment every frame.
 */
function snap8(a: P): P {
    if (Math.hypot(a.x, a.y) < 0.2) return { x: 0, y: 0 };
    const step = Math.PI / 4;
    const ang = Math.round(Math.atan2(a.y, a.x) / step) * step;
    return { x: Math.cos(ang), y: Math.sin(ang) };
}

export interface PlayerOptions {
    id: string;
    /** One manager shared by everyone in the room. */
    rockets: RocketManager;
    emit: Emit;
    /** Falling below this y (in pixels) kills the player. Default: never. */
    killY?: number;
}

export type Anim = "idle" | "run" | "jump" | "fall" | "grind";

export class Player {
    readonly id: string;
    world: World;
    physics: Physics;
    glideRoadBuilder: GlideRoadBuilder;
    rockets: RocketManager;
    private emit: Emit;
    private roadStarted = false;

    // ---- booster energy ----
    maxEnergy = 150;
    energy = 150;
    /** Energy used per second while gliding. 100 / 40 = 2.5 s of glide from full. */
    drainPerSec = 40;
    /** Energy gained per second while not gliding. */
    regenPerSec = 25;
    /** Seconds after you stop gliding before the energy starts refilling. */
    regenDelay = 0.5;
    /** After running dry you must refill to this much before gliding again. */
    restartEnergy = 25;

    private regenTimer = 0;
    /** True after running out of energy, until it refills to restartEnergy. */
    private exhausted = false;
    // ---- health ----
    maxHealth = 100;
    health = 100;
    /** Seconds dead before coming back at the spawn point. */
    respawnDelay = 2;
    /** Called when this player dies. */
    onDeath?: () => void;
    /** Where to come back after dying. Falls back to the starting point. */
    respawnPoint?: () => P;
    /** Falling below this y kills the player. Infinity = never. */
    killY = Infinity;
    /** Damage per second while touching an enemy fire road. */
    fireDps = 25;
    /** Health gained per second once the regen delay has passed. */
    healthRegenPerSec = 5;
    /** Seconds after taking damage before health starts coming back. */
    healthRegenDelay = 3;
    private healthRegenTimer = 0;
    private dead = false;
    private respawnTimer = 0;
    private spawn: P;

    // ---- rockets and power-ups ----
    /** Seconds between normal rockets (other types scale from this). */
    fireCooldown = 0.6;
    /** How much of the rocket aim assist this character gets (1 = full, 0 = none). */
    aimAssistScale = 0.6;
    private fireTimer = 0;
    /** Angle from the player to the mouse, in radians. */
    aimAngle = 0;
    /** Special rocket currently held, and how many shots of it are left. */
    rocketKind: RocketKind = "normal";
    ammo = 0;
    /** Type of road you build right now, and how long it lasts. */
    roadKind: RoadKind = "normal";
    roadTimer = 0;
    /** Items waiting for their turn; they switch on automatically. */
    items: PowerupDef[] = [];
    maxItems = 3;

    // ---- ice block and shield ----
    private frozenTimer = 0;
    private freezeImmunity = 0;
    /** Strength left in the shield (0 = no shield). */
    shieldHp = 0;
    private shieldMax = 1;
    private shieldTimer = 0;

    /** True on the client: move only; items, damage and shooting stay with the server. */
    predicting = false;

    // ---- pose (clients use these to animate) ----
    facing: 1 | -1 = 1;
    anim: Anim = "idle";
    private clock = 0;
    private aimUntil = 0;
    private lastAimPoint: P = { x: 0, y: 0 };

    constructor(
        world: World,
        glideRoadBuilder: GlideRoadBuilder,
        x: number,
        y: number,
        options: PlayerOptions,
    ) {
        this.id = options.id;
        this.world = world;
        this.glideRoadBuilder = glideRoadBuilder;
        this.rockets = options.rockets;
        this.emit = options.emit;
        this.killY = options.killY ?? Infinity;
        this.spawn = { x, y };
        this.physics = new Physics(world, x, y);

        // This builder's roads belong to us (fire roads don't burn us).
        glideRoadBuilder.owner = this.physics.collider;
        this.physics.setRailLookup((seg, sign) =>
            GlideRoadBuilder.neighborAny(world, seg, sign),
        );
        this.physics.setRoadGrowing((seg) =>
            GlideRoadBuilder.isGrowingAny(world, seg),
        );

        this.rockets.onExplode((e) => this.onExplosion(e));
        // Homing rockets can chase us.
        this.rockets.registerTarget(() =>
            this.dead
                ? null
                : {
                      pos: this.physics.position,
                      collider: this.physics.collider,
                      shield:
                          this.shieldHp > 0
                              ? {
                                    radius: SHIELD_RADIUS,
                                    hit: (damage) => this.hitShield(damage),
                                }
                              : undefined,
                      drain: (amount) => this.drainEnergy(amount),
                  },
        );
    }

    /** 0..1, handy for a HUD. */
    get energyRatio() {
        return this.energy / this.maxEnergy;
    }

    get isExhausted() {
        return this.exhausted;
    }

    get isDead() {
        return this.dead;
    }

    // ------------------------------------------------------------ power-ups

    /**
     * Opened a mystery box. The item goes into the next free slot; when all
     * slots are full only the LAST slot is replaced (like Mario Kart).
     */
    collect(def: PowerupDef) {
        if (this.dead) return;
        if (this.items.length < this.maxItems) this.items.push(def);
        else this.items[this.maxItems - 1] = def;
        this.emit({ type: "pickup", id: this.id, item: def.id });
    }

    /**
     * Use the first item: load its rocket type, or switch to its road type.
     * Returns false if there is nothing to use, or if the same kind of power
     * is still running (a special rocket with shots left, a special road).
     */
    useNextItem(): boolean {
        return this.useItem(0);
    }

    /** Use the item in a slot (0 = first). Returns false if there is none or it can't run now. */
    useItem(index: number): boolean {
        const def = this.items[index];
        if (!def) return false;
        if (def.rocket && this.ammo > 0) return false;
        if (def.road && this.roadKind !== "normal") return false;
        if (def.shield && this.shieldHp > 0) return false;

        this.items.splice(index, 1);
        if (def.rocket) {
            this.rocketKind = def.rocket;
            this.ammo = def.ammo ?? 3;
        }
        if (def.road) {
            this.roadKind = def.road;
            this.roadTimer = def.duration ?? 15;
        }
        if (def.shield) {
            this.shieldHp = this.shieldMax = def.shield;
            this.shieldTimer = def.duration ?? 15;
        }
        this.emit({ type: "use", id: this.id, item: def.id });
        return true;
    }

    /**
     * Rockets load as soon as nothing else is loaded. Road powers wait until
     * you glide, so their timer isn't wasted while you're on foot.
     * Anything that can't run yet stays in its slot.
     */
    private autoUseItems(gliding: boolean) {
        for (let i = 0; i < this.items.length; i++) {
            if (this.items[i].road && !gliding) continue;
            // useItem removes the item, so step back to check this slot again.
            if (this.useItem(i)) i--;
        }
    }

    // ------------------------------------------------------- ice and shield

    get isFrozen() {
        return this.frozenTimer > 0;
    }

    private freeze() {
        if (this.isFrozen || this.freezeImmunity > 0) return;
        this.frozenTimer = FREEZE_TIME;
        this.physics.halt(FREEZE_TIME);
    }

    private thaw() {
        this.frozenTimer = 0;
    }

    /** Rocket damage wears the shield down. */
    private hitShield(damage: number) {
        this.shieldHp -= damage;
        if (this.shieldHp <= 0) {
            this.dropShield();
            return;
        }
    }

    drainEnergy(amount: number) {
        if (this.dead || this.shieldHp > 0) return;
        this.energy = Math.max(0, this.energy - amount);
        this.regenTimer = this.regenDelay;
        if (this.energy === 0) this.exhausted = true;
    }

    private dropShield() {
        this.shieldHp = 0;
        this.shieldTimer = 0;
    }

    private updateStatus(dt: number) {
        if (this.isFrozen) {
            this.frozenTimer -= dt;
            if (this.frozenTimer <= 0) {
                this.thaw();
                this.freezeImmunity = FREEZE_IMMUNITY;
            }
        } else {
            this.freezeImmunity -= dt;
        }

        if (this.shieldHp > 0) {
            this.shieldTimer -= dt;
            if (this.shieldTimer <= 0) this.dropShield();
        }
    }

    // --------------------------------------------------------------- health

    /** A blast went off: knock us around and hurt us (unless it was our own rocket). */
    private onExplosion(e: Explosion) {
        if (this.dead) return;

        const own = e.owner === this.physics.collider;
        const p = this.physics.position;
        const dist = Math.hypot(p.x - e.x, p.y - e.y);
        const inBlast = dist < e.radius;

        // The shield covers us from enemy splash damage too.
        if (!own && inBlast && this.shieldHp > 0) {
            this.hitShield(e.damage * (1 - dist / e.radius));
            return;
        }

        if (!own && inBlast) {
            const { ice, zap } = ROCKETS[e.kind];
            if (ice) this.freeze();
            if (zap) this.drainEnergy(zap.burst);
        }

        // Stuck in ice: blasts can still hurt, but can't move us.
        if (!this.isFrozen && (!own || e.selfKnock)) {
            this.physics.applyExplosion(e.x, e.y, e.radius, e.power);
        }
        if (own) return; // rocket jumping is free

        if (inBlast) this.takeDamage(e.damage * (1 - dist / e.radius));
    }

    takeDamage(amount: number, showNumber = true) {
        if (this.dead) return;
        this.health -= amount;
        this.healthRegenTimer = this.healthRegenDelay;
        if (showNumber && amount >= 1) {
            this.emit({ type: "damage", id: this.id, amount: Math.round(amount) });
        }
        if (this.health <= 0) this.die();
    }

    /** Heal over time, once we have gone a moment without being hurt. */
    private updateHealth(dt: number) {
        if (this.health >= this.maxHealth) return;
        this.healthRegenTimer -= dt;
        if (this.healthRegenTimer <= 0) {
            this.health = Math.min(
                this.maxHealth,
                this.health + this.healthRegenPerSec * dt,
            );
        }
    }

    private die() {
        this.health = 0;
        this.dead = true;
        this.respawnTimer = this.respawnDelay;

        // You lose your power-ups when you die.
        this.items = [];
        this.rocketKind = "normal";
        this.ammo = 0;
        this.roadKind = "normal";
        this.roadTimer = 0;
        this.thaw();
        this.freezeImmunity = 0;
        this.dropShield();

        // Let go of the road (it keeps crumbling by itself).
        if (this.roadStarted) {
            this.glideRoadBuilder.beginDecay();
            this.roadStarted = false;
        }

        // A disabled body can't be hit by rockets (only on rapier versions that have it).
        (this.physics.rigidBody as any).setEnabled?.(false);
        this.emit({ type: "death", id: this.id });
        this.onDeath?.();
    }

    respawn() {
        (this.physics.rigidBody as any).setEnabled?.(true);
        const at = this.respawnPoint?.() ?? this.spawn;
        this.physics.teleport(at.x, at.y);
        this.dead = false;
        this.health = this.maxHealth;
        this.healthRegenTimer = 0;
        this.energy = this.maxEnergy;
        this.exhausted = false;
        this.fireTimer = 0;
    }

    /** Strength left in the shield, 0..1. */
    get shieldRatio() {
        return this.shieldHp / this.shieldMax;
    }

    // --------------------------------------------------------------- energy

    /** Drains while gliding, refills otherwise. Returns whether we may glide this frame. */
    private updateEnergy(dt: number, wantsGlide: boolean) {
        // Recover from exhaustion once enough energy is back AND the glide
        // button has been let go. Without the release, holding the button
        // would start a glide at restartEnergy, drain to 0 again right away,
        // and stutter on and off.
        if (
            this.exhausted &&
            this.energy >= this.restartEnergy &&
            !wantsGlide
        ) {
            this.exhausted = false;
        }

        const gliding = wantsGlide && !this.exhausted;

        if (gliding) {
            this.energy -= this.drainPerSec * dt;
            this.regenTimer = this.regenDelay;
            if (this.energy <= 0) {
                this.energy = 0;
                this.exhausted = true; // fuel is gone: glide stops now
                return false;
            }
            return true;
        }

        // Not gliding: wait a moment, then refill.
        this.regenTimer -= dt;
        if (this.regenTimer <= 0) {
            this.energy = Math.min(
                this.maxEnergy,
                this.energy + this.regenPerSec * dt,
            );
        }
        return false;
    }

    // ------------------------------------------------------------- shooting

    /** Aim at the mouse and shoot when the button is held and the cooldown is over. */
    private updateShooting(dt: number, move_input: FullInput) {
        const p = this.physics.position;
        const at = move_input.mouse;
        this.aimAngle = Math.atan2(at.y - p.y, at.x - p.x);

        this.fireTimer -= dt;
        if (move_input.isShooting && this.fireTimer <= 0) {
            const kind: RocketKind = this.ammo > 0 ? this.rocketKind : "normal";
            this.rockets.fire(
                { x: p.x, y: p.y },
                this.aimAngle,
                MUZZLE_DIST,
                this.physics.collider,
                kind,
                this.aimAssistScale,
            );
            // Other rocket types reload relative to the normal fire rate.
            this.fireTimer = ROCKETS[kind].cooldown * (this.fireCooldown / 0.6);

            if (kind !== "normal") {
                this.ammo--;
                if (this.ammo <= 0) this.rocketKind = "normal";
            }
        }
    }

    // ------------------------------------------------------------ animation

    updateAnimation(move_input: FullInput) {
        const p = this.physics.position;

        if (move_input.aiming ?? true) {
            this.aimUntil = this.clock + 0.3;
            this.lastAimPoint = {
                x: move_input.mouse.x - p.x,
                y: move_input.mouse.y - p.y,
            };
        }
        const aiming = this.clock < this.aimUntil;

        // Face the aim while aiming, otherwise the way you're moving.
        const dx = aiming ? this.lastAimPoint.x : move_input.horizontal * 100;
        if (Math.abs(dx) > 40) this.facing = dx > 0 ? 1 : -1;

        if (move_input.isGliding) this.anim = "grind";
        else if (!this.physics.isOnFloor)
            this.anim = this.physics.velocity.y < 0 ? "jump" : "fall";
        else this.anim = move_input.horizontal !== 0 ? "run" : "idle";
    }

    // --------------------------------------------------------------- update

    /** `builders` are every player's roads, keyed by player id. */
    save(builders: Map<string, GlideRoadBuilder>) {
        const seg = this.physics.grindSegment;
        let grindAt: { owner: string; at: [number, number] } | null = null;
        for (const [owner, b] of builders) {
            const at = seg && b.indexOf(seg);
            if (at) grindAt = { owner, at };
        }
        return {
            physics: this.physics.save(),
            grindAt,
            energy: this.energy,
            exhausted: this.exhausted,
            regenTimer: this.regenTimer,
            frozenTimer: this.frozenTimer,
            freezeImmunity: this.freezeImmunity,
            roadKind: this.roadKind,
            roadTimer: this.roadTimer,
            roadStarted: this.roadStarted,
            rocketKind: this.rocketKind,
            ammo: this.ammo,
            items: this.items.map((i) => i.id),
            shieldHp: this.shieldHp,
            dead: this.dead,
            health: this.health,
        };
    }

    /** Load the roads into `builders` first, then call this. */
    load(s: ReturnType<Player["save"]>, builders: Map<string, GlideRoadBuilder>) {
        const seg = s.grindAt
            ? builders.get(s.grindAt.owner)?.segmentAt(s.grindAt.at)
            : undefined;
        this.physics.load(s.physics, seg);
        this.items = s.items.flatMap((id) => POWERUPS.find((p) => p.id === id) ?? []);
        const { physics, grindAt, items, ...rest } = s;
        Object.assign(this, rest);
    }

    update(dt: number, move_input: FullInput) {
        this.clock += dt;
        // A pressed power-up slot (the client predicts nothing here: the server decides).
        if (!this.predicting && move_input.useItemSlot !== undefined) {
            this.useItem(move_input.useItemSlot);
        }
        // Frozen solid: every control is ignored until the ice breaks.
        if (this.isFrozen) {
            move_input = {
                ...move_input,
                horizontal: 0,
                jump: false,
                isGliding: false,
                isShooting: false,
            };
        } else {
            this.updateAnimation(move_input);
        }
        if (this.dead) {
            if (this.predicting) return;
            this.respawnTimer -= dt;
            this.glideRoadBuilder.updateDecay(dt);
            if (this.respawnTimer <= 0) this.respawn();
            return;
        }

        // Fell out of the world: die now, come back at the spawn point.
        if (!this.predicting && this.physics.position.y > this.killY) {
            this.die();
            return;
        }

        // Road power-ups run out.
        if (this.roadKind !== "normal") {
            this.roadTimer -= dt;
            if (this.roadTimer <= 0) this.roadKind = "normal";
        }

        this.updateStatus(dt);

        const gliding = this.updateEnergy(dt, move_input.isGliding);

        // Held power-ups switch themselves on.
        if (!this.predicting) this.autoUseItems(gliding);

        // The tip of our road got blown up: start a fresh road.
        if (gliding && this.roadStarted && !this.glideRoadBuilder.isBuilding) {
            this.roadStarted = false;
        }

        // Road first, so the grind sees this frame's road state.
        if (gliding) {
            // Glide just started: lay the flat platform under the player.
            const position = this.physics.position;
            const target = move_input.steer ?? move_input.mouse;
            const aim_angle = Math.atan2(target.y - position.y, target.x - position.x);

            const aim = { x: Math.cos(aim_angle), y: Math.sin(aim_angle) };
            if (!this.roadStarted) {
                const p = this.physics.position;
                // On the floor the road starts flush under the feet, so you
                // grind straight away instead of it being buried in the floor.
                // In the air it starts lower, so you fall onto it.
                const gap = this.physics.isOnFloor ? STAND_GAP : undefined;
                // The road grows the way you hold, else the way you are
                // moving, else towards the mouse.

                const held = snap8(aim).x;
                const vx = this.physics.velocity.x;
                const dirX: 1 | -1 =
                    held !== 0
                        ? held > 0
                            ? 1
                            : -1
                        : Math.abs(vx) > 10
                          ? vx > 0
                              ? 1
                              : -1
                          : Math.cos(this.aimAngle) < 0
                            ? -1
                            : 1;
                this.glideRoadBuilder.buildFirst(
                    { x: p.x, y: p.y },
                    gap,
                    dirX,
                    this.roadKind,
                );
                this.roadStarted = true;
            }
            // Every frame: grow the tip (keeps its heading if nothing is held).
            this.glideRoadBuilder.update(dt, snap8(aim));
        } else if (this.roadStarted) {
            // Glide ended (released, or out of energy): the road keeps crumbling.
            this.glideRoadBuilder.beginDecay();
            this.roadStarted = false;
        }

        // Eats the road from the back (does nothing unless it is decaying).
        this.glideRoadBuilder.updateDecay(dt);

        this.aimAngle = Math.atan2(
            move_input.mouse.y - this.physics.position.y,
            move_input.mouse.x - this.physics.position.x,
        );
        if (!this.predicting) {
            // Standing in an enemy's fire road burns.
            if (
                this.shieldHp === 0 &&
                GlideRoadBuilder.burnAt(
                    this.world,
                    this.physics.position,
                    42,
                    this.physics.collider,
                )
            ) {
                this.takeDamage(this.fireDps * dt, false);
                if (this.dead) return;
            }

            this.updateHealth(dt);

            // Aim and shoot.
            this.updateShooting(dt, move_input);
        }

        // While gliding (or still riding a road) platforms don't block us.
        this.physics.setGlidePass(gliding || this.physics.isGrinding);

        this.physics.update(dt, move_input);
    }
}
