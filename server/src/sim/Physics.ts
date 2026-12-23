import {
    Collider,
    ColliderDesc,
    KinematicCharacterController,
    QueryFilterFlags,
    Ray,
    RigidBody,
    RigidBodyDesc,
    RoundCuboid,
    Vector2,
    World,
} from "@dimforge/rapier2d-compat";
import {
    JUMP_HEIGHT,
    JUMP_TIME_TO_DESCENT,
    JUMP_TIME_TO_PEAK,
    MOVE_SPEED,
} from "./Constants";
import { SurfaceContacts } from "./SurfaceContacts";
import type { Segment } from "./GlideRoad";
import { glidePassable } from "./Collision";
import { ROAD_SPEED } from "./Powerups";
import type { FullInput } from "./Controls";

const GRIND_SPEED = 400; // pixels per second along the rail (a bit above road growSpeed)
const GRIND_RAY = 60; // how far below the player's center to look for a rail
const RAIL_HALF_THICKNESS = 3; // road thickness 6 / 2
const GRIND_COOLDOWN = 0.25; // seconds before you can re-attach after leaving
const TILT_SPEED = 14; // how fast the body eases toward the slope angle

// ---- body shape: rounded rectangle ----
const PLAYER_HALF_W = 12; // half-width of the body
const PLAYER_HALF = 24; // half-height of the body
const CORNER_RADIUS = 6; // how round the corners are (max 12 = full capsule)

// ---- wall slide / wall jump ----
const WALL_SLIDE_SPEED = 140; // max fall speed while sliding down a wall
const WALL_RAY = 18; // half-width 12 + 6 px of reach

// How fast carried momentum decays (higher = stops sooner).
const MOMENTUM_DECAY_GROUND = 6;
const MOMENTUM_DECAY_AIR = 0.4;

/** Shortest signed difference between two angles, in (-PI, PI]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

type RailLookup = (seg: Segment, sign: 1 | -1) => Segment | undefined;

export class Physics {
    world: World;
    rigidBody: RigidBody;
    collider: Collider;
    character_controller: KinematicCharacterController;
    contacts: SurfaceContacts;

    JUMP_VELOCITY = (2 * JUMP_HEIGHT) / JUMP_TIME_TO_PEAK;
    JUMP_GRAVITY = (2 * JUMP_HEIGHT) / (JUMP_TIME_TO_PEAK * JUMP_TIME_TO_PEAK);
    FALL_GRAVITY =
        (2 * JUMP_HEIGHT) / (JUMP_TIME_TO_PEAK * JUMP_TIME_TO_DESCENT);
    MAX_FALL_SPEED = 1200;
    velocity: Vector2 = { x: 0, y: 0 };

    /** Current body tilt in radians (0 = upright). Use it to rotate the sprite. */
    tilt = 0;

    private readonly up: Vector2 = { x: 0, y: -1 };

    // ---- grinding state ----
    // sign: +1 = forward along the road (the way it grows), -1 = backward.
    //       Chosen when we land: the way we are moving (growing roads: forward).
    // side: which side of the rail we stand on, fixed when we land. It is
    //       relative to the rail's travel direction, so we stay on the same
    //       side through loops and upside-down sections.
    private grind: {
        seg: Segment;
        s: number;
        sign: 1 | -1;
        side: 1 | -1;
        flips: number;
        shift: number; // seg.startShift we last accounted for (road decay)
    } | null = null;
    private grindCooldown = 0;
    private railLookup?: RailLookup;
    private roadGrowing?: (seg: Segment) => boolean;

    // ---- momentum carried off the rail ----
    private railVel: Vector2 = { x: 0, y: 0 }; // velocity along the rail, last frame
    private momentumX = 0; // horizontal speed carried off the rail

    // ---- jump lock: no air control after a jump ----
    // Once you jump, your horizontal speed is frozen until you land.
    private airLocked = false;
    private lockedVelX = 0;

    // ---- gliding passes through platforms (not through the ground) ----
    private glideFlag = false;
    /** True while platforms are ignored: gliding, or still inside one afterwards. */
    private passActive = false;
    /** Slightly smaller than the body, so resting on a platform doesn't count as inside it. */
    private readonly overlapShape = new RoundCuboid(
        PLAYER_HALF_W - 2 - CORNER_RADIUS,
        PLAYER_HALF - 2 - CORNER_RADIUS,
        CORNER_RADIUS,
    );
    private readonly notPassable = (c: Collider) =>
        !glidePassable(this.world).has(c.handle);

    constructor(world: World, x: number, y: number) {
        this.world = world;
        this.create_body(x, y);
    }

    create_body(x: number, y: number) {
        const rb_desc = RigidBodyDesc.kinematicPositionBased().setTranslation(
            x,
            y,
        );
        this.rigidBody = this.world.createRigidBody(rb_desc);
        // roundCuboid takes the INNER half-extents; the border radius is added
        // on top, so the outer shape is exactly 24 x 48.
        this.collider = this.world.createCollider(
            ColliderDesc.roundCuboid(
                PLAYER_HALF_W - CORNER_RADIUS,
                PLAYER_HALF - CORNER_RADIUS,
                CORNER_RADIUS,
            ),
            this.rigidBody,
        );
        this.character_controller = this.world.createCharacterController(0.5);
        this.character_controller.setUp(this.up);
        this.character_controller.enableSnapToGround(2);

        this.contacts = new SurfaceContacts(this.character_controller, this.up);
    }

    /** Player tells us every frame whether it is gliding (or grinding). */
    setGlidePass(gliding: boolean) {
        this.glideFlag = gliding;
    }

    /** -1 / 1 if a wall is touching our left / right side, else 0. */
    private wallDir(): -1 | 0 | 1 {
        const p = this.rigidBody.translation();
        for (const d of [1, -1] as const) {
            const hit = this.world.castRay(
                new Ray({ x: p.x, y: p.y }, { x: d, y: 0 }),
                WALL_RAY,
                true,
                QueryFilterFlags.EXCLUDE_SENSORS,
                undefined,
                this.collider,
                undefined,
                this.passActive ? this.notPassable : undefined,
            );
            if (hit) return d;
        }
        return 0;
    }

    /** Are we still inside a platform? (Then it stays ignored until we are out.) */
    private overlapsPassable() {
        if (glidePassable(this.world).size === 0) return false;
        const hit = (this.world as any).intersectionWithShape?.(
            this.rigidBody.translation(),
            this.rigidBody.rotation(),
            this.overlapShape,
            undefined,
            undefined,
            this.collider,
            undefined,
            (c: Collider) => glidePassable(this.world).has(c.handle),
        );
        return hit != null;
    }

    private refreshPass() {
        if (this.glideFlag) this.passActive = true;
        else if (this.passActive) this.passActive = this.overlapsPassable();
    }

    get position() {
        return this.rigidBody.translation();
    }

    get grindSegment() {
        return this.grind?.seg;
    }

    get isGrinding() {
        return this.grind !== null;
    }

    // Thin pass-throughs so the rest of your game code doesn't change
    get isOnFloor() {
        return this.contacts.isOnFloor;
    }
    get isOnWall() {
        return this.contacts.isOnWall;
    }
    get isOnCeiling() {
        return this.contacts.isOnCeiling;
    }
    get wallSide() {
        return this.contacts.wallSide;
    }

    /** Lets the grind move to the next/previous road segment. */
    setRailLookup(fn: RailLookup) {
        this.railLookup = fn;
    }

    /** Tells the grind whether the road a segment belongs to is still growing this frame. */
    setRoadGrowing(fn: (seg: Segment) => boolean) {
        this.roadGrowing = fn;
    }

    /** Ease the body (and its collider) toward a rotation angle, the short way round. */
    private applyTilt(target: number, dt: number) {
        const diff = wrap(target - this.tilt);
        this.tilt += diff * Math.min(1, TILT_SPEED * dt);
        if (Math.abs(wrap(target - this.tilt)) < 0.001) this.tilt = target;
        this.tilt = wrap(this.tilt);
        this.rigidBody.setNextKinematicRotation(this.tilt);
    }

    move(desired: Vector2) {
        this.character_controller.computeColliderMovement(
            this.collider,
            desired,
            QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            this.passActive ? this.notPassable : undefined,
        );
        this.contacts.update();

        const corrected = this.character_controller.computedMovement();
        const pos = this.rigidBody.translation();
        this.rigidBody.setNextKinematicTranslation({
            x: pos.x + corrected.x,
            y: pos.y + corrected.y,
        });
    }

    jump() {
        if (this.isOnFloor) {
            this.velocity.y = -this.JUMP_VELOCITY;
        }
    }

    /**
     * Blast knockback: pushes the player away from (x, y), harder the closer
     * the blast is (full power at the centre, none at `radius`). Works on the
     * ground, in the air and while grinding (it knocks you off the rail).
     */
    applyExplosion(x: number, y: number, radius: number, power: number) {
        const p = this.rigidBody.translation();
        const dx = p.x - x;
        const dy = p.y - y;
        const dist = Math.hypot(dx, dy);
        if (dist >= radius) return;

        const force = power * (1 - dist / radius);
        // Dead centre: just launch upwards.
        const nx = dist > 1 ? dx / dist : 0;
        const ny = dist > 1 ? dy / dist : -1;

        if (this.grind) this.exitGrind();
        this.grindCooldown = Math.max(this.grindCooldown, 0.2);

        // A blast still moves you in the air: it changes the frozen speed.
        if (this.airLocked) this.lockedVelX += nx * force;
        else this.momentumX += nx * force;
        this.velocity.y = Math.max(-1500, this.velocity.y + ny * force);
    }

    /**
     * Stop dead (frozen in ice): drop off any rail, lose all sideways speed
     * and don't grab a rail for `seconds`. Gravity still applies.
     */
    halt(seconds: number) {
        if (this.grind) this.exitGrind();
        this.velocity.x = 0;
        this.velocity.y = Math.max(0, this.velocity.y);
        this.momentumX = 0;
        this.airLocked = false;
        this.lockedVelX = 0;
        this.grindCooldown = seconds;
    }

    /** Everything needed to resume movement from this exact moment. */
    save() {
        const p = this.rigidBody.translation();
        const { seg, ...grind } = this.grind ?? { seg: undefined };
        return {
            x: p.x,
            y: p.y,
            velocity: { ...this.velocity },
            tilt: this.tilt,
            grind: seg ? (grind as Omit<NonNullable<Physics["grind"]>, "seg">) : null,
            grindCooldown: this.grindCooldown,
            railVel: { ...this.railVel },
            momentumX: this.momentumX,
            airLocked: this.airLocked,
            lockedVelX: this.lockedVelX,
            glideFlag: this.glideFlag,
            passActive: this.passActive,
            contacts: this.contacts.save(),
        };
    }

    load(s: ReturnType<Physics["save"]>, seg?: Segment) {
        this.velocity = { ...s.velocity };
        this.tilt = s.tilt;
        this.grind = s.grind && seg ? { ...s.grind, seg } : null;
        this.grindCooldown = s.grindCooldown;
        this.railVel = { ...s.railVel };
        this.momentumX = s.momentumX;
        this.airLocked = s.airLocked;
        this.lockedVelX = s.lockedVelX;
        this.glideFlag = s.glideFlag;
        this.passActive = s.passActive;
        this.contacts.load(s.contacts);
        this.rigidBody.setTranslation({ x: s.x, y: s.y }, true);
        this.rigidBody.setRotation(s.tilt, true);
        this.rigidBody.setNextKinematicTranslation({ x: s.x, y: s.y });
        this.rigidBody.setNextKinematicRotation(s.tilt);
    }

    /** Put the player back at (x, y) with no speed (respawn). */
    teleport(x: number, y: number) {
        this.grind = null;
        this.velocity.x = 0;
        this.velocity.y = 0;
        this.momentumX = 0;
        this.railVel.x = 0;
        this.railVel.y = 0;
        this.airLocked = false;
        this.lockedVelX = 0;
        this.glideFlag = false;
        this.passActive = false;
        this.grindCooldown = 0;
        this.tilt = 0;
        this.rigidBody.setRotation(0, true);
        this.rigidBody.setTranslation({ x, y }, true);
        this.rigidBody.setNextKinematicTranslation({ x, y });
    }

    private get gravity() {
        return this.velocity.y < 0 ? this.JUMP_GRAVITY : this.FALL_GRAVITY;
    }

    // ---------------------------------------------------------------- grind

    /**
     * Direction, length and the rail's "left of travel" normal (null if too
     * short). The normal is NOT forced to point up any more; multiply it by
     * the grind's `side` to get the side we are standing on.
     */
    private railFrame(seg: Segment) {
        const dx = seg.end.x - seg.start.x;
        const dy = seg.end.y - seg.start.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.001) return null;
        const dir = { x: dx / len, y: dy / len };
        // For a rail heading right this is (0, -1), i.e. up.
        const n = { x: dir.y, y: -dir.x };
        return { dir, n, len };
    }

    /** Grind speed on this kind of road (boost roads are faster). */
    private grindSpeed(seg: Segment) {
        return GRIND_SPEED * ROAD_SPEED[seg.kind];
    }

    private segLength(seg: Segment) {
        return Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);
    }

    /** Remember the velocity we are moving at along the rail this frame. */
    private setRailVel(
        f: { dir: Vector2 },
        sign: 1 | -1 = 1,
        speed = GRIND_SPEED,
    ) {
        this.railVel.x = f.dir.x * sign * speed;
        this.railVel.y = f.dir.y * sign * speed;
    }

    /**
     * Asks the character controller how far we can really get towards
     * `target`: it stops at solid ground and walls. Moves nothing. `clear` is
     * false when something solid was in the way.
     */
    private sweepTo(target: Vector2) {
        const pos = this.rigidBody.translation();
        const desired = { x: target.x - pos.x, y: target.y - pos.y };

        // No snapping here: it would pull us towards the ground and look like a block.
        this.character_controller.disableSnapToGround();
        this.character_controller.computeColliderMovement(
            this.collider,
            desired,
            QueryFilterFlags.EXCLUDE_SENSORS,
            undefined,
            this.passActive ? this.notPassable : undefined,
        );
        this.character_controller.enableSnapToGround(2);

        const m = this.character_controller.computedMovement();
        return {
            x: pos.x + m.x,
            y: pos.y + m.y,
            clear: Math.hypot(desired.x - m.x, desired.y - m.y) <= 2,
        };
    }

    /** Raycast down; if we hit a rail sensor, start grinding on it. */
    private tryStartGrind(input: FullInput) {
        if (this.grindCooldown > 0 || this.velocity.y < 0) return;

        const p = this.rigidBody.translation();
        // Rails are rebuilt every frame while growing; make sure the query
        // pipeline sees the latest colliders (only exists on newer rapier).
        (this.world as any).updateSceneQueries?.();

        const ray = new Ray({ x: p.x, y: p.y }, { x: 0, y: 1 });
        const hit = this.world.castRay(
            ray,
            GRIND_RAY,
            true,
            undefined, // filterFlags: sensors must be allowed
            undefined,
            this.collider, // don't hit ourselves
            undefined,
            // Only accept rails.
            (c) => (c.parent()?.userData as any)?.type === "RAIL",
        );
        if (!hit) return;

        const seg = (hit.collider.parent()?.userData as any)?.seg as
            | Segment
            | undefined;
        if (!seg || !seg.alive) return;
        const f = this.railFrame(seg);
        if (!f) return;

        // Where along the rail are we?
        const rel = { x: p.x - seg.start.x, y: p.y - seg.start.y };
        const s = Math.max(
            0,
            Math.min(f.len, rel.x * f.dir.x + rel.y * f.dir.y),
        );

        // Which side of the rail are we on? Remember it for the whole ride.
        const sideDot = rel.x * f.n.x + rel.y * f.n.y;
        const side: 1 | -1 =
            Math.abs(sideDot) > 0.5
                ? sideDot > 0
                    ? 1
                    : -1
                : f.n.y <= 0
                  ? 1
                  : -1; // fallback: the side that faces up

        // A rail that is buried in the ground can't be ridden: the spot we
        // would stand on is inside something solid.
        const standOff = PLAYER_HALF + RAIL_HALF_THICKNESS;
        const stand = this.sweepTo({
            x: seg.start.x + f.dir.x * s + f.n.x * side * standOff,
            y: seg.start.y + f.dir.y * s + f.n.y * side * standOff,
        });
        if (!stand.clear) return;

        // Which way along the rail? A road that is still growing is always
        // ridden forward (so we stay glued to its tip). On any other rail we
        // slide the way we were already moving.
        let sign: 1 | -1 = 1;
        if (!this.roadGrowing?.(seg)) {
            const vx =
                this.velocity.x !== 0
                    ? this.velocity.x
                    : input.horizontal * MOVE_SPEED;
            // On a steep rail horizontal speed says little: use the fall instead.
            const along =
                Math.abs(f.dir.x) >= 0.3
                    ? vx * f.dir.x
                    : this.velocity.y * f.dir.y;
            if (Math.abs(along) > 1) sign = along > 0 ? 1 : -1;
        }

        // Fresh ride: clear any old momentum.
        this.airLocked = false;
        this.momentumX = 0;
        this.railVel.x = 0;
        this.railVel.y = 0;

        // Start sliding (direction chosen above).
        this.grind = {
            seg,
            s,
            sign,
            side,
            flips: seg.flips,
            shift: seg.startShift,
        };
        this.velocity.x = 0;
        this.velocity.y = 0;
    }

    private exitGrind(extraY = 0) {
        this.grind = null;
        // Carry the rail's velocity off with us (jumping adds on top of it).
        this.velocity.y = this.railVel.y + extraY;
        this.momentumX = this.railVel.x;
        this.grindCooldown = GRIND_COOLDOWN;
        // The tilt eases back to upright in update().
    }

    private updateGrind(dt: number, input: FullInput) {
        const g = this.grind!;

        // Road was removed (glide ended) -> just fall, keeping momentum.
        if (!g.seg.alive) {
            this.exitGrind();
            return;
        }

        // Jump off.
        if (input.jump) {
            this.exitGrind(-this.JUMP_VELOCITY);
            // Jumping off a rail keeps the rail's speed, with no air control.
            this.airLocked = true;
            this.lockedVelX = this.momentumX;
            this.momentumX = 0;
            return;
        }

        // The road's first segment had its start/end swapped under us:
        // mirror our position and stay on the same physical side.
        if (g.flips !== g.seg.flips) {
            g.s = Math.max(0, g.seg.flipLength - g.s);
            g.flips = g.seg.flips;
            g.side = g.side === 1 ? -1 : 1;
        }

        // The back of the road crumbled forward: our distance from the start
        // got smaller by the same amount.
        if (g.shift !== g.seg.startShift) {
            g.s -= g.seg.startShift - g.shift;
            g.shift = g.seg.startShift;
        }

        let f = this.railFrame(g.seg);
        if (!f) {
            this.exitGrind();
            return;
        }

        const speed = this.grindSpeed(g.seg);
        g.s += g.sign * speed * dt;

        // Walk across segment boundaries.
        for (let guard = 0; guard < 8; guard++) {
            const len = this.segLength(g.seg);
            if (g.s > len) {
                const next = this.railLookup?.(g.seg, 1);
                if (!next || !next.alive) {
                    g.s = len;
                    // Still growing: stay glued to the tip and keep riding it.
                    if (this.roadGrowing?.(g.seg)) break;
                    f = this.railFrame(g.seg) ?? f;
                    this.setRailVel(f, g.sign, speed);
                    this.exitGrind();
                    return;
                }
                g.s -= len;
                g.seg = next;
                g.flips = g.seg.flips;
                g.shift = g.seg.startShift;
            } else if (g.s < 0) {
                const prev = this.railLookup?.(g.seg, -1);
                if (!prev || !prev.alive) {
                    g.s = 0;
                    this.setRailVel(f, g.sign, speed);
                    this.exitGrind();
                    return;
                }
                g.s += this.segLength(prev);
                g.seg = prev;
                g.flips = g.seg.flips;
                g.shift = g.seg.startShift;
            } else {
                break;
            }
        }

        f = this.railFrame(g.seg);
        if (!f) {
            this.exitGrind();
            return;
        }

        // Remember how fast we are moving along the rail right now.
        this.setRailVel(f, g.sign, speed);

        // The normal on the side we are standing on (can point down in a loop).
        const nx = f.n.x * g.side;
        const ny = f.n.y * g.side;

        // Stand on that side of the rail at distance s. The move goes through
        // the character controller, so we can never slide through the ground:
        // if the rail runs into something solid we leave it right there.
        const off = PLAYER_HALF + RAIL_HALF_THICKNESS;
        const to = this.sweepTo({
            x: g.seg.start.x + f.dir.x * g.s + nx * off,
            y: g.seg.start.y + f.dir.y * g.s + ny * off,
        });
        this.rigidBody.setNextKinematicTranslation({ x: to.x, y: to.y });
        if (!to.clear) {
            this.exitGrind();
            return;
        }

        // Tilt so the body's "up" matches that normal. Flat rail -> 0,
        // upside-down -> PI. applyTilt takes the short way round, so it
        // keeps turning smoothly through a full loop.
        this.applyTilt(Math.atan2(nx, -ny), dt);

        this.velocity.x = 0;
        this.velocity.y = 0;
    }

    // --------------------------------------------------------------- update

    update(dt: number, input: FullInput) {
        if (this.grindCooldown > 0) this.grindCooldown -= dt;
        this.refreshPass();

        if (this.grind) {
            this.updateGrind(dt, input);
            return;
        }

        // Off the rail: ease back to upright before normal movement.
        if (this.tilt !== 0) this.applyTilt(0, dt);

        // Landed: air control comes back.
        if (this.airLocked && this.isOnFloor && this.velocity.y >= 0) {
            this.airLocked = false;
        }

        if (this.airLocked) {
            // In the air after a jump: the horizontal speed just carries on.
            this.velocity.x = this.lockedVelX;
        } else {
            // Decay the carried momentum: quickly on the ground, barely in the air.
            const k = this.isOnFloor
                ? MOMENTUM_DECAY_GROUND
                : MOMENTUM_DECAY_AIR;
            this.momentumX *= Math.exp(-k * dt);
            if (Math.abs(this.momentumX) < 1) this.momentumX = 0;

            this.velocity.x = input.horizontal * MOVE_SPEED + this.momentumX;
        }

        // ---- wall: slide down it, kick off it ----
        let wall: -1 | 0 | 1 = 0;
        if (!this.isOnFloor) wall = this.wallDir();

        if (input.jump) {
            const wasOnFloor = this.isOnFloor;
            if (!wasOnFloor && wall !== 0) {
                // Wall jump: kick off away from the wall.
                this.velocity.y = -this.JUMP_VELOCITY * 0.95;
                this.airLocked = true;
                this.lockedVelX = -wall * MOVE_SPEED * 1.15;
                this.velocity.x = this.lockedVelX;
                this.momentumX = 0;
                wall = 0;
            } else {
                this.jump(); // already checks isOnFloor
                if (wasOnFloor) {
                    // Freeze the horizontal speed we jumped with until we land.
                    this.airLocked = true;
                    this.lockedVelX = this.velocity.x;
                    this.momentumX = 0;
                }
            }
        }

        this.velocity.y += this.gravity * dt;
        this.velocity.y = Math.min(this.velocity.y, this.MAX_FALL_SPEED);
        if (wall !== 0 && this.velocity.y > WALL_SLIDE_SPEED) {
            this.velocity.y = WALL_SLIDE_SPEED;
        }

        // when grounded, don't push down
        const y =
            this.isOnFloor && this.velocity.y >= 0 ? 0 : this.velocity.y * dt;
        this.move({ x: this.velocity.x * dt, y });

        if (this.isOnFloor && this.velocity.y > 0) this.velocity.y = 0;
        if (this.isOnCeiling && this.velocity.y < 0) this.velocity.y = 0;
        if (this.isOnWall) {
            this.velocity.x = 0;
            this.momentumX = 0;
            this.lockedVelX = 0;
        }

        this.tryStartGrind(input);
    }
}
