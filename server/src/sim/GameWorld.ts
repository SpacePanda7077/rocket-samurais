import { World } from "@dimforge/rapier2d-compat";
import { loadMap } from "./Map";
import type { TiledMap } from "./Map";
import { Player } from "./Player";
import { Bot } from "./Bot";
import { GlideRoadBuilder } from "./GlideRoad";
import { RocketManager } from "./Rockets";
import { PickupManager } from "./Pickups";
import type { FullInput } from "./Controls";
import type { GameEvent } from "./events";

export interface Entrant {
    id: string;
    bot?: boolean;
}

/**
 * One match: what Game.ts did in the Phaser build, minus everything visual.
 * Call initRapier() once before constructing it.
 */
export class GameWorld {
    readonly world = new World({ x: 0, y: 9.81 });
    readonly rockets: RocketManager;
    readonly pickups = new PickupManager();
    readonly players = new Map<string, Player>();
    readonly scores = new Map<string, number>();
    /** Events since the last drainEvents(). */
    private events: GameEvent[] = [];
    private bots: Bot[] = [];
    timeLeft: number;
    over = false;

    constructor(map: TiledMap, entrants: Entrant[], seconds = 120) {
        this.timeLeft = seconds;
        const level = loadMap(this.world, map);
        const emit = (e: GameEvent) => this.events.push(e);
        this.rockets = new RocketManager(this.world, emit);
        const killY = level.heightInPixels + 200;
        const { spawns } = level;

        entrants.slice(0, 2).forEach((entrant, i) => {
            const wanted = i === 0 ? "point-a" : "point-b";
            const start = spawns.find((s) => s.name.toLowerCase() === wanted) ??
                spawns[i] ?? { x: 300 + i * 600, y: 100 };
            const roads = new GlideRoadBuilder(this.world);
            const options = { id: entrant.id, rockets: this.rockets, emit, killY };

            let player: Player;
            if (entrant.bot) {
                const bot = new Bot(this.world, roads, start.x, start.y, options);
                this.bots.push(bot);
                player = bot.player;
            } else {
                player = new Player(this.world, roads, start.x, start.y, options);
            }

            // Respawn somewhere that isn't right next to the other side.
            player.respawnPoint = () => {
                const others = [...this.players.values()].filter((p) => p !== player);
                const far = spawns.filter((s) =>
                    others.every((o) => {
                        const at = o.physics.position;
                        return Math.hypot(s.x - at.x, s.y - at.y) > 400;
                    }),
                );
                const pool = far.length ? far : spawns;
                return pool[Math.floor(Math.random() * pool.length)] ?? start;
            };
            // A point goes to the other side every time someone dies.
            player.onDeath = () => {
                for (const id of this.players.keys()) {
                    if (id !== entrant.id) this.scores.set(id, this.scores.get(id)! + 1);
                }
            };
            this.players.set(entrant.id, player);
            this.scores.set(entrant.id, 0);
        });

        for (const p of level.powerups) this.pickups.add(p.x, p.y);
        this.world.step(); // so raycasts see the map on the first tick
    }

    /** Advance one tick. `inputs` holds the latest input of each human. */
    step(dt: number, inputs: Map<string, FullInput | null>) {
        if (this.over) return;
        this.timeLeft = Math.max(0, this.timeLeft - dt);
        if (this.timeLeft === 0) {
            this.over = true;
            return;
        }
        this.world.timestep = dt;

        const isBot = new Set(this.bots.map((b) => b.player));
        for (const player of this.players.values()) {
            if (isBot.has(player)) continue;
            // null = their next input hasn't arrived: hold them for a moment.
            if (inputs.get(player.id) === null) continue;
            const at = player.physics.position;
            player.update(
                dt,
                inputs.get(player.id) ?? {
                    horizontal: 0,
                    jump: false,
                    isGliding: false,
                    isShooting: false,
                    aiming: false,
                    aim: { x: 0, y: 0 },
                    mouse: { x: at.x + 100, y: at.y },
                },
            );
        }
        for (const bot of this.bots) {
            const target = [...this.players.values()].find((p) => p !== bot.player);
            if (target) bot.update(dt, target);
        }
        this.rockets.update(dt);
        this.pickups.update(dt, [...this.players.values()]);
        this.world.step();
    }

    /** Run one extra tick of movement for a player whose inputs arrived late. */
    catchUp(dt: number, id: string, input: FullInput) {
        this.players.get(id)?.update(dt, input);
        this.world.step();
    }

    builders() {
        return new Map([...this.players].map(([id, p]) => [id, p.glideRoadBuilder]));
    }

    drainEvents() {
        return this.events.splice(0);
    }

    destroy() {
        this.world.free();
    }
}
