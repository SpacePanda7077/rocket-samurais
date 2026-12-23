import { findRoad, findSkin, profile, roadColors, skinTint } from "../profile";
import { OpponentPointer, SlotsHud, pinToScreen } from "../game-objects/HudExtras";
import { Client, type Room } from "@colyseus/sdk";
import { World } from "@dimforge/rapier2d-compat";
import { GameObjects, Math as PMath, Scene } from "phaser";
import { EventBus } from "../EventBus";
import { Clouds, WarHaze } from "../game-objects/Environment";
import { GameCamera } from "../game-objects/GameCamera";
import { Mapbuilder } from "../game-objects/map/MapBuilder";
import { MatchHud } from "../game-objects/MatchHud";
import { MobileControls } from "../game-objects/MobileControls";
import { PlayerInput } from "../game-objects/PlayerInput";
import { ROAD_STYLES, ROCKETS } from "../game-objects/Powerups";
import { RocketManager } from "../game-objects/Rockets";
import type { FullInput } from "../game-objects/Controls";
import { DT, Prediction, type Snapshot } from "../../../server/src/client/Prediction";
import { PlayerView } from "../net/PlayerView";
import type { GameEvent } from "../../../server/src/sim/events";

const URL = import.meta.env.VITE_SERVER_URL ?? `ws://${location.hostname}:2567`;

export class Multiplayer extends Scene {
    private color = 0xffffff;
    private room?: Room<any, any>;
    private net?: Prediction;
    private controls: { read(): FullInput };
    private views = new Map<string, PlayerView>();
    private rockets = new Map<string, GameObjects.Rectangle>();
    private boxes: GameObjects.Rectangle[] = [];
    private roads: GameObjects.Graphics;
    private hud?: MatchHud;
    private search: GameObjects.Text;
    /** "Play with friends": a private room, joined with a link. */
    private friends = false;
    private joinId?: string;
    private link = "";
    private lobby: GameObjects.Container;
    private linkText: GameObjects.Text;
    private copyBtn: GameObjects.Text;
    private shareBtn: GameObjects.Text;
    private paidMatch = -1;
    private slots?: SlotsHud;
    private pointer: OpponentPointer;
    private slotQueued: number | undefined;
    private fx: RocketManager;
    private gameCamera: GameCamera;
    private sky: Phaser.GameObjects.Sky;
    private clouds: Clouds;
    private haze: WarHaze;
    private crosshair: GameObjects.Image;
    private status: GameObjects.Text;
    private acc = 0;
    /** How far we are into the next 60 Hz tick, 0..1. */
    private alpha = 0;
    private puffTimer = 0;
    /** Presses that happened between two simulation ticks. */
    private jumpQueued = false;
    private shootQueued = false;

    constructor() {
        super("Multiplayer");
    }

    init(data: { color?: number; friends?: boolean; joinId?: string }) {
        this.color = data.color ?? 0xffffff;
        this.friends = data.friends === true;
        this.joinId = data.joinId;
    }

    preload() {
        this.load.setPath("assets");
        Mapbuilder.preload(this, "fez", "tileset/maps/fez.json", { fez: "tileset/fez.png" });
    }

    create() {
        this.net = this.room = undefined;
        this.slots = undefined;
        this.views.clear();
        this.rockets.clear();
        this.boxes = [];
        this.acc = 0;

        const skies = ["dawn", "day", "dusk", "night"];
        this.sky = this.add.sky(skies[PMath.Between(0, 3)]).setOrigin(0.5).setScrollFactor(0).setDepth(-100);
        this.sky.smoothness = 1;
        this.clouds = new Clouds(this);
        this.haze = new WarHaze(this);
        this.crosshair = this.add.image(0, 0, "cross-hair").setDepth(1000000).setTint(0xff0000);
        this.input.mouse?.disableContextMenu();

        // Only for drawing: the colliders here are never used.
        const scratch = new World({ x: 0, y: 0 });
        const map = new Mapbuilder(this, scratch);
        map.build("fez");
        this.fx = new RocketManager(this, scratch);
        this.roads = this.add.graphics().setDepth(99);
        this.gameCamera = new GameCamera(this.cameras.main, {
            bounds: { x: -500, y: -1000, width: map.widthInPixels + 500, height: map.heightInPixels + 1000 },
        });
        this.status = this.add
            .text(20, 20, "Connecting...", { fontFamily: "monospace", fontSize: "18px", backgroundColor: "#000000aa" })
            .setScrollFactor(0)
            .setDepth(3000);
        this.pointer = new OpponentPointer(
            this,
            1300,
            MobileControls.isTouchDevice() ? 150 : 44,
            MobileControls.isTouchDevice() ? 130 : 44,
        );
        this.search = this.add
            .text(0, 0, "", {
                fontFamily: "monospace",
                fontSize: "28px",
                align: "center",
                color: "#ffffff",
                backgroundColor: "#000000bb",
                padding: { x: 24, y: 16 },
            })
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(3000)
            .setVisible(false);
        const button = (label: string, color: string) =>
            this.add
                .text(0, 0, label, {
                    fontFamily: "monospace",
                    fontSize: "22px",
                    color: "#ffffff",
                    backgroundColor: color,
                    padding: { x: 18, y: 10 },
                })
                .setOrigin(0.5)
                .setInteractive({ useHandCursor: true });
        this.linkText = this.add
            .text(0, 0, "", { fontFamily: "monospace", fontSize: "16px", color: "#ffd23c", backgroundColor: "#000000bb", padding: { x: 12, y: 8 } })
            .setOrigin(0.5);
        this.copyBtn = button("COPY LINK", "#2e9e5b");
        this.shareBtn = button("SHARE", "#3a6fd8");
        this.copyBtn.on("pointerdown", () => {
            this.copyLink();
            this.copyBtn.setText("COPIED!");
            this.time.delayedCall(1500, () => this.copyBtn.setText("COPY LINK"));
        });
        this.shareBtn.on("pointerdown", () => {
            if (navigator.share) {
                navigator.share({ title: "Rocket Samurais", text: "Play a 1v1 with me!", url: this.link }).catch(() => {});
            } else {
                this.copyLink();
                this.shareBtn.setText("COPIED!");
                this.time.delayedCall(1500, () => this.shareBtn.setText("SHARE"));
            }
        });
        this.lobby = this.add
            .container(0, 0, [this.search, this.linkText, this.copyBtn, this.shareBtn])
            .setScrollFactor(0)
            .setDepth(3000)
            .setVisible(false);
        this.input.keyboard?.on("keydown-ESC", () => this.scene.start("Menu"));

        const music = () => {
            if (!this.sound.isPlaying("game-music")) this.sound.play("game-music", { loop: true });
        };
        if (this.sound.locked) this.sound.once("unlocked", music);
        else music();

        let closed = false;
        this.events.once("shutdown", () => {
            closed = true;
            this.room?.leave();
            this.net?.destroy();
            scratch.free();
            this.sound.off("unlocked", music);
            this.sound.stopByKey("game-music");
            this.sound.stopByKey("rail");
        });
        void this.connect(() => closed);
        EventBus.emit("current-scene-ready", this);
    }

    private async connect(closed: () => boolean) {
        try {
            const client = new Client(URL);
            const look = profile.get();
            const options = { color: this.color, skin: look.skin, road: look.road };
            const room = this.joinId
                ? await client.joinById<any>(this.joinId, options)
                : this.friends
                  ? await client.create<any>("rocket", { ...options, friends: true })
                  : await client.joinOrCreate<any>("rocket", options);
            this.link = `${location.origin}${location.pathname}?room=${room.roomId}`;
            if (closed()) return void room.leave();
            const net = new Prediction(this.cache.tilemap.get("fez").data, room.sessionId);
            this.room = room;
            this.net = net;
            room.onMessage("me", (snap: Snapshot) => !closed() && net.reconcile(snap));
            room.onMessage("events", (events: GameEvent[]) => !closed() && events.forEach((e) => this.effect(e)));
            room.onLeave(() => !closed() && this.status.setText("Disconnected. Press ESC.").setVisible(true));

            // The predicted player has everything the touch HUD reads.
            this.controls = MobileControls.isTouchDevice()
                ? new MobileControls(this, net.player as any)
                : new PlayerInput(this);
            room.onMessage("opponentLeft", () => {});
            if (!MobileControls.isTouchDevice()) this.slots = new SlotsHud(this, net.player);
            this.gameCamera.follow(() =>
                room.state.phase === "playing" && !net.player.isDead ? net.renderPos(this.alpha) : null,
            );
            this.gameCamera.addTarget(() => {
                const other = [...(room.state.players?.entries() ?? [])].find(([id]) => id !== room.sessionId)?.[1] as any;
                return room.state.phase === "playing" && other && !other.dead ? other : null;
            });
            this.status.setVisible(false);
        } catch (error) {
            console.error(error);
            if (closed()) return;
            this.status.setText(
                this.joinId
                    ? "That game is full or no longer exists.\nPress ESC."
                    : `Can't reach ${URL}. Press ESC.`,
            );
        }
    }

    private makeHud() {
        return new MatchHud(this, {
            botName: "THEM",
            // A rematch starts when both players have pressed this.
            onRestart: () => this.room?.send("rematch"),
            onMenu: () => this.scene.start("Menu"),
        });
    }

    update(_time: number, _delta: number) {
        const { room, net } = this;
        if (!room || !net || !room.state.players) return;
        const dt = Math.min(this.game.loop.rawDelta, 100) / 1000;
        const phase: string = room.state.phase;
        this.showSearch(phase);

        const input = this.controls.read();
        this.jumpQueued ||= input.jump;
        this.shootQueued ||= input.isShooting;
        this.slotQueued ??= input.useItemSlot;

        // Fixed 60 Hz: one input sent and one predicted step per tick.
        this.acc = Math.min(this.acc + dt, 0.1);
        while (this.acc >= DT && net.ready && phase === "playing") {
            this.acc -= DT;
            const tick = { ...input, jump: this.jumpQueued, isShooting: this.shootQueued };
            this.jumpQueued = this.shootQueued = false;
            const slot = this.slotQueued;
            this.slotQueued = undefined;
            const seq = net.step(tick);
            const steer = tick.steer ?? tick.mouse;
            room.send("input", {
                seq,
                horizontal: tick.horizontal,
                jump: tick.jump,
                glide: tick.isGliding,
                shoot: tick.isShooting,
                slot,
                aiming: tick.aiming ?? true,
                aimX: tick.mouse.x,
                aimY: tick.mouse.y,
                steerX: steer.x,
                steerY: steer.y,
            });
        }

        this.alpha = this.acc / DT;
        this.drawPlayers(dt);
        this.drawWorld(dt);
        this.drawRoads();

        const rail = input.isGliding && !net.player.isDead && !net.player.isExhausted;
        if (rail && !this.sound.isPlaying("rail")) this.sound.play("rail", { loop: true });
        else if (!rail) this.sound.stopByKey("rail");

        this.gameCamera.update(dt);
        this.slots?.update();
        let far = null;
        for (const [id, s] of room.state.players) {
            const view = this.views.get(id);
            if (id !== room.sessionId && view && phase === "playing" && !s.dead) {
                far = { x: view.body.x, y: view.body.y, color: s.color };
            }
        }
        this.pointer.update(this.cameras.main, far, net.player.physics.position);
        const cam = this.cameras.main;
        this.sky.setPosition(cam.width / 2, cam.height / 2).setDisplaySize(cam.width / cam.zoom + 4, cam.height / cam.zoom + 4);
        this.crosshair.setPosition(input.mouse.x, input.mouse.y);
        this.clouds.update(dt);
        this.haze.update(dt);
    }

    private drawPlayers(dt: number) {
        const room = this.room!;
        const net = this.net!;
        const smooth = 1 - Math.exp(-20 * dt);

        for (const [id, s] of room.state.players) {
            let view = this.views.get(id);
            const added = !view;
            if (!view) this.views.set(id, (view = new PlayerView(this, s.color)));

            const label = [
                s.ammo > 0 ? `${ROCKETS[s.rocket as keyof typeof ROCKETS].label} x${s.ammo}` : "",
                s.road !== "normal" ? `${s.road.toUpperCase()} ROAD` : "",
                Array.from(s.items as Iterable<string>).map((i) => `[${i}]`).join(" "),
            ].filter(Boolean).join("\n");
            const state = {
                x: s.x, y: s.y, tilt: s.tilt, aimAngle: s.aimAngle, facing: s.facing, anim: s.anim,
                health: s.health, energy: s.energy, dead: s.dead, frozen: s.frozen, shield: s.shield,
            };

            if (id === room.sessionId && net.ready) {
                // Our own character shows the prediction, not the server.
                const p = net.player;
                Object.assign(state, {
                    ...net.renderPos(this.alpha),
                    tilt: p.physics.tilt,
                    aimAngle: p.aimAngle,
                    facing: p.facing,
                    anim: p.anim,
                    energy: p.energy,
                });
            } else if (!added && Math.hypot(s.x - view.body.x, s.y - view.body.y) < 200) {
                state.x = PMath.Linear(view.body.x, s.x, smooth);
                state.y = PMath.Linear(view.body.y, s.y, smooth);
            }
            const skin = s.skin ? findSkin(s.skin) : undefined;
            view.setTint(skin ? skinTint(skin, this.time.now / 1000) : s.color);
            view.update(state, label);
        }
        for (const [id, view] of this.views) {
            if (room.state.players.has(id)) continue;
            view.destroy();
            this.views.delete(id);
        }
    }

    /** Rockets, pickups and the score all come straight from the server. */
    private drawWorld(dt: number) {
        const state = this.room!.state;
        const puff = (this.puffTimer -= dt) <= 0;
        if (puff) this.puffTimer = 0.02;

        for (const [key, r] of state.rockets) {
            const spec = ROCKETS[r.kind as keyof typeof ROCKETS];
            let box = this.rockets.get(key);
            if (!box) {
                box = this.add.rectangle(r.x, r.y, spec.size[0], spec.size[1], spec.color).setDepth(5);
                this.rockets.set(key, box);
            }
            const k = 1 - Math.exp(-30 * dt);
            box.setPosition(PMath.Linear(box.x, r.x, k), PMath.Linear(box.y, r.y, k)).setRotation(r.angle);
            if (puff) this.fx.puff({ pos: box, dir: { x: Math.cos(r.angle), y: Math.sin(r.angle) } });
        }
        for (const [key, box] of this.rockets) {
            if (state.rockets.has(key)) continue;
            box.destroy();
            this.rockets.delete(key);
        }

        state.pickups.forEach((p: any, i: number) => {
            this.boxes[i] ??= this.add.rectangle(p.x, p.y, 30, 30, 0xffc400).setStrokeStyle(3, 0xffffff).setDepth(8);
            this.boxes[i].setPosition(p.x, p.y).setVisible(p.active).setAngle(Math.sin(this.time.now / 250) * 12);
        });

        // The scoreboard only exists while a match is on (or just finished).
        if (state.phase === "searching") {
            this.hud?.destroy();
            this.hud = undefined;
            return;
        }
        if (!this.hud || (this.hud.over && state.phase === "playing")) {
            this.hud?.destroy();
            this.hud = this.makeHud();
        }
        let mine = 0;
        let theirs = 0;
        let opponentHuman = false;
        let opponentReady = false;
        let iAmReady = false;
        for (const [id, p] of state.players) {
            if (id === this.room!.sessionId) {
                mine = p.score;
                iAmReady = p.ready;
            } else {
                theirs = p.score;
                opponentHuman = id !== "bot";
                opponentReady = p.ready;
            }
        }
        this.hud.scores = { player: mine, bot: theirs };
        this.hud.timeLeft = state.timeLeft;
        this.hud.update(dt);

        // Pay out once per finished match.
        if (this.hud.over && state.phase === "over" && this.paidMatch !== state.match) {
            this.paidMatch = state.match;
            const reward = profile.award({ won: mine > theirs, kills: mine, vsBot: !opponentHuman });
            this.hud.showReward(reward.lines, reward.coins);
        }

        if (opponentHuman) {
            const count = Number(iAmReady) + Number(opponentReady);
            this.hud.setAgainLabel(iAmReady ? `WAITING ${count}/2` : `PLAY AGAIN ${count}/2`);
        }
    }

    private copyLink() {
        const text = this.link;
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).catch(() => {});
            return;
        }
        // Older browsers: copy through a hidden text box.
        const box = document.createElement("textarea");
        box.value = text;
        document.body.appendChild(box);
        box.select();
        document.execCommand("copy");
        box.remove();
    }

    /** "Looking for an opponent" screen, with the countdown, or the invite link for a friends room. */
    private showSearch(phase: string) {
        const searching = phase === "searching";
        this.lobby.setVisible(searching);
        this.search.setVisible(searching);
        this.slots?.setVisible(!searching);
        if (!searching) return;
        const cam = this.cameras.main;
        pinToScreen(this.lobby, cam);
        const friends = this.room!.state.friends === true;
        const left = Math.ceil(this.room!.state.searchLeft);
        const cx = cam.width / 2;
        const cy = cam.height / 2;

        this.search
            .setPosition(cx, friends ? cy - 90 : cy)
            .setText(
                friends
                    ? "SEND THIS LINK TO A FRIEND\nTHE GAME STARTS WHEN THEY JOIN\n\nESC TO CANCEL"
                    : `LOOKING FOR AN OPPONENT...\n\n${left > 0 ? left : "STARTING..."}\n\nESC TO CANCEL`,
            );
        for (const o of [this.linkText, this.copyBtn, this.shareBtn]) o.setVisible(friends);
        if (friends) {
            this.linkText.setText(this.link.replace(/^https?:\/\//, "")).setPosition(cx, cy + 30);
            this.copyBtn.setPosition(cx - 100, cy + 90);
            this.shareBtn.setPosition(cx + 100, cy + 90);
        }
    }

    private drawRoads() {
        const g = this.roads.clear();
        const net = this.net!;
        const t = this.time.now / 1000;
        const players = this.room!.state.players;
        const myRoad = players.get(this.room!.sessionId)?.roadStyle;
        for (const [id, builder] of net.builders) {
            const mine = id === this.room!.sessionId;
            const theirs = findRoad(players.get(id)?.roadStyle);
            // Everyone shows their own road style; if two players picked the same one, the opponent's turns red so you can tell them apart.
            const normal =
                theirs && (mine || theirs.id !== myRoad)
                    ? roadColors(theirs, t)
                    : { color: mine ? 0x9fe8ff : 0xffb3b3, glow: mine ? 0x4cc9f0 : 0xff4c4c };
            for (const road of builder.snapshot()) {
                const style = road.kind === "normal" ? normal : ROAD_STYLES[road.kind];
                const points = [];
                for (let i = 0; i < road.points.length; i += 2) {
                    points.push({ x: road.points[i], y: road.points[i + 1] });
                }
                g.lineStyle(18, style.glow, 0.2).strokePoints(points);
                g.lineStyle(6, style.color, 1).strokePoints(points);
                g.lineStyle(2, 0xffffff, 0.9).strokePoints(points);
            }
        }
    }

    private effect(e: GameEvent) {
        if (e.type === "fire") {
            this.sound.play(`rocket-blast-${PMath.Between(1, 3)}`, { volume: 0.5 });
        } else if (e.type === "explode") {
            this.fx.explosionFx(e.x, e.y, e.radius, ROCKETS[e.kind].color);
            this.sound.play("explosion-1");
        } else if (e.type === "absorb" || e.type === "split") {
            this.fx.sparkFx(e.x, e.y, e.type === "absorb" ? 0x6fb0ff : ROCKETS.cluster.color);
        } else if (e.type === "zap") {
            const arc = this.add.graphics().setDepth(101);
            arc.lineStyle(2, ROCKETS.electric.color).lineBetween(e.x, e.y, e.tx, e.ty);
            this.time.delayedCall(40, () => arc.destroy());
        } else if (e.type === "damage") {
            this.views.get(e.id)?.float(String(e.amount), "#ff6666");
        } else if (e.type === "pickup" || e.type === "use") {
            this.views.get(e.id)?.float(e.item.toUpperCase(), "#ffffff");
        }
    }
}
