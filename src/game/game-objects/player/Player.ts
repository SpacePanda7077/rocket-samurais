import { roadColors, skinTint, type RoadDef, type SkinDef } from "../../../../server/src/sim/cosmetics";
import { World } from "@dimforge/rapier2d-compat";
import { GameObjects, Math as PMath, Scene } from "phaser";
import { Physics } from "./Physics";
import { GlideRoadBuilder } from "../map/GlideRoad";
import { RocketManager } from "../Rockets";
import type { Explosion } from "../Rockets";
import { ROCKETS } from "../Powerups";
import type { PowerupDef, RoadKind, RocketKind } from "../Powerups";
import type { FullInput } from "../Controls";
import { MathHelper } from "../utils/Math-Helper";
import { MobileControls } from "../MobileControls";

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

const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");

export interface PlayerOptions {
    /**
     * Share ONE rocket manager between every player and bot so blasts hurt
     * everybody. If you pass it, call rockets.update(dt) yourself each frame.
     * Without it the player makes (and updates) its own.
     */
    rockets?: RocketManager;
    /** Body colour. */
    color?: number;
    /** Cosmetics: an animated skin changes the tint every frame. */
    skin?: SkinDef;
    /** Look of this character's normal glide road. */
    road?: RoadDef;
    /**
     * Falling below this y (in pixels) kills the player, who then respawns.
     * Use the bottom of the map plus a margin, e.g. map.heightInPixels + 200.
     * Default: never.
     */
    killY?: number;
}

export class Player {
    scene: Scene;
    world: World;
    body: GameObjects.Container;
    /** The rocket launcher drawn on the player. It points at the mouse. */
    launcher: GameObjects.Rectangle;
    physics: Physics;
    glideRoadBuilder: GlideRoadBuilder;
    rockets: RocketManager;
    private roadStarted = false;
    private options: PlayerOptions;
    /** True when this player made its own RocketManager (so it updates it). */
    private ownsRockets = true;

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
    private bars: GameObjects.Graphics;
    private powerText: GameObjects.Text;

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
    aimAssistScale = MobileControls.isTouchDevice() ? 0.8 : 0.6;
    private fireTimer = 0;
    /** Angle from the player to the mouse, in radians. */
    private aimAngle = 0;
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
    private iceBlock: GameObjects.Rectangle;
    /** Strength left in the shield (0 = no shield). */
    shieldHp = 0;
    private shieldMax = 1;
    private shieldTimer = 0;
    private bubble: GameObjects.Arc;

    sprite!: import("../../../export/phaser/skeletor-phaser").Skeleton;

    // ---- pose ----
    /** Which way the character looks. */
    private facing: 1 | -1 = 1;
    /** Scene time until which we hold the aiming pose. */
    private aimUntil = 0;
    /** Last aim, as an offset from the player. */
    private lastAimPoint: P = { x: 0, y: 0 };
    rail:
        | Phaser.Sound.NoAudioSound
        | Phaser.Sound.HTML5AudioSound
        | Phaser.Sound.WebAudioSound;

    constructor(
        scene: Scene,
        world: World,
        glideRoadBuilder: GlideRoadBuilder,
        x: number,
        y: number,
        options: PlayerOptions = {},
    ) {
        this.scene = scene;
        if (!this.scene.sound.get("rail")) {
            this.rail = this.scene.sound.add("rail");
        }
        this.world = world;
        this.glideRoadBuilder = glideRoadBuilder;
        this.options = options;
        this.killY = options.killY ?? Infinity;
        this.spawn = { x, y };
        this.create_body(x, y, options);
    }

    create_body(x: number, y: number, options?: PlayerOptions) {
        this.body = this.scene.add.container(x, y).setDepth(100);
        this.sprite = this.scene.skeletor
            .add(0, 30, "rig")
            .setScale(0.3)
            .play("run")
            .setTint(options?.color ?? 0xffffff);
        this.skin = options?.skin;
        this.roadStyle = options?.road;

        this.launcher = this.scene.add
            .rectangle(0, 0, 300, 50, 0xfff000)
            .setOrigin(0.2, 0.5);
        this.sprite.attachToBone(this.launcher, "hand-R", {
            below: "hand-R",
            at: "tip",
            followRotation: false,
        });
        this.iceBlock = this.scene.add
            .rectangle(0, -6, 64, 84, 0x9fe8ff, 0.5)
            .setStrokeStyle(3, 0xffffff, 0.9)
            .setVisible(false);
        this.bubble = this.scene.add
            .circle(0, -4, SHIELD_RADIUS, 0x3d8bff, 0.2)
            .setStrokeStyle(3, 0xb3d9ff, 0.9)
            .setVisible(false);
        // Added after the sprite, so both are drawn over the character.
        this.body.add([this.sprite, this.iceBlock, this.bubble]);
        this.physics = new Physics(this.world, x, y);
        this.bars = this.scene.add.graphics();
        this.powerText = this.scene.add
            .text(0, 0, "", {
                fontFamily: "monospace",
                fontSize: "12px",
                color: "#ffffff",
                stroke: "#000000",
                strokeThickness: 3,
            })
            .setOrigin(0.5)
            .setDepth(30);

        // This builder's roads belong to us (fire roads don't burn us,
        // shields let our own rockets through).
        this.glideRoadBuilder.owner = this.physics.collider;

        // Lets the grind hop between road segments (on anyone's road) and
        // stay on a growing tip.
        this.physics.setRailLookup((seg, sign) =>
            GlideRoadBuilder.neighborAny(seg, sign),
        );
        this.physics.setRoadGrowing((seg) =>
            GlideRoadBuilder.isGrowingAny(seg),
        );

        // Rockets: shared with everyone if given, else our own.
        if (this.options.rockets) {
            this.rockets = this.options.rockets;
            this.ownsRockets = false;
        } else {
            this.rockets = new RocketManager(this.scene, this.world);
            this.ownsRockets = true;
        }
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
        this.floatText(def.label, def.color);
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
            this.bubble.setVisible(true).setAlpha(1).setScale(1);
        }
        this.floatText(def.label + "!", def.color);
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
        this.sprite.pause();
        this.iceBlock.setVisible(true);
    }

    private thaw() {
        this.frozenTimer = 0;
        this.sprite.resume();
        this.iceBlock.setVisible(false);
    }

    /** Every hit wears the bubble down: it gets fainter and tighter. */
    private hitShield(damage: number) {
        this.shieldHp -= damage;
        if (this.shieldHp <= 0) {
            this.dropShield();
            return;
        }
        const left = this.shieldHp / this.shieldMax;
        this.bubble.setScale(0.8 + 0.2 * left);
        // Blink, then settle at the weaker look.
        this.scene.tweens.killTweensOf(this.bubble);
        this.bubble.setAlpha(0.1);
        this.scene.tweens.add({
            targets: this.bubble,
            alpha: 0.35 + 0.65 * left,
            duration: 200,
        });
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
        this.bubble.setVisible(false);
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
            this.floatText(String(Math.round(amount)), 0xff6666);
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
        this.body.setVisible(false);
        this.bars.clear();
        this.powerText.setVisible(false);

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
        this.body.setVisible(true);
    }

    /** Floating text above the player (damage numbers, pickup names). */
    private floatText(text: string, color: number) {
        const p = this.physics.position;
        const t = this.scene.add
            .text(p.x, p.y - 64, text, {
                fontFamily: "monospace",
                fontSize: "16px",
                color: hex(color),
                stroke: "#000000",
                strokeThickness: 3,
            })
            .setOrigin(0.5)
            .setDepth(30);
        this.scene.tweens.add({
            targets: t,
            y: t.y - 40,
            alpha: 0,
            duration: 700,
            onComplete: () => t.destroy(),
        });
    }

    // ----------------------------------------------------------------- draw

    sync() {
        this.applyCosmetics();
        if (this.dead) return;
        const position = this.physics.position;
        this.body.setPosition(position.x, position.y);
        this.body.setRotation(this.physics.tilt);
        this.drawBars(position);
        this.drawPowerText(position);
    }

    private skin?: SkinDef;
    private roadStyle?: RoadDef;

    /** Animated skins and roads change a little every frame. */
    private applyCosmetics() {
        const t = this.scene.time.now / 1000;
        if (this.skin?.anim) this.sprite.setTint(skinTint(this.skin, t));
        if (this.roadStyle) {
            this.glideRoadBuilder.restyle(roadColors(this.roadStyle, t), !!this.roadStyle.anim);
        }
    }

    /** What is running now, and the items waiting in your slots. */
    private drawPowerText(pos: P) {
        const lines: string[] = [];

        const active: string[] = [];
        if (this.ammo > 0) {
            active.push(`${ROCKETS[this.rocketKind].label} x${this.ammo}`);
        }
        if (this.roadKind !== "normal") {
            active.push(
                `${this.roadKind.toUpperCase()} ROAD ${Math.ceil(this.roadTimer)}s`,
            );
        }
        if (this.shieldHp > 0) {
            active.push(
                `SHIELD ${Math.ceil((this.shieldHp / this.shieldMax) * 100)}%`,
            );
        }
        if (active.length) lines.push(active.join("  "));

        if (this.items.length) {
            const slots: string[] = [];
            for (let i = 0; i < this.maxItems; i++) {
                slots.push(this.items[i] ? `[${this.items[i].label}]` : "[ ]");
            }
            lines.push(slots.join(" "));
        }

        this.powerText.setVisible(lines.length > 0);
        if (lines.length === 0) return;
        this.powerText.setText(lines.join("\n"));
        this.powerText.setPosition(pos.x, pos.y - 90);
    }

    /** Small energy and health bars above the player. Delete this if you use a HUD instead. */
    private drawBars(pos: P) {
        const g = this.bars;
        g.clear();

        const w = 40;
        const h = 5;
        const x = pos.x - w / 2;
        let y = pos.y - 48;

        if (this.energy < this.maxEnergy) {
            g.fillStyle(0x000000, 0.5);
            g.fillRect(x - 1, y - 1, w + 2, h + 2);
            g.fillStyle(this.exhausted ? 0xff5555 : 0x4cc9f0, 1);
            g.fillRect(x, y, w * this.energyRatio, h);
            y -= h + 4;
        }

        if (this.health < this.maxHealth) {
            g.fillStyle(0x000000, 0.5);
            g.fillRect(x - 1, y - 1, w + 2, h + 2);
            g.fillStyle(0x55dd55, 1);
            g.fillRect(x, y, w * (this.health / this.maxHealth), h);
        }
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
        const now = this.scene.time.now;

        // Desktop has no "aiming" flag: the mouse is always aiming.
        if (move_input.aiming ?? true) {
            this.aimUntil = now + 300; // hold the pose briefly after a shot
            this.lastAimPoint = {
                x: move_input.mouse.x - p.x,
                y: move_input.mouse.y - p.y,
            };
        }
        const aiming = now < this.aimUntil;

        // Face the aim while aiming, otherwise the way you're moving.
        const dx = aiming ? this.lastAimPoint.x : move_input.horizontal * 100;
        if (Math.abs(dx) > 40) this.facing = dx > 0 ? 1 : -1;

        // Offset from the player, always on the side we're facing.
        const tx =
            this.facing *
            (aiming ? Math.max(40, Math.abs(this.lastAimPoint.x)) : 300);
        const ty = aiming ? this.lastAimPoint.y : 0;

        // The spine leans 35 degrees at most.
        const lean = PMath.Clamp(
            Math.atan2(ty, Math.abs(tx)),
            PMath.DegToRad(-35),
            PMath.DegToRad(35),
        );

        this.sprite.faceTowards(p.x + tx);
        this.sprite.aimAttached(this.launcher, p.x + tx, p.y + ty);
        this.sprite.aimBone(
            "spine-1",
            p.x + this.facing * Math.cos(lean) * 300,
            p.y + Math.sin(lean) * 300,
            { offset: PMath.DegToRad(-60) },
        );

        if (move_input.isGliding) {
            this.sprite.play("grind");
        } else if (!this.physics.isOnFloor) {
            const anim = this.physics.velocity.y < 0 ? "jump" : "fall";
            this.sprite.play(anim, { fade: 0.2 });
        } else {
            this.sprite.play(move_input.horizontal !== 0 ? "run" : "idle");
        }
    }

    // --------------------------------------------------------------- update

    update(dt: number, move_input: FullInput) {
        // A pressed power-up slot (keys 1-3 or a tap on a touch slot).
        if (move_input.useItemSlot !== undefined) this.useItem(move_input.useItemSlot);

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
            this.respawnTimer -= dt;
            this.glideRoadBuilder.updateDecay(dt);
            if (this.ownsRockets) this.rockets.update(dt);
            if (this.respawnTimer <= 0) this.respawn();
            return;
        }

        // Fell out of the world: die now, come back at the spawn point.
        if (this.physics.position.y > this.killY) {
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
        this.autoUseItems(gliding);

        // The tip of our road got blown up: start a fresh road.
        if (gliding && this.roadStarted && !this.glideRoadBuilder.isBuilding) {
            this.roadStarted = false;
        }

        // Road first, so the grind sees this frame's road state.
        if (gliding) {
            // Glide just started: lay the flat platform under the player.
            const position = this.physics.position;
            const aim_angle = MathHelper.angleTo(
                position,
                move_input.steer ?? move_input.mouse,
            );
            if (this.rail && !this.rail.isPlaying) {
                this.rail.play({ loop: true });
            }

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
        } else {
            if (this.rail) {
                this.rail.stop();
            }
        }

        // Eats the road from the back (does nothing unless it is decaying).
        this.glideRoadBuilder.updateDecay(dt);

        // Standing in an enemy's fire road burns.
        if (
            this.shieldHp === 0 &&
            GlideRoadBuilder.burnAt(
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

        // Rockets before physics, so a blast knocks us back this same frame.
        if (this.ownsRockets) this.rockets.update(dt);

        // While gliding (or still riding a road) platforms don't block us.
        this.physics.setGlidePass(gliding || this.physics.isGrinding);

        this.physics.update(dt, move_input);
    }
}
