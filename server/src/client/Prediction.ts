import { World } from "../sim/rapier";
import { loadMap, type TiledMap } from "../sim/Map";
import { Player } from "../sim/Player";
import { GlideRoadBuilder } from "../sim/GlideRoad";
import type { RocketManager } from "../sim/Rockets";
import type { FullInput } from "../sim/Controls";

export const DT = 1 / 60;

export interface Snapshot {
    match: number;
    seq: number;
    player: ReturnType<Player["save"]>;
    roads: ({ id: string } & ReturnType<GlideRoadBuilder["save"]>)[];
}

/**
 * Client-side prediction and server reconciliation for the local player. It
 * runs the SAME movement code as the server in its own small physics world.
 */
export class Prediction {
    readonly world = new World({ x: 0, y: 9.81 });
    readonly player: Player;
    readonly builders = new Map<string, GlideRoadBuilder>();
    /** Position one tick ago, so the screen can draw between two ticks. */
    private prev = { x: 0, y: 0 };
    private pending: { seq: number; input: FullInput }[] = [];
    private seq = 0;
    private match = -1;
    /** How far to draw from the simulated position; fades to hide corrections. */
    readonly error = { x: 0, y: 0 };

    constructor(map: TiledMap, id: string) {
        loadMap(this.world, map);
        const roads = new GlideRoadBuilder(this.world);
        this.builders.set(id, roads);
        // Blasts and targeting are the server's job.
        const rockets = { onExplode() {}, registerTarget() {} } as unknown as RocketManager;
        this.player = new Player(this.world, roads, 0, 0, { id, rockets, emit() {} });
        this.player.predicting = true;
        this.world.step();
    }

    get ready() {
        return this.match >= 0;
    }

    /** Apply one tick of input at once. Returns its sequence number. */
    step(input: FullInput) {
        const seq = ++this.seq;
        this.prev = { ...this.player.physics.position };
        this.pending.push({ seq, input });
        if (this.pending.length > 120) this.pending.shift();
        this.simulate(input);
        const decay = Math.exp(-12 * DT);
        this.error.x *= decay;
        this.error.y *= decay;
        return seq;
    }

    /** Rewind to the server's state, then replay what it hasn't seen yet. */
    reconcile(snap: Snapshot) {
        const before = { ...this.player.physics.position };
        const fresh = snap.match !== this.match;
        if (fresh) this.pending = [];
        this.match = snap.match;

        for (const { id, ...data } of snap.roads) {
            let b = this.builders.get(id);
            if (!b) this.builders.set(id, (b = new GlideRoadBuilder(this.world)));
            b.load(data);
        }
        for (const [id, b] of this.builders) {
            if (!snap.roads.some((r) => r.id === id)) b.reset();
        }
        this.player.load(snap.player, this.builders);
        this.world.step(); // make the restored colliders visible to queries

        this.pending = this.pending.filter((p) => p.seq > snap.seq);
        for (const p of this.pending) this.simulate(p.input);

        const after = this.player.physics.position;
        this.error.x += before.x - after.x;
        this.error.y += before.y - after.y;
        this.prev = { ...after };
        const off = Math.hypot(before.x - after.x, before.y - after.y);
        // Respawns and new matches should snap, not slide.
        if (fresh || Math.hypot(this.error.x, this.error.y) > 200) {
            this.error.x = this.error.y = 0;
        }
        return fresh ? 0 : off;
    }

    /** Where to draw the player: between the last two ticks (alpha 0..1), plus any fading correction. */
    renderPos(alpha: number) {
        const p = this.player.physics.position;
        const a = Math.min(1, Math.max(0, alpha));
        return {
            x: this.prev.x + (p.x - this.prev.x) * a + this.error.x,
            y: this.prev.y + (p.y - this.prev.y) * a + this.error.y,
        };
    }

    private simulate(input: FullInput) {
        this.player.update(DT, input);
        this.world.step();
    }

    destroy() {
        this.world.free();
    }
}
