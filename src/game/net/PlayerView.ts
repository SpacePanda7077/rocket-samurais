import { GameObjects, Math as PMath, Scene } from "phaser";

export interface Pose {
    x: number;
    y: number;
    tilt: number;
    aimAngle: number;
    facing: number;
    anim: string;
    health: number;
    energy: number;
    dead: boolean;
    frozen: boolean;
    shield: number;
}

/** Draws one networked character the way Player.ts does in the single player game. */
export class PlayerView {
    readonly body: GameObjects.Container;
    private sprite;
    /** Last colour applied, so we only touch the sprite when it changes. */
    private tint = -1;
    private launcher: GameObjects.Rectangle;
    private ice: GameObjects.Rectangle;
    private bubble: GameObjects.Arc;
    private bars: GameObjects.Graphics;
    private label: GameObjects.Text;

    constructor(private scene: Scene, color: number) {
        this.sprite = scene.skeletor.add(0, 30, "rig").setScale(0.3).play("run").setTint(color);
        this.launcher = scene.add.rectangle(0, 0, 300, 50, 0xfff000).setOrigin(0.2, 0.5);
        this.sprite.attachToBone(this.launcher, "hand-R", {
            below: "hand-R",
            at: "tip",
            followRotation: false,
        });
        this.ice = scene.add.rectangle(0, -6, 64, 84, 0x9fe8ff, 0.5).setStrokeStyle(3, 0xffffff, 0.9);
        this.bubble = scene.add.circle(0, -4, 48, 0x3d8bff, 0.2).setStrokeStyle(3, 0xb3d9ff, 0.9);
        this.body = scene.add.container(0, 0, [this.sprite, this.ice, this.bubble]).setDepth(100);
        this.bars = scene.add.graphics().setDepth(101);
        this.label = scene.add
            .text(0, 0, "", { fontFamily: "monospace", fontSize: "12px", stroke: "#000000", strokeThickness: 3 })
            .setOrigin(0.5)
            .setDepth(101);
    }

    setTint(color: number) {
        if (color === this.tint) return;
        this.tint = color;
        this.sprite.setTint(color);
    }

    update(p: Pose, label: string) {
        this.body.setPosition(p.x, p.y).setRotation(p.tilt).setVisible(!p.dead);
        this.label.setText(label).setPosition(p.x, p.y - 90).setVisible(!p.dead);
        this.bars.clear();
        if (p.dead) return;

        this.ice.setVisible(p.frozen);
        this.bubble
            .setVisible(p.shield > 0)
            .setScale(0.8 + 0.2 * p.shield)
            .setAlpha(0.35 + 0.65 * p.shield);

        let y = p.y - 48;
        for (const [ratio, color] of [[p.energy / 150, 0x4cc9f0], [p.health / 100, 0x55dd55]]) {
            if (ratio >= 1) continue;
            this.bars.fillStyle(0x000000, 0.5).fillRect(p.x - 21, y - 1, 42, 7);
            this.bars.fillStyle(color, 1).fillRect(p.x - 20, y, 40 * Math.max(0, ratio), 5);
            y -= 9;
        }

        if (p.frozen) {
            this.sprite.pause();
            return;
        }
        this.sprite.resume();
        const facing = p.facing < 0 ? -1 : 1;
        const ax = p.x + Math.cos(p.aimAngle) * 300;
        const ay = p.y + Math.sin(p.aimAngle) * 300;
        const lean = PMath.Clamp(Math.asin(Math.sin(p.aimAngle)), -0.61, 0.61);
        this.sprite.faceTowards(p.x + facing * 300);
        this.sprite.aimAttached(this.launcher, ax, ay);
        this.sprite.aimBone(
            "spine-1",
            p.x + facing * Math.cos(lean) * 300,
            p.y + Math.sin(lean) * 300,
            { offset: PMath.DegToRad(-60) },
        );
        if (p.anim === "jump" || p.anim === "fall") this.sprite.play(p.anim, { fade: 0.2 });
        else this.sprite.play(p.anim || "idle");
    }

    float(text: string, color: string) {
        const t = this.scene.add
            .text(this.body.x, this.body.y - 64, text, {
                fontFamily: "monospace",
                fontSize: "16px",
                color,
                stroke: "#000000",
                strokeThickness: 3,
            })
            .setOrigin(0.5)
            .setDepth(101);
        this.scene.tweens.add({ targets: t, y: t.y - 40, alpha: 0, duration: 700, onComplete: () => t.destroy() });
    }

    destroy() {
        this.body.destroy();
        this.bars.destroy();
        this.label.destroy();
    }
}
