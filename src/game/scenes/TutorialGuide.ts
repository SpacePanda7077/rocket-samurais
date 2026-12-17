import { GameObjects, Math as PMath, Scene } from "phaser";
import type { FullInput } from "../game-objects/Controls";
import type { MobileControls } from "../game-objects/MobileControls";

type P = { x: number; y: number };

export type Action =
    | "run"
    | "jump"
    | "glide"
    | "glideUp"
    | "steer"
    | "shoot"
    | "grab";

export interface Guide {
    action: Action;
    /** What to reach or hit. */
    goal: () => P;
    /** Dotted line to follow, from start to goal. */
    route: P[];
}

const YELLOW = 0xffe066;
const GREEN = 0x66ff99;

/** All the visual help: route, goal marker, "point here" and button prompts. */
export class TutorialGuide {
    private world: GameObjects.Graphics;
    private hud: GameObjects.Graphics;
    private labels: GameObjects.Text[] = [];
    private time = 0;
    private jumpFlash = 0;

    constructor(
        private scene: Scene,
        /** Pass the touch controls on phones, nothing on desktop. */
        private touch?: MobileControls,
    ) {
        this.world = scene.add.graphics().setDepth(200);
        this.hud = scene.add.graphics().setScrollFactor(0).setDepth(1002);
        for (let i = 0; i < 3; i++) {
            this.labels.push(
                scene.add
                    .text(0, 0, "", {
                        fontFamily: "monospace",
                        fontSize: "14px",
                        fontStyle: "bold",
                        color: "#ffffff",
                        stroke: "#000000",
                        strokeThickness: 3,
                    })
                    .setOrigin(0.5)
                    .setScrollFactor(0)
                    .setDepth(1003),
            );
        }
    }

    /** Call every frame. Pass no guide once the course is finished. */
    update(dt: number, guide: Guide | undefined, player: P, input: FullInput) {
        this.time += dt;
        this.jumpFlash = input.jump ? 0.25 : this.jumpFlash - dt;
        this.world.clear();
        this.hud.clear();
        for (const l of this.labels) l.setText("");
        if (!guide) return;

        const goal = guide.goal();
        this.drawRoute(guide.route);
        this.drawGoal(goal);
        this.drawEdgeArrow(goal);

        if (this.touch) this.drawTouchPrompt(guide.action);
        else {
            this.drawAimSpot(guide.action, player, goal, input.mouse);
            this.drawKeys(guide.action, input);
        }
    }

    /** Big "Nice!" when a step is finished. */
    celebrate(at: P) {
        const t = this.scene.add
            .text(at.x, at.y - 90, "NICE!", {
                fontFamily: "monospace",
                fontSize: "28px",
                fontStyle: "bold",
                color: "#66ff99",
                stroke: "#000000",
                strokeThickness: 5,
            })
            .setOrigin(0.5)
            .setDepth(201);
        this.scene.tweens.add({
            targets: t,
            y: t.y - 50,
            alpha: 0,
            duration: 900,
            onComplete: () => t.destroy(),
        });
    }

    // ------------------------------------------------------------- in the level

    /** Dots that flow along the route, showing which way to go. */
    private drawRoute(points: P[]) {
        const spacing = 34;
        let offset = (this.time * 60) % spacing;
        this.world.fillStyle(YELLOW, 0.75);
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1];
            const b = points[i];
            const len = Math.hypot(b.x - a.x, b.y - a.y);
            for (; offset < len; offset += spacing) {
                const k = offset / len;
                this.world.fillCircle(
                    a.x + (b.x - a.x) * k,
                    a.y + (b.y - a.y) * k,
                    4,
                );
            }
            offset -= len;
        }
    }

    /** Pulsing ring with a bouncing arrow above it. */
    private drawGoal(goal: P) {
        const pulse = (this.time * 1.2) % 1;
        this.world.lineStyle(3, YELLOW, 1 - pulse);
        this.world.strokeCircle(goal.x, goal.y, 18 + pulse * 30);
        const y = goal.y - 60 + Math.sin(this.time * 6) * 8;
        this.world.fillStyle(YELLOW, 1);
        this.world.fillRect(goal.x - 6, y - 26, 12, 20);
        this.world.fillTriangle(
            goal.x - 16,
            y - 8,
            goal.x + 16,
            y - 8,
            goal.x,
            y + 12,
        );
    }

    /** When the goal is off screen, point to it from the edge. */
    private drawEdgeArrow(goal: P) {
        const view = this.scene.cameras.main.worldView;
        if (view.contains(goal.x, goal.y)) return;
        const { width, height } = this.scene.scale;
        const x = PMath.Clamp(goal.x - view.x, 40, width - 40);
        const y = PMath.Clamp(goal.y - view.y, 180, height - 40);
        this.arrow(
            this.hud,
            x,
            y,
            Math.atan2(goal.y - view.centerY, goal.x - view.centerX),
        );
    }

    /** Desktop: a target showing where to put the mouse. */
    private drawAimSpot(action: Action, player: P, goal: P, mouse: P) {
        let spot: P;
        if (action === "glide") spot = { x: player.x + 200, y: player.y };
        else if (action === "glideUp")
            spot = { x: player.x + 170, y: player.y - 130 };
        else if (action === "shoot") spot = goal;
        else if (action === "steer") {
            // A line from you to your mouse: "the road chases this".
            spot = goal;
            this.world.lineStyle(2, 0xffffff, 0.5);
            this.world.lineBetween(player.x, player.y, mouse.x, mouse.y);
            this.world.fillStyle(0xffffff, 0.9);
            this.world.fillCircle(mouse.x, mouse.y, 5);
        } else return;

        const g = this.world;
        const r = 14 + Math.sin(this.time * 8) * 3;
        g.lineStyle(2, 0xffffff, 0.9);
        g.strokeCircle(spot.x, spot.y, r);
        g.lineBetween(spot.x - r - 7, spot.y, spot.x - 5, spot.y);
        g.lineBetween(spot.x + 5, spot.y, spot.x + r + 7, spot.y);
        g.lineBetween(spot.x, spot.y - r - 7, spot.x, spot.y - 5);
        g.lineBetween(spot.x, spot.y + 5, spot.x, spot.y + r + 7);
    }

    // ------------------------------------------------------------------ prompts

    /** Keyboard and mouse pictures. They turn green while you press them. */
    private drawKeys(action: Action, input: FullInput) {
        const cx = this.scene.scale.width / 2;
        const y = 135;
        if (action === "run" || action === "grab") {
            this.key(0, cx - 30, y, 44, "A", input.horizontal < 0);
            this.key(1, cx + 30, y, 44, "D", input.horizontal > 0);
        } else if (action === "jump") {
            this.key(0, cx, y, 140, "SPACE", this.jumpFlash > 0);
        } else if (action === "shoot") {
            this.mouse(cx, y, "left", input.isShooting);
        } else {
            this.mouse(cx, y, "right", input.isGliding);
        }
    }

    private key(
        i: number,
        x: number,
        y: number,
        w: number,
        text: string,
        down: boolean,
    ) {
        const drop = down ? 4 : 0;
        this.hud.fillStyle(0x222222, 0.9);
        this.hud.fillRoundedRect(x - w / 2, y - 18, w, 44, 8);
        this.hud.fillStyle(down ? GREEN : 0x555555, 1);
        this.hud.fillRoundedRect(x - w / 2, y - 22 + drop, w, 40, 8);
        this.hud.lineStyle(2, YELLOW, 0.5 + 0.5 * Math.sin(this.time * 6));
        this.hud.strokeRoundedRect(x - w / 2 - 4, y - 26, w + 8, 56, 10);
        this.labels[i].setText(text).setPosition(x, y - 2 + drop);
    }

    private mouse(
        x: number,
        y: number,
        button: "left" | "right",
        down: boolean,
    ) {
        const g = this.hud;
        g.fillStyle(0x333333, 0.95);
        g.fillRoundedRect(x - 24, y - 26, 48, 68, 22);
        const bx = button === "left" ? x - 22 : x + 2;
        const lit = down ? GREEN : YELLOW;
        g.fillStyle(
            lit,
            down ? 1 : 0.5 + 0.5 * Math.abs(Math.sin(this.time * 5)),
        );
        g.fillRoundedRect(bx, y - 24, 20, 28, 9);
        g.lineStyle(2, 0xffffff, 0.8);
        g.strokeRoundedRect(x - 24, y - 26, 48, 68, 22);
        g.lineBetween(x, y - 26, x, y + 6);
        this.labels[2]
            .setText(button === "left" ? "CLICK" : "HOLD")
            .setPosition(x, y + 56);
    }

    /** Phone: ring the on-screen control that is needed. */
    private drawTouchPrompt(action: Action) {
        const L = this.touch!["layout"]();
        const mark = (i: number, at: P, r: number, text: string) => {
            const size = r + 10 + Math.sin(this.time * 7) * 6;
            this.hud.lineStyle(5, YELLOW, 1);
            this.hud.strokeCircle(at.x, at.y, size);
            this.arrow(this.hud, at.x, at.y - size - 24, Math.PI / 2);
            this.labels[i].setText(text).setPosition(at.x, at.y - size - 56);
        };

        if (action === "run" || action === "grab")
            mark(0, L.moveBase, L.stickR, "DRAG");
        else if (action === "jump") mark(0, L.jump, L.btnR, "TAP");
        else if (action === "shoot") mark(0, L.aimBase, L.stickR, "PUSH");
        else {
            mark(0, L.glide, L.btnR, "HOLD");
            // On phones the road follows the LEFT (move) stick.
            if (action === "glideUp") mark(1, L.moveBase, L.stickR, "PUSH UP");
            if (action === "steer") mark(1, L.moveBase, L.stickR, "STEER");
        }
    }

    private arrow(
        g: GameObjects.Graphics,
        x: number,
        y: number,
        angle: number,
    ) {
        const at = (a: number, r: number) => ({
            x: x + Math.cos(angle + a) * r,
            y: y + Math.sin(angle + a) * r,
        });
        const [a, b, c] = [at(0, 20), at(2.5, 18), at(-2.5, 18)];
        g.fillStyle(YELLOW, 1);
        g.fillTriangle(a.x, a.y, b.x, b.y, c.x, c.y);
    }
}
