import {
    Collider,
    ColliderDesc,
    RigidBody,
    RigidBodyDesc,
    World,
} from "@dimforge/rapier2d-compat";
import { GameObjects, Scene } from "phaser";
import { ROAD_STYLES } from "../Powerups";
import type { RoadKind } from "../Powerups";

type P = { x: number; y: number };

export interface Segment {
    start: P;
    end: P;
    dir: P; // unit vector this segment grows along
    body?: RigidBody;
    alive: boolean; // false once the segment is gone
    flips: number; // how many times start/end were swapped (first segment only)
    flipLength: number; // segment length at the moment of the last flip
    startShift: number; // total distance the start has been eaten forward (decay)
    kind: RoadKind; // normal / boost / fire / shield
    hp: number; // shield segments break after a few absorbed rockets
}

/** One glide's worth of road: its own pieces, heading and crumble state. */
interface Road {
    segments: Segment[];
    totalLength: number;
    /** Current direction of the tip, in radians. */
    heading: number;
    /** True on frames where the tip actually grew. */
    growing: boolean;
    /** Crumbling from the back. */
    decaying: boolean;
    /** Seconds left before the crumbling starts. */
    decayDelay: number;
    kind: RoadKind;
}

const SHIELD_HP = 3;

/** Shortest signed difference between two angles, in (-PI, PI]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** Distance from a point to a segment. */
function distToSegment(px: number, py: number, s: { start: P; end: P }) {
    const dx = s.end.x - s.start.x;
    const dy = s.end.y - s.start.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((px - s.start.x) * dx + (py - s.start.y) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (s.start.x + t * dx), py - (s.start.y + t * dy));
}

/**
 * Frozone-style road: the tip glides forward continuously and steers toward
 * the held direction at `turnRate`, so corners are smooth arcs. The arc is
 * built from many short straight pieces (segments), each with its own sensor
 * collider tagged { type: "RAIL", seg } so the player can grind on it.
 * With no direction held, the tip keeps growing along its current heading.
 * Holding the opposite way turns the tip around in an arc.
 *
 * Every glide makes its own road. The back of each road crumbles away all the
 * time. Roads come in kinds: normal, boost (faster grind), fire (burns
 * enemies near it) and shield (absorbs enemy rockets). Blasts can cut roads
 * apart, and a road that loses its tip simply stops growing.
 *
 * Give every player and bot its OWN builder (a builder has one "current"
 * road), and set `owner` to that character's collider.
 */
export class GlideRoadBuilder {
    initialLength = 90;
    growSpeed = 400; // pixels per second
    maxTotalLength = 3000;
    thickness = 6;
    gap = 40; // clear space between the feet and the road top
    color = 0x9fe8ff; // ice body (normal roads)
    glowColor = 0x4cc9f0;

    /**
     * How fast the tip can turn, in radians per second.
     * Turn radius is roughly growSpeed / turnRate.
     */
    turnRate = 4;
    /** Start a new little piece once the tip has turned this much (radians). */
    pieceAngle = 0.08;
    /** Steepest the road may climb or dive, in degrees from flat. */
    maxInclineDeg = 40;
    /**
     * How fast roads crumble from the back (pixels per second). Keep it below
     * growSpeed (and below the player's grind speed).
     */
    decaySpeed = 350;
    /** Seconds after a glide starts before its back begins to crumble. */
    decayStartDelay = 0.3;

    /** Whose roads these are (fire roads don't burn their owner, shields let their rockets through). */
    owner?: Collider;

    /** Every builder in the game, so players can grind each other's roads. */
    static readonly instances = new Set<GlideRoadBuilder>();

    graphics: GameObjects.Graphics;
    /** Every road that still has pieces left, oldest first. */
    private roads: Road[] = [];
    /** The road being built right now (null when not gliding). */
    private current: Road | null = null;
    private dirty = false;

    constructor(
        scene: Scene,
        private world: World,
    ) {
        this.graphics = scene.add.graphics().setDepth(99);
        GlideRoadBuilder.instances.add(this);
    }

    // ------------------------------------------------- queries across builders

    /** Next/previous segment along the road that `seg` belongs to, on any builder. */
    static neighborAny(seg: Segment, sign: 1 | -1): Segment | undefined {
        for (const b of GlideRoadBuilder.instances) {
            if (b.owns(seg)) return b.neighbor(seg, sign);
        }
        return undefined;
    }

    /** Is `seg` part of a road that is still growing, on any builder? */
    static isGrowingAny(seg: Segment): boolean {
        for (const b of GlideRoadBuilder.instances) {
            if (b.owns(seg)) return b.isGrowing(seg);
        }
        return false;
    }

    /**
     * First shield road crossed by the path a -> b (not counting roads owned
     * by `exceptOwner`). `t` is how far along the path, 0..1.
     */
    static shieldHit(
        a: P,
        b: P,
        exceptOwner?: Collider,
    ): { t: number; seg: Segment } | null {
        const rx = b.x - a.x;
        const ry = b.y - a.y;
        let best: { t: number; seg: Segment } | null = null;

        for (const builder of GlideRoadBuilder.instances) {
            if (exceptOwner && builder.owner === exceptOwner) continue;
            for (const road of builder.roads) {
                if (road.kind !== "shield") continue;
                for (const s of road.segments) {
                    if (!s.alive) continue;
                    const sx = s.end.x - s.start.x;
                    const sy = s.end.y - s.start.y;
                    const denom = rx * sy - ry * sx;
                    if (Math.abs(denom) < 1e-6) continue; // parallel
                    const qx = s.start.x - a.x;
                    const qy = s.start.y - a.y;
                    const t = (qx * sy - qy * sx) / denom;
                    const u = (qx * ry - qy * rx) / denom;
                    if (t < 0 || t > 1 || u < 0 || u > 1) continue;
                    if (!best || t < best.t) best = { t, seg: s };
                }
            }
        }
        return best;
    }

    /** A shield segment absorbed something: it wears down and finally breaks. */
    static damageShield(seg: Segment, amount = 1) {
        seg.hp -= amount;
        if (seg.hp > 0) return;
        for (const b of GlideRoadBuilder.instances) {
            if (b.owns(seg)) {
                b.removeWhere((s) => s === seg);
                return;
            }
        }
    }

    /** Is `p` within `radius` of a fire road that isn't owned by `exceptOwner`? */
    static burnAt(p: P, radius: number, exceptOwner?: Collider): boolean {
        for (const builder of GlideRoadBuilder.instances) {
            if (exceptOwner && builder.owner === exceptOwner) continue;
            for (const road of builder.roads) {
                if (road.kind !== "fire") continue;
                for (const s of road.segments) {
                    if (s.alive && distToSegment(p.x, p.y, s) <= radius) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /** A blast at (x, y): destroys road pieces within `radius` (not `exceptOwner`'s). */
    static cutAll(
        x: number,
        y: number,
        radius: number,
        exceptOwner?: Collider,
    ) {
        for (const b of GlideRoadBuilder.instances) {
            if (exceptOwner && b.owner === exceptOwner) continue;
            b.cut(x, y, radius);
        }
    }

    // ------------------------------------------------------------- instance

    /** True on frames where the road being built actually grew. */
    get growing() {
        return this.current?.growing ?? false;
    }

    /** False when there is no road being built (e.g. its tip was blown up). */
    get isBuilding() {
        return this.current !== null;
    }

    /** Is this segment part of a road whose tip is still growing? */
    isGrowing(seg: Segment) {
        const road = this.roads.find((r) => r.segments.includes(seg));
        return road?.growing ?? false;
    }

    private owns(seg: Segment) {
        return this.roads.some((r) => r.segments.includes(seg));
    }

    private makeSegment(start: P, end: P, dir: P, kind: RoadKind): Segment {
        return {
            start: { x: start.x, y: start.y },
            end: { x: end.x, y: end.y },
            dir,
            alive: true,
            flips: 0,
            flipLength: 0,
            startShift: 0,
            kind,
            hp: kind === "shield" ? SHIELD_HP : 1,
        };
    }

    /**
     * Starts a NEW road with a flat platform under the player. Old roads stay.
     * `gap` is how far below the player's centre the road starts, `dirX` the
     * way it grows (1 = right, -1 = left) and `kind` the road type.
     */
    buildFirst(
        pos: P,
        gap = this.gap,
        dirX: 1 | -1 = 1,
        kind: RoadKind = "normal",
    ) {
        // If the previous glide was never ended, let it go crumble on its own.
        this.beginDecay();

        const half = this.initialLength / 2;
        const seg = this.makeSegment(
            { x: pos.x - dirX * half, y: pos.y + gap },
            { x: pos.x + dirX * half, y: pos.y + gap },
            { x: dirX, y: 0 },
            kind,
        );
        const road: Road = {
            segments: [seg],
            totalLength: this.initialLength,
            heading: dirX === 1 ? 0 : Math.PI,
            growing: false,
            // Crumbles from the back right away (after a short delay).
            decaying: true,
            decayDelay: this.decayStartDelay,
            kind,
        };
        this.roads.push(road);
        this.current = road;
        this.rebuildCollider(seg);
        this.dirty = true;
    }

    /**
     * A free-standing piece of road (used by ice rockets). It lasts `ttl`
     * seconds, then crumbles. Remember to call updateDecay() on this builder.
     */
    spawnRail(
        x: number,
        y: number,
        halfLength: number,
        angle = 0,
        kind: RoadKind = "normal",
        ttl = 5,
    ) {
        const dir = { x: Math.cos(angle), y: Math.sin(angle) };
        const seg = this.makeSegment(
            { x: x - dir.x * halfLength, y: y - dir.y * halfLength },
            { x: x + dir.x * halfLength, y: y + dir.y * halfLength },
            dir,
            kind,
        );
        this.roads.push({
            segments: [seg],
            totalLength: halfLength * 2,
            heading: angle,
            growing: false,
            decaying: true,
            decayDelay: ttl,
            kind,
        });
        this.rebuildCollider(seg);
        this.dirty = true;
    }

    /**
     * Call every frame while gliding. dtSec = delta / 1000. dir = held
     * direction (e.g. {x: 1, y: 0} for right). If nothing is held ({x: 0, y: 0}),
     * the tip keeps growing along its current heading.
     */
    update(dtSec: number, dir: P) {
        const road = this.current;
        if (!road) return;
        road.growing = false;
        this.dirty = true;
        if (road.segments.length === 0) return;
        if (road.totalLength >= this.maxTotalLength) return;

        // No input held: keep going the way the tip is already heading.
        const len = Math.hypot(dir.x, dir.y);
        const d =
            len === 0
                ? { x: Math.cos(road.heading), y: Math.sin(road.heading) }
                : { x: dir.x / len, y: dir.y / len };

        let seg = road.segments[road.segments.length - 1];

        // Keep the road from getting too steep: only the part of the aim that
        // points along the road counts, and its slope is capped at maxInclineDeg.
        // (Straight up/down just tilts the road to the max incline.)
        const side = Math.cos(road.heading) >= 0 ? 1 : -1;
        let target: number;
        if (d.x * side < -0.01) {
            // Holding the opposite way: the tip turns around in an arc
            // (no steepness cap while it is turning).
            target = Math.atan2(d.y, d.x);
        } else {
            const maxSlope = (this.maxInclineDeg * Math.PI) / 180;
            const slope = Math.max(
                -maxSlope,
                Math.min(maxSlope, Math.atan2(d.y, Math.max(0, d.x * side))),
            );
            target = side === 1 ? slope : Math.PI - slope;
        }

        // Steer the tip toward that direction, limited by turnRate.
        const maxTurn = this.turnRate * dtSec;
        const diff = wrap(target - road.heading);
        road.heading = wrap(
            road.heading + Math.max(-maxTurn, Math.min(maxTurn, diff)),
        );
        const h = { x: Math.cos(road.heading), y: Math.sin(road.heading) };

        // Start a new little piece once we've bent away from the current one.
        const sx = seg.end.x - seg.start.x;
        const sy = seg.end.y - seg.start.y;
        const segAngle =
            Math.hypot(sx, sy) > 0.5 ? Math.atan2(sy, sx) : road.heading;
        if (Math.abs(wrap(road.heading - segAngle)) > this.pieceAngle) {
            seg = this.makeSegment(seg.end, seg.end, h, road.kind);
            road.segments.push(seg);
        }

        // Grow the tip a little this frame, along the current heading.
        const step = Math.min(
            this.growSpeed * dtSec,
            this.maxTotalLength - road.totalLength,
        );
        seg.end.x += h.x * step;
        seg.end.y += h.y * step;
        seg.dir = h;
        road.totalLength += step;
        road.growing = step > 0;

        this.rebuildCollider(seg);
    }

    /** Glide ended: the current road stops growing and keeps crumbling, no delay. */
    beginDecay() {
        const road = this.current;
        if (!road) return;
        road.growing = false;
        road.decaying = true;
        road.decayDelay = 0;
        this.current = null;
        this.dirty = true;
    }

    /**
     * Call every frame, glide or not. Eats every road from the back by
     * decaySpeed * dt, deleting pieces that are used up and roads that are
     * gone. Also redraws everything when something changed.
     */
    updateDecay(dtSec: number) {
        for (const road of this.roads) {
            if (!road.decaying) continue;
            if (road.decayDelay > 0) {
                road.decayDelay -= dtSec;
                continue;
            }

            let remaining = this.decaySpeed * dtSec;
            while (remaining > 0 && road.segments.length > 0) {
                const seg = road.segments[0];
                const dx = seg.end.x - seg.start.x;
                const dy = seg.end.y - seg.start.y;
                const len = Math.hypot(dx, dy);

                if (len <= remaining) {
                    // Whole piece is gone.
                    remaining -= len;
                    road.totalLength -= len;
                    seg.alive = false;
                    if (seg.body) this.world.removeRigidBody(seg.body);
                    seg.body = undefined;
                    road.segments.shift();
                } else {
                    // Eat part of this piece from its start.
                    seg.start.x += (dx / len) * remaining;
                    seg.start.y += (dy / len) * remaining;
                    seg.startShift += remaining;
                    road.totalLength -= remaining;
                    remaining = 0;
                    this.rebuildCollider(seg);
                }
            }
            this.dirty = true;
        }

        // Forget roads that have crumbled away completely.
        this.roads = this.roads.filter((r) => {
            if (r.segments.length > 0) return true;
            if (r === this.current) this.current = null;
            return false;
        });

        if (this.dirty) {
            this.draw();
            this.dirty = false;
        }
    }

    /** Destroys every piece within `radius` of (x, y) and splits roads where needed. */
    cut(x: number, y: number, radius: number) {
        this.removeWhere((s) => distToSegment(x, y, s) <= radius);
    }

    /**
     * Removes the segments matching `pred`. A road that loses a piece from the
     * middle becomes two roads; only the part that still has the tip keeps
     * growing. If the tip itself is destroyed the road just stops growing.
     */
    private removeWhere(pred: (s: Segment) => boolean) {
        const result: Road[] = [];
        let changed = false;

        for (const road of this.roads) {
            if (!road.segments.some(pred)) {
                result.push(road);
                continue;
            }
            changed = true;
            const wasCurrent = road === this.current;

            const runs: Segment[][] = [];
            let run: Segment[] = [];
            for (const s of road.segments) {
                if (pred(s)) {
                    s.alive = false;
                    if (s.body) this.world.removeRigidBody(s.body);
                    s.body = undefined;
                    if (run.length) {
                        runs.push(run);
                        run = [];
                    }
                } else {
                    run.push(s);
                }
            }
            // The last run holds the tip, if the tip survived.
            const tipSurvived = run.length > 0;
            if (run.length) runs.push(run);

            runs.forEach((pieces, i) => {
                const isTip = tipSurvived && i === runs.length - 1;
                const piece: Road = {
                    segments: pieces,
                    totalLength: pieces.reduce(
                        (sum, s) =>
                            sum +
                            Math.hypot(
                                s.end.x - s.start.x,
                                s.end.y - s.start.y,
                            ),
                        0,
                    ),
                    heading: road.heading,
                    growing: isTip ? road.growing : false,
                    decaying: true,
                    decayDelay: isTip ? road.decayDelay : 0,
                    kind: road.kind,
                };
                result.push(piece);
                if (wasCurrent && isTip) this.current = piece;
            });
            if (wasCurrent && !tipSurvived) this.current = null;
        }

        if (changed) {
            this.roads = result;
            this.dirty = true;
        }
    }

    /** Previous (-1) or next (+1) segment along the same road, if any. */
    neighbor(seg: Segment, sign: 1 | -1): Segment | undefined {
        for (const road of this.roads) {
            const i = road.segments.indexOf(seg);
            if (i >= 0) return road.segments[i + sign];
        }
        return undefined;
    }

    /** One fixed sensor collider per segment; the growing one is rebuilt as it grows. */
    private rebuildCollider(seg: Segment) {
        if (seg.body) this.world.removeRigidBody(seg.body);

        const dx = seg.end.x - seg.start.x;
        const dy = seg.end.y - seg.start.y;
        const length = Math.hypot(dx, dy);
        if (length < 1) {
            seg.body = undefined;
            return;
        }

        const body = this.world.createRigidBody(
            RigidBodyDesc.fixed()
                .setTranslation(
                    (seg.start.x + seg.end.x) / 2,
                    (seg.start.y + seg.end.y) / 2,
                )
                .setRotation(Math.atan2(dy, dx))
                .setUserData({ type: "RAIL", seg }),
        );
        this.world.createCollider(
            ColliderDesc.cuboid(length / 2, this.thickness / 2).setSensor(true),
            body,
        );
        seg.body = body;
    }

    private pass(roads: Road[], width: number, color: number, alpha: number) {
        const g = this.graphics;
        g.lineStyle(width, color, alpha);
        g.beginPath();
        for (const road of roads) {
            for (const s of road.segments) {
                g.moveTo(s.start.x, s.start.y);
                g.lineTo(s.end.x, s.end.y);
            }
        }
        g.strokePath();

        // Round joints and ends so the pieces blend into one smooth line.
        g.fillStyle(color, alpha);
        for (const road of roads) {
            g.fillCircle(
                road.segments[0].start.x,
                road.segments[0].start.y,
                width / 2,
            );
            for (const s of road.segments) {
                g.fillCircle(s.end.x, s.end.y, width / 2);
            }
        }
    }

    private draw() {
        this.graphics.clear();
        const roads = this.roads.filter((r) => r.segments.length > 0);
        if (roads.length === 0) return;

        // One look per road kind.
        const kinds = new Set(roads.map((r) => r.kind));
        for (const kind of kinds) {
            const group = roads.filter((r) => r.kind === kind);
            const style =
                kind === "normal"
                    ? { color: this.color, glow: this.glowColor }
                    : ROAD_STYLES[kind];

            // Shield roads get a wide glowing band so you can see what they cover.
            if (kind === "shield") {
                this.pass(group, this.thickness * 7, style.glow, 0.13);
            }
            this.pass(group, this.thickness * 3, style.glow, 0.2); // soft glow
            this.pass(group, this.thickness, style.color, 1); // body
            this.pass(group, this.thickness * 0.35, 0xffffff, 0.9); // highlight
        }

        // Bright tip so the growth reads as moving (only roads that are growing).
        this.graphics.fillStyle(0xffffff, 0.9);
        for (const road of roads) {
            if (!road.growing) continue;
            const tip = road.segments[road.segments.length - 1].end;
            this.graphics.fillCircle(tip.x, tip.y, this.thickness * 0.9);
        }
    }

    /** Wipes every road immediately (e.g. when restarting the level). */
    reset() {
        for (const road of this.roads) {
            for (const s of road.segments) {
                s.alive = false;
                if (s.body) this.world.removeRigidBody(s.body);
                s.body = undefined;
            }
        }
        this.roads = [];
        this.current = null;
        this.dirty = false;
        this.graphics.clear();
    }

    /** Remove this builder (and its roads) for good. */
    destroy() {
        this.reset();
        GlideRoadBuilder.instances.delete(this);
        this.graphics.destroy();
    }
}
