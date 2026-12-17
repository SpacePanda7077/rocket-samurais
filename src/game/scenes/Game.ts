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
import { Clouds, WarHaze } from "../game-objects/Environment";

export class Game extends Scene {
    world: World;
    player: Player;
    debugger: RapierDebugDrawer;

    rockets: RocketManager;
    bot: Bot;
    gameCamera: GameCamera;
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

        const killY = map.heightInPixels + 200;
        // IMPORTANT: every character gets its OWN GlideRoadBuilder. A builder
        // has one "current" road, so sharing one makes the bot's glide cut
        // off yours.
        this.player = new Player(
            this,
            this.world,
            new GlideRoadBuilder(this, this.world),
            300,
            100,
            { rockets: this.rockets, killY, color: this.color },
        );
        this.input_ctrl = MobileControls.isTouchDevice()
            ? new MobileControls(this, this.player)
            : new PlayerInput(this);
        this.bot = new Bot(
            this,
            this.world,
            new GlideRoadBuilder(this, this.world),
            900,
            100,
            { rockets: this.rockets, killY, personality: "balanced" },
        );

        // Power-up orbs on the platforms (random type, they respawn).
        this.pickups = new PickupManager(this);
        for (const [x, y] of [
            [336, 476],
            [384, 380],
            [784, 316],
            [1088, 412],
            [896, 572],
            [1376, 444],
            [1360, 188],
            [1472, 92],
        ]) {
            this.pickups.add(x, y);
        }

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

        this.events.on("shutdown", () => {
            this.world.free();
        });
        EventBus.emit("current-scene-ready", this);
    }
    update(time: number, delta: number) {
        const dt = delta / 1000;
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
        this.debugger.update();
        this.crosshair.setPosition(input.mouse.x, input.mouse.y);
        this.clouds.update(dt);
        this.haze.update(dt);
    }
}
