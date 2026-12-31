import { readFileSync } from "node:fs";
import { Room, type Client } from "@colyseus/core";
import { init as initRapier } from "@dimforge/rapier2d-compat";
import { GameWorld, type Entrant } from "../sim/GameWorld";
import { randomBotColor } from "../sim/colors";
import { ROADS, findRoad, findSkin } from "../sim/cosmetics";
import type { TiledMap } from "../sim/Map";
import type { FullInput } from "../sim/Controls";
import { GameState, PickupState, PlayerState, RocketState } from "./schema";

const MAP: TiledMap = JSON.parse(
    readFileSync(new URL("../../assets/fez.json", import.meta.url), "utf8"),
);
const TICK_RATE = 60;
const SEARCH_SECONDS = 15; // how long to wait for a second player before adding a bot

/** Never trust numbers from a client. */
/** One client's input stream. */
interface Link {
    queue: { seq: number; input: FullInput }[];
    last?: FullInput;
    /** Sequence number of the last input the simulation has used. */
    ack: number;
    /** Ticks we went without input: the only extra ticks a client may claim back. */
    starved: number;
    credit: number;
}
const MAX_QUEUE = 30;
const KEEP_QUEUE = 4; // about 65 ms of slack for jitter

const num = (v: unknown, fallback = 0) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;

export class GameRoom extends Room {
    maxClients = 2;
    state = new GameState();

    private game?: GameWorld;
    private links = new Map<string, Link>();
    private colors = new Map<string, number>();
    private looks = new Map<string, { skin: string; road: string }>();
    private friends = false;
    private withBot = true;
    private searchSeconds = SEARCH_SECONDS;
    private botMatch = false;
    private matchSeconds = 120;
    private ticks = 0;

    async onCreate(options: { bot?: boolean; searchSeconds?: number; matchSeconds?: number; friends?: boolean } = {}) {
        this.friends = options.friends === true;
        this.state.friends = this.friends;
        // A friends room is only reachable with its link, and never gets a bot.
        if (this.friends) this.setPrivate(true);
        this.withBot = options.bot !== false && !this.friends;
        this.searchSeconds = num(options.searchSeconds, SEARCH_SECONDS);
        this.matchSeconds = num(options.matchSeconds, 120);
        this.state.phase = "searching";
        this.state.searchLeft = this.searchSeconds;
        await initRapier();

        // One "input" per client tick, numbered with seq. Coordinates are world space.
        this.onMessage("input", (client, m: any) => {
            const link = this.links.get(client.sessionId);
            if (!link || link.queue.length >= MAX_QUEUE) return;
            link.queue.push({
                seq: num(m?.seq),
                input: {
                    horizontal: Math.sign(num(m?.horizontal)),
                    jump: m?.jump === true,
                    isGliding: m?.glide === true,
                    isShooting: m?.shoot === true,
                    useItemSlot:
                        typeof m?.slot === "number" ? Math.max(0, Math.min(2, Math.floor(m.slot))) : undefined,
                    aiming: m?.aiming !== false,
                    aim: { x: 0, y: 0 },
                    mouse: { x: num(m?.aimX), y: num(m?.aimY) },
                    steer:
                        typeof m?.steerX === "number" && typeof m?.steerY === "number"
                            ? { x: num(m.steerX), y: num(m.steerY) }
                            : undefined,
                },
            });
        });

        // Both players have to press "play again" before a rematch starts.
        this.onMessage("rematch", (client) => {
            if (this.state.phase !== "over") return;
            const mine = this.state.players.get(client.sessionId);
            if (mine) mine.ready = true;
            const humans = [...this.state.players].filter(([id]) => id !== "bot");
            if (humans.some(([, p]) => !p.ready)) return;
            if (this.clients.length === 2) this.startMatch(false);
            else if (this.botMatch) this.startMatch(true);
            else this.enterSearching();
        });

        this.setFixedTimestep(({ dt }) => this.tick(dt), TICK_RATE);
    }

    onJoin(client: Client, options: { color?: number; skin?: string; road?: string } = {}) {
        this.links.set(client.sessionId, { queue: [], ack: 0, starved: 0, credit: 0 });
        // Cosmetics are only for show, so unknown ids simply fall back to the default.
        const skin = findSkin(options.skin)?.id ?? "classic";
        const road = findRoad(options.road)?.id ?? "ice";
        this.looks.set(client.sessionId, { skin, road });
        this.colors.set(client.sessionId, num(options.color, 0xffffff));
        if (this.clients.length >= 2) this.startMatch(false);
        else this.enterSearching();
    }

    onLeave(client: Client) {
        this.links.delete(client.sessionId);
        this.inputsReset();
        // Whoever is left goes back to waiting for a new opponent.
        if (this.clients.length > 0) {
            this.broadcast("opponentLeft");
            this.enterSearching();
        }
    }

    onDispose() {
        this.game?.destroy();
    }

    private inputsReset() {
        for (const link of this.links.values()) link.queue = [];
    }

    /** Nobody to play yet: show the countdown, then bring in a bot. */
    private enterSearching() {
        this.game?.destroy();
        this.game = undefined;
        this.botMatch = false;
        this.state.players.clear();
        this.state.rockets.clear();
        this.state.pickups.clear();
        this.state.over = false;
        this.state.phase = "searching";
        this.state.searchLeft = this.searchSeconds;
        this.unlock();
    }

    private startMatch(withBot: boolean) {
        const entrants: Entrant[] = this.clients.map((c) => ({ id: c.sessionId }));
        if (withBot) entrants.push({ id: "bot", bot: true });
        this.botMatch = withBot;
        // A new random colour each match, never close to the human's.
        if (withBot) {
            const taken = this.clients.map((c) => this.colors.get(c.sessionId) ?? 0xffffff);
            this.colors.set("bot", randomBotColor(taken));
            this.looks.set("bot", { skin: "", road: ROADS[Math.floor(Math.random() * ROADS.length)].id });
        }
        // A match against a bot isn't open to newcomers; they get their own room.
        if (withBot) this.lock();

        this.game?.destroy();
        this.game = new GameWorld(MAP, entrants, this.matchSeconds);
        this.inputsReset();
        this.state.match = (this.state.match || 0) + 1;
        this.state.phase = "playing";
        this.state.over = false;

        this.state.players.clear();
        this.state.rockets.clear();
        this.state.pickups.clear();
        for (const e of entrants) {
            const color = this.colors.get(e.id) ?? 0x3355ff;
            const look = this.looks.get(e.id) ?? { skin: "", road: "ice" };
            this.state.players.set(
                e.id,
                new PlayerState().assign({ color, ready: false, skin: look.skin, roadStyle: look.road }),
            );
        }
        for (const p of this.game.pickups.pickups) {
            this.state.pickups.push(new PickupState().assign({ x: p.x, y: p.y, active: true }));
        }
        this.sync(this.game);
    }

    private tick(dt: number) {
        if (this.state.phase === "searching") {
            this.state.searchLeft = Math.max(0, this.state.searchLeft - dt);
            if (this.state.searchLeft === 0 && this.withBot && this.clients.length === 1) {
                this.startMatch(true);
            }
            return;
        }
        const game = this.game;
        if (!game) return;
        if (game.over) {
            this.state.phase = "over";
            this.state.over = true;
            this.state.timeLeft = 0;
            return;
        }

        const inputs = new Map<string, FullInput | null>();
        for (const [id, link] of this.links) {
            // Don't let inputs pile up, or every one after them arrives late.
            // Old ones are skipped, never played faster; presses carry over.
            while (link.queue.length > KEEP_QUEUE) {
                const old = link.queue.shift()!.input;
                const keep = link.queue[0].input;
                keep.jump ||= old.jump;
                keep.isShooting ||= old.isShooting;
                keep.useItemSlot ??= old.useItemSlot;
            }
            const next = link.queue.shift();
            if (next) {
                link.ack = next.seq;
                link.last = next.input;
                link.starved = 0;
                inputs.set(id, next.input);
            } else if (++link.starved <= 15) {
                link.credit = Math.min(15, link.credit + 1);
                inputs.set(id, null);
            }
            // Silent for longer: leave unset, so they stand idle under gravity.
        }
        game.step(dt, inputs);
        for (const [id, link] of this.links) {
            if (link.credit > 0 && link.queue.length > 2) {
                const next = link.queue.shift()!;
                link.credit--;
                link.ack = next.seq;
                link.last = next.input;
                game.catchUp(dt, id, next.input);
            }
        }
        this.sync(game);

        const events = game.drainEvents();
        if (events.length) this.broadcast("events", events);
        // 30 times a second, give each client what it needs to reconcile.
        if (++this.ticks % 2 === 0) {
            const builders = game.builders();
            const roads = [...builders].map(([id, road]) => ({ id, ...road.save() }));
            for (const client of this.clients) {
                const player = game.players.get(client.sessionId);
                const link = this.links.get(client.sessionId);
                if (!player || !link) continue;
                client.send("me", {
                    match: this.state.match,
                    seq: link.ack,
                    player: player.save(builders),
                    roads,
                });
            }
        }
    }

    /** Copy the simulation into the synced state. */
    private sync(game: GameWorld) {
        this.state.timeLeft = game.timeLeft;
        this.state.over = game.over;

        for (const [id, p] of game.players) {
            const s = this.state.players.get(id)!;
            const at = p.physics.position;
            s.assign({
                x: at.x,
                y: at.y,
                tilt: p.physics.tilt,
                aimAngle: p.aimAngle,
                facing: p.facing,
                anim: p.anim,
                health: p.health,
                energy: p.energy,
                dead: p.isDead,
                frozen: p.isFrozen,
                shield: p.shieldRatio,
                rocket: p.rocketKind,
                ammo: p.ammo,
                road: p.roadKind,
                score: game.scores.get(id) ?? 0,
            });
            const items = p.items.map((i) => i.id);
            if (items.join() !== Array.from(s.items).join()) {
                s.items.clear();
                s.items.push(...items);
            }
        }

        const alive = new Set<string>();
        for (const { id, ...rocket } of game.rockets.snapshot()) {
            const key = String(id);
            alive.add(key);
            let s = this.state.rockets.get(key);
            if (!s) this.state.rockets.set(key, (s = new RocketState()));
            s.assign(rocket);
        }
        for (const key of [...this.state.rockets.keys()]) {
            if (!alive.has(key)) this.state.rockets.delete(key);
        }

        game.pickups.pickups.forEach((p, i) => {
            this.state.pickups[i].active = p.active;
        });
    }
}
