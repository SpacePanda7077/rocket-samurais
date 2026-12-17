import type { World } from "@dimforge/rapier2d-compat"; // swap for your rapier2d/rapier2d-compat import
import { Display, GameObjects, Scene } from "phaser";

type Vec = { x: number; y: number };

interface DebugRay {
    from: Vec;
    to: Vec;
    hit: boolean;
    hitPoints: Vec[];
}

interface DebugShapeCast {
    shape: any;
    rotation: number;
    from: Vec;
    to: Vec; // where the shape ends up (impact position, or max distance if miss)
    hit: boolean;
}

/**
 * Draws Rapier's debug collision shapes on top of a Phaser scene, and
 * automatically visualizes any ray / shape cast made on the world.
 */
export class RapierDebugDrawer {
    private scene: Scene;
    private world: World;
    private graphics: GameObjects.Graphics;

    public pixelsPerMeter: number;
    public lineWidth: number;

    public rayHitColor = 0xff0000;
    public rayMissColor = 0x00ff00;
    public rayHitPointRadius = 3;

    public shapeCastHitColor = 0xff8800;
    public shapeCastMissColor = 0x00ffff;

    /** Toggle automatic capture of queries without removing the patches. */
    public captureQueries = true;

    private queuedRays: DebugRay[] = [];
    private queuedShapeCasts: DebugShapeCast[] = [];
    private restorers: Array<() => void> = [];

    constructor(
        scene: Scene,
        world: World,
        options: {
            pixelsPerMeter?: number;
            lineWidth?: number;
            depth?: number;
            autoCapture?: boolean;
        } = {},
    ) {
        this.scene = scene;
        this.world = world;
        this.pixelsPerMeter = options.pixelsPerMeter ?? 1;
        this.lineWidth = options.lineWidth ?? 1;

        this.graphics = scene.add.graphics();
        this.graphics.setDepth(options.depth ?? 1000);

        if (options.autoCapture ?? true) this.installQueryHooks();
    }

    // ---------------------------------------------------------------
    // Automatic capture
    // ---------------------------------------------------------------

    private wrap(name: string, hook: (args: any[], result: any) => void): void {
        const w = this.world as any;
        if (typeof w[name] !== "function") return;

        const hadOwn = Object.prototype.hasOwnProperty.call(w, name);
        const original = w[name];

        w[name] = (...args: any[]) => {
            const result = original.apply(w, args);
            if (this.captureQueries) hook(args, result);
            return result;
        };

        this.restorers.push(() => {
            if (hadOwn) w[name] = original;
            else delete w[name];
        });
    }

    private installQueryHooks(): void {
        // castRay(ray, maxToi, solid, ...)
        const rayHook = (args: any[], result: any) => {
            const [ray, maxToi] = args;
            const toi = result
                ? (result.timeOfImpact ?? result.toi)
                : undefined;
            this.recordRay(ray, maxToi, toi !== undefined ? [toi] : []);
        };
        this.wrap("castRay", rayHook);
        this.wrap("castRayAndGetNormal", rayHook);

        // intersectionsWithRay(ray, maxToi, solid, callback, ...)
        // The callback is invoked once per hit, so wrap it to collect them.
        const w = this.world as any;
        if (typeof w.intersectionsWithRay === "function") {
            const hadOwn = Object.prototype.hasOwnProperty.call(
                w,
                "intersectionsWithRay",
            );
            const original = w.intersectionsWithRay;
            w.intersectionsWithRay = (...args: any[]) => {
                if (!this.captureQueries) return original.apply(w, args);

                const userCb = args[3];
                const tois: number[] = [];
                args[3] = (hit: any) => {
                    tois.push(hit.timeOfImpact ?? hit.toi);
                    return userCb ? userCb(hit) : true;
                };
                const result = original.apply(w, args);
                this.recordRay(args[0], args[1], tois);
                return result;
            };
            this.restorers.push(() => {
                if (hadOwn) w.intersectionsWithRay = original;
                else delete w.intersectionsWithRay;
            });
        }

        // castShape(shapePos, shapeRot, shapeVel, shape, targetDistance, maxToi, stopAtPenetration, ...)
        // (older Rapier versions have no targetDistance param; handle both)
        this.wrap("castShape", (args, result) => {
            const [pos, rot, vel, shape] = args;
            // maxToi is the 6th arg in newer versions, 5th in older ones
            const maxToi =
                typeof args[5] === "number" &&
                typeof args[4] === "number" &&
                args.length >= 7
                    ? args[5]
                    : args[4];
            const toi = result
                ? (result.time_of_impact ?? result.timeOfImpact ?? result.toi)
                : undefined;
            const t = toi ?? maxToi ?? 1;

            this.queuedShapeCasts.push({
                shape,
                rotation: typeof rot === "number" ? rot : 0,
                from: { x: pos.x, y: pos.y },
                to: { x: pos.x + vel.x * t, y: pos.y + vel.y * t },
                hit: !!result,
            });
        });
    }

    private recordRay(ray: any, maxToi: number, hitTois: number[]): void {
        if (!ray) return;
        const o = ray.origin;
        const d = ray.dir;
        const length = hitTois.length ? Math.max(...hitTois, 0) : maxToi;
        const hitPoints = hitTois.map((t) => ({
            x: o.x + d.x * t,
            y: o.y + d.y * t,
        }));

        this.queuedRays.push({
            from: { x: o.x, y: o.y },
            // draw to the furthest hit, or the full length on a miss
            to: {
                x: o.x + d.x * (hitTois.length ? length : maxToi),
                y: o.y + d.y * (hitTois.length ? length : maxToi),
            },
            hit: hitTois.length > 0,
            hitPoints,
        });
    }

    // ---------------------------------------------------------------
    // Manual API (still available if you want it)
    // ---------------------------------------------------------------

    addRay(from: Vec, to: Vec, hit: boolean, hitPoint?: Vec): void {
        this.queuedRays.push({
            from,
            to,
            hit,
            hitPoints: hitPoint ? [hitPoint] : [],
        });
    }

    // ---------------------------------------------------------------
    // Drawing
    // ---------------------------------------------------------------

    /** Call once per frame after physics has stepped. */
    update(): void {
        const g = this.graphics;
        g.clear();

        this.drawColliders(g);
        this.drawQueuedRays(g);
        this.drawQueuedShapeCasts(g);

        this.queuedRays.length = 0;
        this.queuedShapeCasts.length = 0;
    }

    private drawColliders(g: GameObjects.Graphics): void {
        const { vertices, colors } = this.world.debugRender();
        const ppm = this.pixelsPerMeter;

        for (let i = 0; i < vertices.length; i += 4) {
            const x1 = vertices[i] * ppm;
            const y1 = vertices[i + 1] * ppm;
            const x2 = vertices[i + 2] * ppm;
            const y2 = vertices[i + 3] * ppm;

            const colorIndex = i * 2;
            const r = colors[colorIndex] ?? 1;
            const gCol = colors[colorIndex + 1] ?? 1;
            const b = colors[colorIndex + 2] ?? 1;
            const a = colors[colorIndex + 3] ?? 1;

            const color = Display.Color.GetColor32(
                Math.floor(r * 255),
                Math.floor(gCol * 255),
                Math.floor(b * 255),
                Math.floor(a * 255),
            );

            g.lineStyle(this.lineWidth, color & 0xffffff, a);
            g.beginPath();
            g.moveTo(x1, y1);
            g.lineTo(x2, y2);
            g.strokePath();
        }
    }

    private drawQueuedRays(g: GameObjects.Graphics): void {
        const ppm = this.pixelsPerMeter;

        for (const ray of this.queuedRays) {
            const color = ray.hit ? this.rayHitColor : this.rayMissColor;

            g.lineStyle(this.lineWidth, color, 1);
            g.beginPath();
            g.moveTo(ray.from.x * ppm, ray.from.y * ppm);
            g.lineTo(ray.to.x * ppm, ray.to.y * ppm);
            g.strokePath();

            g.fillStyle(this.rayHitColor, 1);
            for (const p of ray.hitPoints) {
                g.fillCircle(p.x * ppm, p.y * ppm, this.rayHitPointRadius);
            }
        }
    }

    private drawQueuedShapeCasts(g: GameObjects.Graphics): void {
        const ppm = this.pixelsPerMeter;

        for (const cast of this.queuedShapeCasts) {
            const color = cast.hit
                ? this.shapeCastHitColor
                : this.shapeCastMissColor;

            // sweep line between start and end
            g.lineStyle(this.lineWidth, color, 0.6);
            g.beginPath();
            g.moveTo(cast.from.x * ppm, cast.from.y * ppm);
            g.lineTo(cast.to.x * ppm, cast.to.y * ppm);
            g.strokePath();

            // start shape (faint) and end shape (solid)
            this.drawShape(
                g,
                cast.shape,
                cast.from,
                cast.rotation,
                color,
                0.35,
            );
            this.drawShape(g, cast.shape, cast.to, cast.rotation, color, 1);
        }
    }

    /** Draws a Rapier shape (duck-typed: ball, cuboid, capsule, convex polygon). */
    private drawShape(
        g: GameObjects.Graphics,
        shape: any,
        pos: Vec,
        rot: number,
        color: number,
        alpha: number,
    ): void {
        const ppm = this.pixelsPerMeter;
        g.lineStyle(this.lineWidth, color, alpha);

        const toWorld = (lx: number, ly: number): Vec => {
            const c = Math.cos(rot);
            const s = Math.sin(rot);
            return {
                x: (pos.x + lx * c - ly * s) * ppm,
                y: (pos.y + lx * s + ly * c) * ppm,
            };
        };

        let local: Array<[number, number]> | null = null;

        if (shape.halfExtents) {
            // cuboid
            const { x: hx, y: hy } = shape.halfExtents;
            local = [
                [-hx, -hy],
                [hx, -hy],
                [hx, hy],
                [-hx, hy],
            ];
        } else if (
            shape.halfHeight !== undefined &&
            shape.radius !== undefined
        ) {
            // capsule (axis along local Y)
            const hh = shape.halfHeight;
            const r = shape.radius;
            const N = 12;
            local = [];
            for (let i = 0; i <= N; i++) {
                const a = (i / N) * Math.PI;
                local.push([r * Math.cos(a), hh + r * Math.sin(a)]);
            }
            for (let i = 0; i <= N; i++) {
                const a = Math.PI + (i / N) * Math.PI;
                local.push([r * Math.cos(a), -hh + r * Math.sin(a)]);
            }
        } else if (shape.radius !== undefined) {
            // ball
            const c = toWorld(0, 0);
            g.strokeCircle(c.x, c.y, shape.radius * ppm);
            return;
        } else if (shape.vertices) {
            // convex polygon
            local = [];
            for (let i = 0; i < shape.vertices.length; i += 2) {
                local.push([shape.vertices[i], shape.vertices[i + 1]]);
            }
        }

        if (!local) {
            // unknown shape type: just mark its position
            const c = toWorld(0, 0);
            g.strokeCircle(c.x, c.y, 4);
            return;
        }

        g.strokePoints(
            local.map(([x, y]) => toWorld(x, y)),
            true,
            true,
        );
    }

    setVisible(visible: boolean): void {
        this.graphics.setVisible(visible);
    }

    setDepth(depth: number): void {
        this.graphics.setDepth(depth);
    }

    destroy(): void {
        for (const restore of this.restorers) restore();
        this.restorers.length = 0;
        this.graphics.destroy();
    }
}
