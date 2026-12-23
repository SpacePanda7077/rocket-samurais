import { SkeletorPlugin } from "../export/phaser/skeletor-phaser";
import { Boot } from "./scenes/Boot";
import { Game as MainGame } from "./scenes/Game";
import { AUTO, Game, Scale, Types } from "phaser";
import { TutorialScene } from "./scenes/TutorialScene";
import { Menu } from "./scenes/Menu";
import { Multiplayer } from "./scenes/Multiplayer";

// Find out more information about the Game Config at:
// https://docs.phaser.io/api-documentation/typedef/types-core#gameconfig
const config: Types.Core.GameConfig = {
    type: AUTO,
    scale: {
        width: "100%",
        height: "100%",
        mode: Scale.RESIZE,
        autoCenter: Scale.CENTER_BOTH,
    },
    parent: "game-container",
    backgroundColor: "#028af8",
    scene: [Boot, Menu, TutorialScene, MainGame, Multiplayer],
    plugins: {
        // installs add.skeleton() and load.skeleton()
        scene: [
            {
                key: "SkeletorPlugin",
                plugin: SkeletorPlugin,
                mapping: "skeletor",
            },
        ],
    },
};

const StartGame = (parent: string) => {
    return new Game({ ...config, parent });
};

export default StartGame;
