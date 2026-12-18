import { Scene, Tilemaps } from "phaser";
import { EventBus } from "../EventBus";
import { init, World } from "@dimforge/rapier2d-compat";
import { Player } from "../game-objects/player/Player";
import { RocketManager } from "../game-objects/Rockets";
import { GlideRoadBuilder } from "../game-objects/map/GlideRoad";
import { Clouds, WarHaze, Weather } from "../game-objects/Environment";

export class Menu extends Scene {
    rockets: RocketManager;
    p: Player;
    color = 0xffffff;
    center: { x: number; y: number };
    pcenter: { x: number; y: number };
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
        const { width, height } = this.scale;
        const world = new World({ x: 0, y: 0 });
        const sky = this.add.sky("sunset").setDepth(-100);
        this.clouds = new Clouds(this, undefined, -99);
        //  this.weather = new Weather(this, "rain"); // or "rain"
        this.haze = new WarHaze(this, 0.8); // 0.5 = light, 1.5 = heavy
        sky.smoothness = 1;
        this.rockets = new RocketManager(this, world);
        const make = (x: number, y: number, color: number) => {
            const box = this.add.container(x + 50, y - 128);
            const img = this.add
                .image(0, 0, "box")
                .setDisplaySize(196, 196)
                .setInteractive();
            const t1 = this.add
                .text(0, -20, `Change`, {
                    color: "black",
                    fontStyle: "bold",
                })
                .setOrigin(0.5);
            const t2 = this.add
                .text(0, 0, `Appearance`, {
                    color: "black",
                    fontStyle: "bold",
                })
                .setOrigin(0.5);
            box.add([img, t1, t2]);
            this.p = new Player(
                this,
                world,
                new GlideRoadBuilder(this, world),
                x,
                y,
                {
                    rockets: this.rockets,
                    color,
                },
            );
            this.p.sprite.play("idle").faceLeft();
            this.tweens.add({
                targets: box,
                scale: 1.1,
                yoyo: true,
                repeat: -1,
                duration: 1500,
            });
            img.on("pointerdown", () => {
                this.change(this.p);
            });
        };

        const map = this.add.tilemap("menu_map");
        const tileset = map.addTilesetImage("fez") as Tilemaps.Tileset;
        const w = map.widthInPixels;
        const r = width - w;
        map.createLayer("Tile Layer 1", tileset).setPosition(r, 100);

        map.createLayer("Tile Layer 2", tileset).setPosition(r, 100);
        map.createLayer("Tile Layer 3", tileset).setPosition(r, 100);

        const point = map.getObjectLayer("pos")?.objects[0];
        console.log(point);
        make(point!.x! + r, point!.y! + 100, 0xffffff);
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

        EventBus.on("change-color", (color: string) => {
            const number = color.replace("#", "0x");
            this.p.sprite.setTint(Number(number));
            this.color = Number(number);
        });
        EventBus.on("color-choosen", () => {
            this.release();
        });
        EventBus.on("play-single", () => {
            this.scene.start("Game", { color: this.color });
        });
        this.events.once("shutdown", () => {
            this.sound.off("unlocked", startMusic); // the leftover listener
            this.sound.stopByKey("menu-music");
            EventBus.removeAllListeners("change-color");
            EventBus.removeAllListeners("color-choosen");
            EventBus.removeAllListeners("play-single");
        });
        this.center = {
            x: this.cameras.main.centerX,
            y: this.cameras.main.centerY,
        };
        this.pcenter = {
            x: this.cameras.main.centerX,
            y: this.cameras.main.centerY,
        };

        EventBus.emit("current-scene-ready", this);
    }
    update(time: number, delta: number): void {
        const dt = delta / 1000;
        this.clouds.update(dt);
        // this.weather.update(dt);
        this.haze.update(dt);
    }
    change(p: Player) {
        this.tweens.add({
            targets: this.pcenter,
            x: p.body.x - 150,
            y: p.body.y + 50,
            duration: 500,
            onUpdate: () => {
                this.cameras.main.centerOn(this.pcenter.x, this.pcenter.y);
            },
        });
        this.tweens.add({
            targets: this.cameras.main,
            zoom: 1.5,
            duration: 500,
            onComplete: () => {
                EventBus.emit("change-appearance");
            },
        });
    }
    release() {
        this.tweens.add({
            targets: this.pcenter,
            x: this.center.x,
            y: this.center.y,
            duration: 500,
            onUpdate: () => {
                this.cameras.main.centerOn(this.pcenter.x, this.pcenter.y);
            },
        });
        this.tweens.add({
            targets: this.cameras.main,
            zoom: 1,
            duration: 500,
        });
    }
}
