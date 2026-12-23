import { POWERUPS, rollPowerup } from "./Powerups";
import type { PowerupDef } from "./Powerups";
import type { Player } from "./Player";

export interface Pickup {
    x: number;
    y: number;
    /** A fixed item instead of a mystery (for level design / testing). */
    fixed?: PowerupDef;
    active: boolean;
    timer: number;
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

    readonly pickups: Pickup[] = [];

    add(x: number, y: number, id?: string) {
        const fixed = id ? POWERUPS.find((p) => p.id === id) : undefined;

        this.pickups.push({ x, y, fixed, active: true, timer: 0 });
    }

    update(dtSec: number, players: Player[]) {
        for (const p of this.pickups) {
            if (!p.active) {
                p.timer -= dtSec;
                if (p.timer <= 0) p.active = true;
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
                break;
            }
        }
    }
}
