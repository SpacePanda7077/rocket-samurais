import { QueryFilterFlags, Ray, World } from "@dimforge/rapier2d-compat";
import { Math as PMath, Scene } from "phaser";
import { Player, PlayerOptions } from "./Player";
import type { FullInput } from "../Controls";
import { GlideRoadBuilder } from "../map/GlideRoad";
import { glidePassable } from "../map/Collision";

type P = { x: number; y: number };

/**
 * An AI opponent. It is a normal Player driven by a "brain": every frame the
 * brain looks at the target and builds the same MoveInput a human would, so
 * the bot walks, jumps, glides on roads, shoots rockets and takes knockback
 * and damage exactly like you do.
 *
 *   const bot = new Bot(scene, world, new GlideRoadBuilder(scene, world), x, y, { rockets });
 *   bot.update(dt, player);   // before world.step()
 *   bot.sync();               // after world.step(), next to player.sync()
 */
export type Personality = "balanced" | "rusher" | "sniper";

export interface BotOptions extends PlayerOptions {
    personality?: Personality;
}

export class Bot {
    player: Player;
    private world: World;

    // ---- tuning ----
    /** How far it can see you. */
    sightRange = 1200;
    /** Closer than this horizontally: back away. */
    keepAwayDist = 260;
    /** Further than this horizontally: walk closer. */
    approachDist = 600;
    /** Aim wobble in radians (bigger = worse shot). */
    aimError = 0.4;
    /** Seconds between spotting you and the first shot. */
    reactionTime = 0.4;
    /** Minimum seconds between jumps. */
    jumpCooldown = 0.9;
    /** Starts gliding when you are this many pixels above it... */
    glideStartAbove = 150;
    /** ...and stops once you are less than this far above. */
    glideStopAbove = 60;

    // ---- state ----
    private strafeDir: 1 | -1 = 1;
    private strafeTimer = 0;
    private reaction = 0;
    private jumpTimer = 0;
    private gliding = false;
    private jitter = 0;
    private jitterTimer = 0;
    /** The last solid spot we stood on: where to glide back to. */
    private safe: P;
    private recovering = false;
    /** In the middle of a jump across a gap we already checked. */
    private leapTimer = 0;
    /** Attack glides are short and spaced out. */
    private glideTime = 0;
    private glideWait = 0;
    /** Is the attack glide going up (-1) or down (1)? */
    private glideDir: 1 | -1 = -1;
    // ---- anti-jitter: stick with a decision for a moment ----
    private facing: 1 | -1 = 1;
    private walk = 0;
    private walkHold = 0;
    private ledgeDir = 0;
    private ledgeTimer = 0;
    private wallWait = 0;
    private wobble = 0;

    constructor(
        scene: Scene,
        world: World,
        glideRoadBuilder: GlideRoadBuilder,
        x: number,
        y: number,
        options: BotOptions = {},
    ) {
        const { personality = "balanced", ...playerOptions } = options;
        this.world = world;
        this.safe = { x, y };
        this.player = new Player(scene, world, glideRoadBuilder, x, y, {
            color: 0x3355ff,
            ...playerOptions,
        });
        // Bots shoot a little slower than a human can.
        this.player.fireCooldown = 1.3;
        // Bots get much less aim assist than you do.
        this.player.aimAssistScale = 0.15;

        // Personalities are just different numbers.
        if (personality === "rusher") {
            // Runs at you, glides eagerly, shoots fast and sloppily.
            this.keepAwayDist = 100;
            this.approachDist = 300;
            this.aimError = 0.18;
            this.reactionTime = 0.25;
            this.jumpCooldown = 0.6;
            this.glideStartAbove = 120;
            this.player.fireCooldown = 1.0;
            this.player.aimAssistScale = 1; // sloppy, so it needs a bit more
        } else if (personality === "sniper") {
            // Keeps its distance, sees far, shoots rarely but accurately.
            this.keepAwayDist = 550;
            this.approachDist = 900;
            this.aimError = 0.04;
            this.reactionTime = 0.7;
            this.sightRange = 1600;
            this.player.fireCooldown = 1.8;
            this.player.aimAssistScale = 0.2; // accurate already
        }
        // Make its road look different from yours.
        glideRoadBuilder.color = 0xffb3b3;
        glideRoadBuilder.glowColor = 0xff4c4c;
    }

    get isDead() {
        return this.player.isDead;
    }

    update(dt: number, target: Player) {
        this.player.update(dt, this.think(dt, target));
    }

    sync() {
        this.player.sync();
    }

    // ---------------------------------------------------------------- brain

    private idle(me: P): FullInput {
        return {
            horizontal: 0,
            jump: false,
            isGliding: false,
            isShooting: false,
            aim: { x: 0, y: 0 },
            mouse: { x: me.x + 100, y: me.y },
        };
    }

    /** Is there nothing solid between us and the target? */
    private canSee(me: P, t: P, target: Player) {
        const dx = t.x - me.x;
        const dy = t.y - me.y;
        const d = Math.hypot(dx, dy);
        if (d < 1) return true;

        const ray = new Ray({ x: me.x, y: me.y }, { x: dx / d, y: dy / d });
        const hit = this.world.castRay(
            ray,
            d,
            true,
            QueryFilterFlags.EXCLUDE_SENSORS, // roads don't block sight
            undefined,
            this.player.physics.collider, // not ourselves
        );
        return !!hit && hit.collider.handle === target.physics.collider.handle;
    }

    /** Is there map (ground or platform) somewhere under this point? */
    private groundBelow(x: number, y: number, depth = 2000) {
        const hit = this.world.castRay(
            new Ray({ x, y }, { x: 0, y: 1 }),
            depth,
            true,
            QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            this.player.physics.collider,
            undefined,
            (c) => c.parent() === null, // map only, not players or roads
        );
        return !!hit;
    }

    /** Is the straight line a -> b cut off by ground we can never pass? */
    private groundBetween(a: P, b: P) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        if (d < 1) return false;
        const hit = this.world.castRay(
            new Ray({ x: a.x, y: a.y }, { x: dx / d, y: dy / d }),
            d,
            true,
            QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            this.player.physics.collider,
            undefined,
            (c) => c.parent() === null && !glidePassable.has(c.handle),
        );
        return !!hit;
    }

    /** Get back to land: glide towards the last safe spot. */
    private recover(me: P): FullInput {
        const body = this.player.physics;
        const goal = { x: this.safe.x, y: this.safe.y - 80 };
        const toGoal: 1 | -1 = goal.x >= me.x ? 1 : -1;

        // Stuck under the ground? Get out sideways before climbing.
        const under = this.groundBetween(me, { x: me.x, y: me.y - 250 });
        const dirX = under ? -toGoal : toGoal;
        const dirY = under ? 0 : me.y > goal.y ? -1 : 0;

        // Start once we are falling, so we drop onto the road we make.
        const glide =
            !this.player.isExhausted && (this.gliding || body.velocity.y >= 0);
        this.gliding = glide;

        return {
            horizontal: Math.abs(goal.x - me.x) > 30 ? toGoal : 0,
            jump: body.isOnWall && body.velocity.y > 0, // wall jump if we can
            isGliding: glide,
            isShooting: false,
            aim: { x: dirX, y: dirY },
            // The road grows towards the "mouse".
            mouse: { x: me.x + dirX * 100, y: me.y + dirY * 100 },
        };
    }

    private think(dt: number, target: Player): FullInput {
        const body = this.player.physics;
        const me = body.position;

        if (this.player.isDead || target.isDead) {
            this.gliding = false;
            this.recovering = false;
            if (this.player.isDead) this.leapTimer = 0;
            // Still save ourselves if you died while we were in the air.
            if (this.player.isDead || this.groundBelow(me.x, me.y)) {
                return this.idle(me);
            }
        }

        // ---- remember safe ground, and notice when we are over the void ----
        this.leapTimer -= dt;
        const landSides =
            this.groundBelow(me.x - 40, me.y, 80) &&
            this.groundBelow(me.x + 40, me.y, 80);
        if (body.isOnFloor && landSides) this.safe = { x: me.x, y: me.y };

        // Rescued as soon as there is land under us: let go of the road.
        const overLand =
            this.groundBelow(me.x - 30, me.y, 400) &&
            this.groundBelow(me.x + 30, me.y, 400);
        if (this.recovering && (body.isOnFloor || overLand)) {
            this.recovering = false;
            this.gliding = false;
            this.glideWait = 3;
        } else if (!this.gliding && this.leapTimer <= 0) {
            if (!this.groundBelow(me.x, me.y)) this.recovering = true;
        }
        if (this.recovering) return this.recover(me);

        const t = target.physics.position;
        const dx = t.x - me.x;
        const dy = t.y - me.y;
        const dist = Math.hypot(dx, dy);
        // Don't flip back and forth when you are right above or below us.
        if (Math.abs(dx) > 40) this.facing = dx > 0 ? 1 : -1;
        const toward = this.facing;

        this.jumpTimer -= dt;
        this.strafeTimer -= dt;
        this.jitterTimer -= dt;

        // ---- see ----
        const seen = dist < this.sightRange && this.canSee(me, t, target);
        if (!seen) this.reaction = this.reactionTime;
        else this.reaction -= dt;

        // ---- move: keep a comfortable distance, strafe in between ----
        if (this.strafeTimer <= 0) {
            this.strafeDir = Math.random() < 0.5 ? 1 : -1;
            this.strafeTimer = PMath.FloatBetween(1, 2.5);
        }
        this.wallWait -= dt;
        if (body.isOnWall && this.wallWait <= 0) {
            this.strafeDir = this.strafeDir === 1 ? -1 : 1;
            this.wallWait = 0.6;
        }

        const adx = Math.abs(dx);
        let horizontal: number;
        if (adx > this.approachDist) horizontal = toward;
        else if (adx < this.keepAwayDist) horizontal = -toward;
        else horizontal = this.strafeDir;

        // ---- glide up or down to reach the target ----
        this.glideWait -= dt;
        if (this.gliding) {
            this.glideTime += dt;
            if (
                this.glideTime > 1.5 ||
                // close enough in height
                dy * this.glideDir < this.glideStopAbove ||
                this.player.energyRatio < 0.35 || // keep some to get home
                this.groundBetween(me, t)
            ) {
                this.gliding = false;
                this.glideWait = 4;
            }
        } else if (
            this.glideWait <= 0 &&
            Math.abs(dy) > this.glideStartAbove &&
            Math.abs(dx) < 800 &&
            !this.player.isExhausted &&
            this.player.energyRatio > 0.6 &&
            !this.groundBetween(me, t)
        ) {
            this.gliding = true;
            this.glideTime = 0;
            this.glideDir = dy < 0 ? -1 : 1;
        }
        if (this.gliding) horizontal = toward;

        // ---- jump: get over walls, dodge rockets, hop up to a close target ----
        let dodge = false;
        for (const r of this.player.rockets.nearbyRockets(
            me,
            350,
            body.collider,
        )) {
            const rx = me.x - r.pos.x;
            const ry = me.y - r.pos.y;
            const d = Math.hypot(rx, ry);
            if (d > 1 && (r.dir.x * rx + r.dir.y * ry) / d > 0.85) dodge = true;
        }

        let jump = false;
        // Hold a walking direction briefly, so we don't twitch when the
        // distance sits right on a threshold.
        this.walkHold -= dt;
        if (horizontal !== this.walk && this.walkHold <= 0) {
            this.walk = horizontal;
            this.walkHold = 0.35;
        }
        horizontal = this.walk;

        // ---- ledges: never walk into the void ----
        // Having just stopped at an edge, don't creep back towards it.
        this.ledgeTimer -= dt;
        if (this.ledgeTimer > 0 && horizontal === this.ledgeDir) horizontal = 0;
        let gapJump = false;
        if (body.isOnFloor && !this.gliding && horizontal !== 0) {
            if (!this.groundBelow(me.x + horizontal * 45, me.y)) {
                // Is there land within jumping distance?
                if (this.groundBelow(me.x + horizontal * 260, me.y - 40)) {
                    gapJump = true;
                } else {
                    this.ledgeDir = horizontal;
                    this.ledgeTimer = 1;
                    horizontal = 0;
                    this.strafeDir = this.strafeDir === 1 ? -1 : 1;
                }
            }
        }

        if (gapJump) {
            jump = true;
            this.leapTimer = 1;
        } else if (body.isOnFloor && this.jumpTimer <= 0 && !this.gliding) {
            const blocked = body.isOnWall && horizontal !== 0;
            const hop = dy < -120 && adx < 300;
            const fidget = seen && Math.random() < dt * 0.25;
            // A jump can't be steered, so only jump if we will land.
            const lands =
                horizontal === 0 ||
                this.groundBelow(me.x + horizontal * 300, me.y - 40);
            if (lands && (blocked || dodge || hop || fidget)) {
                jump = true;
                this.jumpTimer = this.jumpCooldown;
            }
        }

        // ---- shoot: lead the target a little, with some aim error ----
        if (this.jitterTimer <= 0) {
            this.jitter = PMath.FloatBetween(-this.aimError, this.aimError);
            this.jitterTimer = 0.4;
        }
        const lead = (dist / 800) * 0.6;
        const aimX = t.x + target.physics.velocity.x * lead;
        // Ease into each new aim error instead of snapping to it.
        this.wobble += (this.jitter - this.wobble) * Math.min(1, 8 * dt);
        const aimAngle = Math.atan2(t.y - me.y, aimX - me.x) + this.wobble;
        const reach = Math.max(dist, 50);
        const mouse = {
            x: me.x + Math.cos(aimAngle) * reach,
            y: me.y + Math.sin(aimAngle) * reach,
        };
        // Not too close: its own blast would throw it around.
        const isShooting =
            !this.gliding && seen && this.reaction <= 0 && dist > 140;
        // While gliding the "mouse" steers the road, so point it your way.
        if (this.gliding) {
            mouse.x = me.x + toward * 100;
            mouse.y = me.y + this.glideDir * 100;
        }

        // ---- items: fire special rockets at a target it can see, lay special roads while gliding ----
        let useItem = false;
        const next = this.player.items[0];
        if (next?.rocket) {
            useItem = seen && dist < 900 && this.player.ammo === 0;
        } else if (next?.road) {
            useItem = this.gliding && this.player.roadKind === "normal";
        }

        return {
            horizontal,
            jump,
            useItem,
            isGliding: this.gliding,
            isShooting,
            aim: this.gliding
                ? { x: toward, y: this.glideDir }
                : { x: horizontal, y: 0 },
            mouse,
        };
    }
}
