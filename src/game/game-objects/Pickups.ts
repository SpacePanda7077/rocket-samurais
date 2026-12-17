import { GameObjects, Scene } from "phaser";
import { POWERUPS, rollPowerup } from "./Powerups";
import type { PowerupDef } from "./Powerups";
import type { Player } from "./player/Player";

interface Pickup {
    x: number;
    y: number;
    /** A fixed item instead of a mystery (for level design / testing). */
    fixed?: PowerupDef;
    active: boolean;
    timer: number;
    view: GameObjects.Container;
}

/**
 * Mystery boxes lying around the map. Touch one (player or bot) and you get a
 * RANDOM item in your next free slot; with all slots full, only the last slot
 * is replaced. The box comes back after `respawnTime` seconds. Items are used
 * with Q (see Player.useNextItem).
 *
 *   pickups.add(x, y);            // mystery box
 *   pickups.add(x, y, "homing");  // always gives homing (shows its name)
 *   pickups.update(dt, [player, bot.player]);   // every frame
 */
export class PickupManager {
    respawnTime = 12;
    /** How close you must be to grab one (pixels). */
    pickRadius = 42;

    private pickups: Pickup[] = [];

    constructor(private scene: Scene) {}

    add(x: number, y: number, id?: string) {
        const fixed = id ? POWERUPS.find((p) => p.id === id) : undefined;

        const box = this.scene.add
            .rectangle(0, 0, 30, 30, fixed ? fixed.color : 0xffc400)
            .setStrokeStyle(3, 0xffffff, 0.95);
        const mark = this.scene.add
            .text(0, 0, "?", {
                fontFamily: "monospace",
                fontSize: "22px",
                fontStyle: "bold",
                color: "#000000",
            })
            .setOrigin(0.5);
        const parts: GameObjects.GameObject[] = [box, mark];
        if (fixed) {
            // A fixed box shows what's inside.
            mark.setText("");
            parts.push(
                this.scene.add
                    .text(0, -30, fixed.label, {
                        fontFamily: "monospace",
                        fontSize: "11px",
                        color: "#ffffff",
                        stroke: "#000000",
                        strokeThickness: 3,
                    })
                    .setOrigin(0.5),
            );
        }
        const view = this.scene.add.container(x, y, parts).setDepth(8);

        // Bob and wobble so they read as pickups.
        this.scene.tweens.add({
            targets: view,
            y: y - 8,
            duration: 900,
            yoyo: true,
            repeat: -1,
            ease: "Sine.easeInOut",
        });
        this.scene.tweens.add({
            targets: box,
            angle: { from: -12, to: 12 },
            duration: 700,
            yoyo: true,
            repeat: -1,
            ease: "Sine.easeInOut",
        });

        this.pickups.push({ x, y, fixed, active: true, timer: 0, view });
    }

    update(dtSec: number, players: Player[]) {
        for (const p of this.pickups) {
            if (!p.active) {
                p.timer -= dtSec;
                if (p.timer <= 0) this.respawn(p);
                continue;
            }

            for (const player of players) {
                if (player.isDead) continue;
                const pos = player.physics.position;
                if (Math.hypot(pos.x - p.x, pos.y - p.y) > this.pickRadius)
                    continue;

                // The item is rolled now, when the box is opened.
                player.collect(p.fixed ?? rollPowerup());
                p.active = false;
                p.timer = this.respawnTime;
                p.view.setVisible(false);
                break;
            }
        }
    }

    private respawn(p: Pickup) {
        p.active = true;
        p.view.setVisible(true);
        // Little pop so you notice it came back.
        p.view.setScale(0.2);
        this.scene.tweens.add({
            targets: p.view,
            scale: 1,
            duration: 300,
            ease: "Back.easeOut",
        });
    }

    /** Remove everything (level restart). */
    clear() {
        for (const p of this.pickups) p.view.destroy();
        this.pickups = [];
    }
}
