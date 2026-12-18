import { Scene } from "phaser";
import { EventBus } from "../EventBus";
import { init } from "@dimforge/rapier2d-compat";

export class Boot extends Scene {
    constructor() {
        super("Boot");
    }

    preload() {
        this.load.setPath("assets");
        this.load.audio("game-music", "sounds/game-music.mp3");
        this.load.audio("menu-music", "sounds/menu-music.mp3");
        this.load.audio("rocket-blast-1", "sounds/rocket-blast-1.mp3");
        this.load.audio("rocket-blast-2", "sounds/rocket-blast-2.mp3");
        this.load.audio("rocket-blast-3", "sounds/rocket-blast-3.mp3");
        this.load.audio("explosion-1", "sounds/explosion-1.mp3");
        this.load.audio("rail", "sounds/rail.wav");
        this.load.image("cross-hair", "cross-hair.png");
        this.load.image("menu-img", "tileset/map.png");
        this.load.image("box", "dialogue-box.png");

        this.load.binary("rig", "rig/animations.skel");
    }

    create() {
        EventBus.emit("current-scene-ready", this);
        this.start();
    }

    async start() {
        await init().then(() => {
            const isFirstUser = this.isFirstTimeUser();
            if (isFirstUser) {
                this.scene.start("tutorial");
            } else {
                this.scene.start("Menu");
            }
        });
    }

    isFirstTimeUser() {
        const userInfo = localStorage.getItem("first_user");
        if (userInfo) return false;
        return true;
    }
}
