import { GameObjects, type Cameras, type Scene } from "phaser";

/** The game camera zooms; undo that so a HUD stays put and the same size (same trick as MobileControls). */
export function pinToScreen(root: GameObjects.Container, cam: Cameras.Scene2D.Camera) {
    const z = cam.zoom || 1;
    root.setScale(1 / z).setPosition((cam.width / 2) * (1 - 1 / z), (cam.height / 2) * (1 - 1 / z));
}

const STROKE = { stroke: "#000000", strokeThickness: 3 };

interface SlotItem {
    label: string;
    color: number;
    rocket?: string;
    road?: string;
    shield?: number;
}

/** What the slot bar needs to know about the player. */
export interface SlotSource {
    items: readonly SlotItem[];
    maxItems: number;
    ammo: number;
    roadKind: string;
    shieldHp: number;
}

/**
 * The power-up slots, drawn the same way the touch controls draw them, for
 * keyboard players. Press 1 / 2 / 3 (or X / C / V) to use a slot.
 */
export class SlotsHud {
    private root: GameObjects.Container;
    private gfx: GameObjects.Graphics;
    private labels: GameObjects.Text[] = [];
    private keys: GameObjects.Text[] = [];

    constructor(private scene: Scene, private player: SlotSource, depth = 1200) {
        this.gfx = scene.add.graphics();
        for (let i = 0; i < player.maxItems; i++) {
            this.labels.push(
                scene.add
                    .text(0, 0, "", { fontFamily: "monospace", color: "#ffffff", align: "center", ...STROKE })
                    .setOrigin(0.5),
            );
            this.keys.push(
                scene.add
                    .text(0, 0, String(i + 1), { fontFamily: "monospace", color: "#ffffff", ...STROKE })
                    .setOrigin(0, 0)
                    .setAlpha(0.7),
            );
        }
        this.root = scene.add
            .container(0, 0, [this.gfx, ...this.labels, ...this.keys])
            .setScrollFactor(0)
            .setDepth(depth);
        scene.events.once("shutdown", () => this.destroy());
    }

    update() {
        const cam = this.scene.cameras.main;
        pinToScreen(this.root, cam);
        const { width: W, height: H } = cam;
        const p = this.player;
        const size = Math.max(44, Math.min(72, Math.min(W, H) * 0.11));
        const gap = size * 0.15;
        const total = p.maxItems * size + (p.maxItems - 1) * gap;
        const y = H - 24 - size / 2;
        const g = this.gfx.clear();

        for (let i = 0; i < p.maxItems; i++) {
            const x = W / 2 - total / 2 + size / 2 + i * (size + gap);
            const def = p.items[i];
            // Can't use a power-up that is already running.
            const blocked =
                !!def &&
                ((!!def.rocket && p.ammo > 0) ||
                    (!!def.road && p.roadKind !== "normal") ||
                    (!!def.shield && p.shieldHp > 0));

            g.fillStyle(def ? def.color : 0xffffff, def ? (blocked ? 0.25 : 0.7) : 0.08);
            g.fillRoundedRect(x - size / 2, y - size / 2, size, size, 10);
            g.lineStyle(2, 0xffffff, def ? 0.8 : 0.25);
            g.strokeRoundedRect(x - size / 2, y - size / 2, size, size, 10);

            this.labels[i]
                .setPosition(x, y)
                .setText(def ? def.label : "")
                .setAlpha(blocked ? 0.5 : 1)
                .setFontSize(Math.max(9, Math.round(size * 0.16)))
                .setWordWrapWidth(size - 6);
            this.keys[i]
                .setPosition(x - size / 2 + 5, y - size / 2 + 3)
                .setFontSize(Math.round(size * 0.2));
        }
    }

    setVisible(visible: boolean) {
        this.root.setVisible(visible);
    }

    destroy() {
        this.root.destroy();
    }
}

/**
 * An arrow on the edge of the screen pointing at an opponent who is out of
 * view, with the distance. Small screens can't zoom out far enough to keep
 * both players visible, so this tells you which way to go.
 */
export class OpponentPointer {
    private root: GameObjects.Container;
    private gfx: GameObjects.Graphics;
    private text: GameObjects.Text;

    /** Keep clear of the touch buttons: how far in from the right and bottom edges the arrow stays. */
    constructor(scene: Scene, depth = 1300, private bottomInset = 44, private rightInset = 44) {
        this.gfx = scene.add.graphics();
        this.text = scene.add
            .text(0, 0, "", { fontFamily: "monospace", fontSize: "14px", color: "#ffffff", ...STROKE })
            .setOrigin(0.5);
        this.root = scene.add.container(0, 0, [this.gfx, this.text]).setScrollFactor(0).setDepth(depth);
        scene.events.once("shutdown", () => this.destroy());
    }

    /** `target` is a world position, or null when there is nobody to point at. */
    update(
        cam: Cameras.Scene2D.Camera,
        target: { x: number; y: number; color: number } | null,
        /** Where to measure the distance from (your character). Defaults to the middle of the view. */
        from?: { x: number; y: number },
    ) {
        pinToScreen(this.root, cam);
        const g = this.gfx.clear();
        const { width: w, height: h, zoom } = cam;
        // Where the opponent is on the screen (it may be far outside it).
        const sx = (target ? target.x - cam.scrollX - w / 2 : 0) * zoom + w / 2;
        const sy = (target ? target.y - cam.scrollY - h / 2 : 0) * zoom + h / 2;
        if (!target || (sx > 16 && sx < w - 16 && sy > 16 && sy < h - 16)) {
            this.text.setVisible(false);
            return;
        }

        const inset = 44;
        const dx = sx - w / 2;
        const dy = sy - h / 2;
        const room = (limit: number, d: number) => (d === 0 ? Infinity : limit / Math.abs(d));
        const k = Math.min(
            room(dx > 0 ? w / 2 - this.rightInset : w / 2 - inset, dx),
            room(dy > 0 ? h / 2 - this.bottomInset : h / 2 - inset, dy),
        );
        const px = w / 2 + dx * k;
        const py = h / 2 + dy * k;
        const angle = Math.atan2(dy, dx);

        // An arrowhead pointing at them.
        const s = 16;
        const pt = (a: number, r: number) => ({ x: px + Math.cos(angle + a) * r, y: py + Math.sin(angle + a) * r });
        const tip = pt(0, s), l = pt(2.5, s), r = pt(-2.5, s);
        g.fillStyle(target.color, 0.95).fillTriangle(tip.x, tip.y, l.x, l.y, r.x, r.y);
        g.lineStyle(3, 0xffffff, 0.9).strokeTriangle(tip.x, tip.y, l.x, l.y, r.x, r.y);

        // Distance in "metres" (1 m is about 33 px).
        const away = from && target ? Math.hypot(target.x - from.x, target.y - from.y) : Math.hypot(dx, dy) / zoom;
        const metres = Math.round(away / 33);
        this.text
            .setVisible(true)
            .setText(`${metres}m`)
            .setPosition(px - Math.cos(angle) * 34, py - Math.sin(angle) * 34);
    }

    destroy() {
        this.root.destroy();
    }
}
