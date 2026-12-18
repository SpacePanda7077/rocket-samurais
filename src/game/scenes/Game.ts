import { Scene, Math as PMath } from "phaser";
import { EventBus } from "../EventBus";
import { World } from "@dimforge/rapier2d-compat";
import { Player } from "../game-objects/player/Player";
import { RapierDebugDrawer } from "../game-objects/utils/Rapier-Debug";
import { PlayerInput } from "../game-objects/PlayerInput";
import { Mapbuilder } from "../game-objects/map/MapBuilder";
import { GlideRoadBuilder } from "../game-objects/map/GlideRoad";
import { RocketManager } from "../game-objects/Rockets";
import { Bot } from "../game-objects/player/Bot";
import { GameCamera } from "../game-objects/GameCamera";
import { PickupManager } from "../game-objects/Pickups";
import { MobileControls } from "../game-objects/MobileControls";
import { FullInput } from "../game-objects/Controls";
import { MatchHud } from "../game-objects/MatchHud";
import { Clouds, WarHaze } from "../game-objects/Environment";

export class Game extends Scene {
    world: World;
    player: Player;
    debugger: RapierDebugDrawer;

    rockets: RocketManager;
    bot: Bot;
    gameCamera: GameCamera;
    hud: MatchHud;
    pickups: PickupManager;
    iceRails: GlideRoadBuilder;
    input_ctrl: { read(): FullInput };
    sky: Phaser.GameObjects.Sky;
    crosshair: Phaser.GameObjects.Image;
    color: number;
    clouds: Clouds;
    haze: WarHaze;
    constructor() {
        super("Game");
    }
    init(data: { color: number }) {
        this.color = data.color;
    }

    preload() {
        this.load.setPath("assets");
        Mapbuilder.preload(this, "fez", "tileset/maps/fez.json", {
            fez: "tileset/fez.png",
        });
    }

    create() {
        const skyTypes = ["dawn", "day", "dusk", "night"];
        this.sky = this.add
            .sky(skyTypes[PMath.Between(0, skyTypes.length - 1)])
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(-100);
        this.sky.smoothness = 1;
        this.clouds = new Clouds(this);
        //  this.weather = new Weather(this, "rain"); // or "rain"
        this.haze = new WarHaze(this); // 0.5 = light, 1.5 = heavy
        this.crosshair = this.add
            .image(0, 0, "cross-hair")
            .setDepth(1000000)
            .setTint(0xff0000);

        const startMusic = () => {
            if (!this.sound.isPlaying("game-music")) {
                this.sound.play("game-music", { loop: true });
            }
        };

        if (this.sound.locked) {
            this.sound.once("unlocked", startMusic);
        } else {
            startMusic();
        }

        this.input.mouse?.disableContextMenu();
        this.world = new World({ x: 0, y: 9.81 });
        const map = new Mapbuilder(this, this.world);
        map.build("fez");

        this.rockets = new RocketManager(this, this.world);
        // Ice rockets lay their rails with this builder (it is updated in update()).
        this.iceRails = new GlideRoadBuilder(this, this.world);
        this.rockets.setIceBuilder(this.iceRails);

        this.debugger = new RapierDebugDrawer(this, this.world);
        this.debugger.setDepth(1000);

        // Spawn points from the map: point-A / point-B are where the player and
        // the bot start, and everyone can respawn at any of the points.
        const spawns = map.points("spawn-points");
        const named = (n: string) =>
            spawns.find((p) => p.name.toLowerCase() === n.toLowerCase());
        const startA = named("point-A") ?? spawns[0] ?? { x: 300, y: 100 };
        const startB = named("point-B") ?? spawns[1] ?? { x: 900, y: 100 };

        const killY = map.heightInPixels + 200;
        // IMPORTANT: every character gets its OWN GlideRoadBuilder. A builder
        // has one "current" road, so sharing one makes the bot's glide cut
        // off yours.
        this.player = new Player(
            this,
            this.world,
            new GlideRoadBuilder(this, this.world),
            startA.x,
            startA.y,
            { rockets: this.rockets, killY, color: this.color },
        );
        this.input_ctrl = MobileControls.isTouchDevice()
            ? new MobileControls(this, this.player)
            : new PlayerInput(this);
        this.bot = new Bot(
            this,
            this.world,
            new GlideRoadBuilder(this, this.world),
            startB.x,
            startB.y,
            { rockets: this.rockets, killY, personality: "balanced" },
        );
        // Respawn at a random spawn point that is not right next to the other one.
        const pickSpawn = (other: () => { x: number; y: number }) => () => {
            if (spawns.length === 0) return startA;
            const o = other();
            const far = spawns.filter(
                (p) => Math.hypot(p.x - o.x, p.y - o.y) > 400,
            );
            const pool = far.length > 0 ? far : spawns;
            return pool[Math.floor(Math.random() * pool.length)];
        };
        this.player.respawnPoint = pickSpawn(
            () => this.bot.player.physics.position,
        );
        this.bot.player.respawnPoint = pickSpawn(
            () => this.player.physics.position,
        );

        // Timer, score and the winner / lose screen.
        // A point goes to the other side every time someone dies.
        this.hud = new MatchHud(this, {
            seconds: 120,
            onRestart: () => this.scene.restart({ color: this.color }),
            onMenu: () => this.scene.start("Menu"),
        });
        this.player.onDeath = () => this.hud.addPoint("bot");
        this.bot.player.onDeath = () => this.hud.addPoint("player");

        // Power-up orbs on the platforms (random type, they respawn).
        this.pickups = new PickupManager(this);
        // Power-up spots come from the "powerups" layer of the map.
        for (const pt of map.points("powerups")) this.pickups.add(pt.x, pt.y);

        // Follows the player, but keeps the bot on screen (zooms out if needed).
        this.gameCamera = new GameCamera(this.cameras.main, {
            bounds: {
                x: -500,
                y: -1000,
                width: map.widthInPixels + 500,
                height: map.heightInPixels + 1000,
            },
        });
        this.gameCamera.follow(() =>
            this.player.isDead ? null : this.player.physics.position,
        );
        this.gameCamera.addTarget(() =>
            this.bot.isDead ? null : this.bot.player.physics.position,
        );
        this.gameCamera.snap();

        // once(): "on" would add another handler on every restart.
        this.events.once("shutdown", () => {
            this.sound.off("unlocked", startMusic);
            this.sound.stopByKey("game-music");
            this.world?.free();
        });
        EventBus.emit("current-scene-ready", this);
    }
    update(time: number, delta: number) {
        const dt = delta / 1000;
        this.hud.update(dt);
        if (this.hud.over) return; // match is over: freeze the game
        const input = this.input_ctrl.read();
        this.player.update(dt, input);
        this.bot.update(dt, this.player);
        this.rockets.update(dt);
        this.iceRails.updateDecay(dt);
        this.pickups.update(dt, [this.player, this.bot.player]);
        this.world.step();
        this.player.sync();
        this.bot.sync();
        this.gameCamera.update(dt);
        const cam = this.cameras.main;
        this.sky
            .setPosition(cam.width / 2, cam.height / 2)
            .setDisplaySize(
                cam.width / cam.zoom + 4,
                cam.height / cam.zoom + 4,
            );
        // this.debugger.update();
        this.crosshair.setPosition(input.mouse.x, input.mouse.y);
        this.clouds.update(dt);
        this.haze.update(dt);
    }
}
