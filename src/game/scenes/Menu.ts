import { profile } from "../profile";
import { GameObjects, Math as PMath, Scene, Tilemaps } from "phaser";
import { EventBus } from "../EventBus";
import { init, World } from "@dimforge/rapier2d-compat";
import { Player } from "../game-objects/player/Player";
import { RocketManager } from "../game-objects/Rockets";
import { GlideRoadBuilder } from "../game-objects/map/GlideRoad";
import { Clouds, WarHaze, Weather } from "../game-objects/Environment";

// The menu map is 640 x 480 and is drawn MAP_Y pixels down from the top.
const MAP_W = 640;
const MAP_H = 480;
const MAP_Y = 100;
/** Width of the Play / Online panel. Must match the CSS in components/Menu.tsx. */
const panelWidth = (screenW: number) => PMath.Clamp(screenW * 0.3, 140, 320);

export class Menu extends Scene {
    rockets: RocketManager;
    p: Player;
    sky: GameObjects.Sky;
    /** What the camera looks at: a world point (shown in the middle of the free area) and the zoom. */
    private view = { x: 0, y: 0, z: 1 };
    clouds: Clouds;
    weather: Weather;
    haze: WarHaze;
    constructor() {
        super("Menu");
    }

    preload() {
        this.load.setPath("assets");
        this.load.tilemapTiledJSON("menu_map", "tileset/maps/menu.json");
        this.load.image("fez", "tileset/fez.png");
    }

    create() {
        const world = new World({ x: 0, y: 0 });
        const sky = (this.sky = this.add
            .sky("sunset")
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(-100));
        this.clouds = new Clouds(this, undefined, -99);
        //  this.weather = new Weather(this, "rain"); // or "rain"
        this.haze = new WarHaze(this, 0.8); // 0.5 = light, 1.5 = heavy
        sky.smoothness = 1;
        this.rockets = new RocketManager(this, world);
        const make = (x: number, y: number, color: number) => {
            this.p = new Player(this, world, new GlideRoadBuilder(this, world), x, y, {
                rockets: this.rockets,
                color,
            });
            this.p.sprite.play("idle").faceLeft();
        };

        const map = this.add.tilemap("menu_map");
        const tileset = map.addTilesetImage("fez") as Tilemaps.Tileset;
        // The map always sits at the top left of the world; the camera is what
        // moves and zooms to fit the screen (see layout()).
        map.createLayer("Tile Layer 1", tileset)?.setPosition(0, MAP_Y);
        map.createLayer("Tile Layer 2", tileset)?.setPosition(0, MAP_Y);
        map.createLayer("Tile Layer 3", tileset)?.setPosition(0, MAP_Y);

        const point = map.getObjectLayer("pos")?.objects[0];
        make(point!.x!, point!.y! + MAP_Y, profile.tint(0));
        const startMusic = () => {
            if (!this.sound.isPlaying("menu-music")) {
                this.sound.play("menu-music", { loop: true });
            }
        };

        if (this.sound.locked) {
            this.sound.once("unlocked", startMusic);
        } else {
            startMusic();
        }

        EventBus.on("play-single", () => {
            this.scene.start("Game", { color: profile.tint(0) });
        });
        EventBus.on("play-online", () => {
            this.scene.start("Multiplayer", { color: profile.tint(0) });
        });
        EventBus.on("play-friends", () => {
            this.scene.start("Multiplayer", { color: profile.tint(0), friends: true });
        });
        this.scale.on("resize", this.layout, this);
        this.layout();

        this.events.once("shutdown", () => {
            this.scale.off("resize", this.layout, this);
            this.sound.off("unlocked", startMusic); // the leftover listener
            this.sound.stopByKey("menu-music");
            EventBus.removeAllListeners("play-single");
            EventBus.removeAllListeners("play-online");
            EventBus.removeAllListeners("play-friends");
        });
        EventBus.emit("current-scene-ready", this);
    }
    update(_time: number, _delta: number): void {
        const dt = Math.min(this.game.loop.rawDelta, 50) / 1000;
        // Keep the sky covering the whole screen at any zoom.
        const cam = this.cameras.main;
        this.sky
            .setPosition(cam.width / 2, cam.height / 2)
            .setDisplaySize(
                cam.width / cam.zoom + 4,
                cam.height / cam.zoom + 4,
            );
        // The character wears the equipped skin (animated ones keep changing).
        this.p?.sprite.setTint(profile.tint(this.time.now / 1000));
        this.clouds.update(dt);
        // this.weather.update(dt);
        this.haze.update(dt);
    }

    /**
     * Where the camera should look for the current screen size.
     * The whole map fits in the free area next to the panel (never smaller
     * than a readable minimum, so on a phone you see the character and its
     * part of the map).
     */
    private target() {
        const W = this.scale.width;
        const H = this.scale.height;
        const panel = panelWidth(W);
        const availW = Math.max(100, W - panel);

        let z = Math.min(availW / MAP_W, H / (MAP_H + MAP_Y)); // whole map fits
        z = Math.max(z, 0.7); // but on a small screen show part of it, not a tiny map
        z = Math.min(z, 2.5);

        // Whole map fits: pin its right edge to the right edge of the screen
        // (no gap). Otherwise show the left part, with the character in view.
        const vw = availW / z; // world width of the free area
        const x = vw >= MAP_W ? MAP_W - vw / 2 : Math.min(MAP_W / 2, vw / 2 + 20);
        // If the scene doesn't all fit, keep the top (the character) in view.
        const sceneH = MAP_Y + MAP_H;
        const y = Math.min(sceneH / 2, H / z / 2);
        return { x, y, z };
    }

    /** Point the camera at the view; its x/y lands in the middle of the free area. */
    private apply() {
        const cam = this.cameras.main;
        const { x, y, z } = this.view;
        cam.setZoom(z);
        cam.centerOn(x - panelWidth(this.scale.width) / (2 * z), y);
    }

    /** Runs at the start and whenever the screen size or orientation changes. */
    private layout() {
        this.tweens.killTweensOf(this.view);
        this.view = this.target();
        this.apply();
    }
}
