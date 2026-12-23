import { GameObjects, Input, Scene, Scenes } from "phaser";

export type Side = "player" | "bot";

export interface MatchHudOptions {
    /** Length of the match in seconds. */
    seconds?: number;
    /** Names shown in the score and on the end screen. */
    playerName?: string;
    botName?: string;
    /** "PLAY AGAIN" button (also ENTER or SPACE) on the end screen. */
    onRestart?: () => void;
    /** "MENU" button on the end screen. */
    onMenu?: () => void;
    /** Draw order of the HUD. */
    depth?: number;
}

/**
 * Match timer, score counter and the winner / lose screen.
 *
 *   create():  this.hud = new MatchHud(this, { seconds: 120, onRestart: () => this.scene.restart() });
 *              player.onDeath = () => this.hud.addPoint("bot");
 *              bot.player.onDeath = () => this.hud.addPoint("player");
 *   update():  this.hud.update(dt);
 *              if (this.hud.over) return;   // freeze the game on the end screen
 */
export class MatchHud {
    /** True once the timer ran out. */
    over = false;
    timeLeft: number;
    scores: Record<Side, number> = { player: 0, bot: 0 };

    private scene: Scene;
    private opts: Required<Omit<MatchHudOptions, "onRestart" | "onMenu">> &
        Pick<MatchHudOptions, "onRestart" | "onMenu">;
    private endTimer = 0;

    private root: GameObjects.Container;
    private timerText: GameObjects.Text;
    private scoreText: GameObjects.Text;
    private shade: GameObjects.Rectangle;
    private titleText: GameObjects.Text;
    private subText: GameObjects.Text;
    private btnGfx: GameObjects.Graphics;
    private againText: GameObjects.Text;
    private rewardText: GameObjects.Text;
    /** Lines of text in the reward block (0 = none); the end screen makes room for it. */
    private rewardLines = 0;
    private menuText: GameObjects.Text;
    private fontSize = 0;

    constructor(scene: Scene, options: MatchHudOptions = {}) {
        this.scene = scene;
        this.opts = {
            seconds: options.seconds ?? 120,
            playerName: options.playerName ?? "YOU",
            botName: options.botName ?? "BOT",
            depth: options.depth ?? 2000,
            onRestart: options.onRestart,
            onMenu: options.onMenu,
        };
        this.timeLeft = this.opts.seconds;

        const font = { fontFamily: "monospace", fontStyle: "bold" };
        const mk = (color = "#ffffff") =>
            scene.add
                .text(0, 0, "", {
                    ...font,
                    color,
                    stroke: "#000000",
                    strokeThickness: 4,
                })
                .setOrigin(0.5, 0);
        this.timerText = mk();
        this.scoreText = mk();
        this.shade = scene.add
            .rectangle(0, 0, 10, 10, 0x000000, 0.65)
            .setOrigin(0)
            .setVisible(false);
        this.titleText = mk().setOrigin(0.5).setVisible(false);
        this.subText = mk().setOrigin(0.5).setVisible(false);
        this.btnGfx = scene.add.graphics().setVisible(false);
        this.againText = mk().setOrigin(0.5).setVisible(false);
        this.rewardText = mk().setOrigin(0.5, 0).setVisible(false).setAlign("center").setColor("#ffd23c");
        this.menuText = mk().setOrigin(0.5).setVisible(false);

        this.root = scene.add
            .container(0, 0, [
                this.shade,
                this.timerText,
                this.scoreText,
                this.titleText,
                this.subText,
                this.btnGfx,
                this.againText,
                this.rewardText,
                this.menuText,
            ])
            .setScrollFactor(0)
            .setDepth(this.opts.depth);

        scene.input.on("pointerdown", this.onPointer, this);
        scene.input.keyboard?.on("keydown-ENTER", this.onKey, this);
        scene.input.keyboard?.on("keydown-SPACE", this.onKey, this);
        // Draw after the camera has moved this frame.
        scene.events.on(Scenes.Events.POST_UPDATE, this.render, this);
        scene.events.once(Scenes.Events.SHUTDOWN, this.destroy, this);
    }

    /** Give a point to this side. Ignored once the match is over. */
    addPoint(side: Side) {
        if (!this.over) this.scores[side]++;
    }

    /** Call every frame (keep calling it on the end screen). */
    update(dt: number) {
        if (this.over) {
            this.endTimer += dt;
            return;
        }
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) {
            this.timeLeft = 0;
            this.finish();
        }
    }

    private finish() {
        this.over = true;
        this.endTimer = 0;
        const { player, bot } = this.scores;
        let title = "DRAW";
        let color = "#ffe066";
        if (player > bot) {
            title = "YOU WIN!";
            color = "#66ff99";
        } else if (bot > player) {
            title = "YOU LOSE";
            color = "#ff6666";
        }
        this.titleText.setText(title).setColor(color);
        this.subText.setText(
            `${this.opts.playerName} ${player}  -  ${bot} ${this.opts.botName}`,
        );
        this.againText.setText("PLAY AGAIN");
        this.menuText.setText("MENU");
        for (const o of [
            this.shade,
            this.titleText,
            this.subText,
            this.btnGfx,
            this.againText,
            this.menuText,
        ]) {
            o.setVisible(true);
        }
    }

    /** Coins earned, shown under the score on the end screen. */
    showReward(lines: string[], total: number) {
        this.rewardLines = lines.length + 2;
        this.rewardText.setText([...lines, `\nTOTAL  +${total} COINS`].join("\n")).setVisible(true);
    }

    /** Change the text of the end-screen "play again" button. */
    setAgainLabel(text: string) {
        if (this.over) this.againText.setText(text);
    }

    /** Where the two end-screen buttons sit, in screen pixels. */
    /** Top of the end-screen block (title); moves up to make room for the coin lines. */
    private blockTop(H: number, fs: number) {
        return H * 0.38 - this.rewardLines * fs * 0.35;
    }

    private buttons() {
        const cam = this.scene.cameras.main;
        const W = cam.width;
        const H = cam.height;
        const fs = this.fontSize || 20;
        const w = fs * 8;
        const h = fs * 2;
        const gap = fs * 0.8;
        const side = w * 2 + gap < W * 0.92;
        const y = this.blockTop(H, fs) + fs * 3.6 + this.rewardLines * fs * 0.8;
        const again = side
            ? { x: W / 2 - gap / 2 - w, y, w, h }
            : { x: W / 2 - w / 2, y, w, h };
        const menu = side
            ? { x: W / 2 + gap / 2, y, w, h }
            : { x: W / 2 - w / 2, y: y + h + gap, w, h };
        return { again, menu };
    }

    private canClick() {
        // Short delay so a last-second tap on the sticks doesn't skip the result.
        return this.over && this.endTimer > 0.8;
    }

    private onPointer(p: Input.Pointer) {
        if (!this.canClick()) return;
        const { again, menu } = this.buttons();
        const hit = (r: { x: number; y: number; w: number; h: number }) =>
            p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
        if (hit(again)) this.opts.onRestart?.();
        else if (hit(menu)) this.opts.onMenu?.();
    }

    private onKey() {
        if (this.canClick()) this.opts.onRestart?.();
    }

    private render() {
        const cam = this.scene.cameras.main;
        const W = cam.width;
        const H = cam.height;

        // The game camera zooms; undo that so the HUD stays put and the same size.
        const z = cam.zoom || 1;
        this.root.setScale(1 / z);
        this.root.setPosition((W / 2) * (1 - 1 / z), (H / 2) * (1 - 1 / z));

        const fs = Math.round(
            Math.max(16, Math.min(34, Math.min(W, H) * 0.06)),
        );
        if (fs !== this.fontSize) {
            this.fontSize = fs;
            this.timerText.setFontSize(fs);
            this.scoreText.setFontSize(Math.round(fs * 0.75));
            this.titleText.setFontSize(fs * 2);
            this.subText.setFontSize(fs);
            this.againText.setFontSize(Math.round(fs * 0.8));
            this.menuText.setFontSize(Math.round(fs * 0.8));
            this.rewardText.setFontSize(Math.round(fs * 0.6));
        }

        const secs = Math.ceil(this.timeLeft);
        const m = Math.floor(secs / 60);
        const s = String(secs % 60).padStart(2, "0");
        this.timerText
            .setText(`${m}:${s}`)
            .setColor(!this.over && secs <= 10 ? "#ff6666" : "#ffffff")
            .setPosition(W / 2, 8);
        this.scoreText
            .setText(
                `${this.opts.playerName} ${this.scores.player}  -  ${this.scores.bot} ${this.opts.botName}`,
            )
            .setPosition(W / 2, 8 + fs * 1.3);

        this.shade.setSize(W, H);
        const top = this.blockTop(H, fs);
        this.titleText.setPosition(W / 2, top);
        this.subText.setPosition(W / 2, top + fs * 2);
        this.rewardText.setPosition(W / 2, top + fs * 3.2);

        if (this.over) {
            const { again, menu } = this.buttons();
            const g = this.btnGfx.clear();
            for (const [r, color] of [
                [again, 0x2e9e5b],
                [menu, 0x3a6fd8],
            ] as const) {
                g.fillStyle(color, 1);
                g.fillRoundedRect(r.x, r.y, r.w, r.h, 12);
                g.lineStyle(3, 0xffffff, 0.9);
                g.strokeRoundedRect(r.x, r.y, r.w, r.h, 12);
            }
            this.againText.setPosition(
                again.x + again.w / 2,
                again.y + again.h / 2,
            );
            this.menuText.setPosition(menu.x + menu.w / 2, menu.y + menu.h / 2);
        }
    }

    destroy() {
        const input = this.scene.input;
        input.off("pointerdown", this.onPointer, this);
        input.keyboard?.off("keydown-ENTER", this.onKey, this);
        input.keyboard?.off("keydown-SPACE", this.onKey, this);
        this.scene.events.off(Scenes.Events.POST_UPDATE, this.render, this);
        this.root.destroy();
    }
}
