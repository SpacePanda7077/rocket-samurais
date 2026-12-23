import { GameObjects, Input, Scene, Scenes } from "phaser";
import type { FullInput } from "./Controls";
import type { Player } from "./player/Player";

type P = { x: number; y: number };

/** One thumb-stick: where it started (base) and where the finger is now. */
interface Stick {
    id: number;
    baseX: number;
    baseY: number;
    x: number;
    y: number;
}

export interface MobileControlsOptions {
    /** Sticks appear where the thumb lands (true) or stay put (false). */
    floatingSticks?: boolean;
    /** Aim stick push (0..1) needed for a release to shoot. */
    shootThreshold?: number;
    /** How far from the player the invisible "mouse" sits, in world pixels. */
    aimDistance?: number;
    /** Overall size of the controls (1 = default). */
    scale?: number;
    /** Draw order of the controls. */
    depth?: number;
}

const DEADZONE = 0.15; // stick push below this counts as nothing
const MOVE_THRESHOLD = 0.3; // left stick push needed to run

/**
 * On-screen touch controls. Drop-in replacement for PlayerInput: it has the
 * same read() and gives back a FullInput.
 *
 *   - left stick   : run, and steer the road while gliding
 *   - right stick  : drag to aim, let go to shoot
 *   - JUMP / GLIDE : buttons on the right edge
 *   - bottom bar   : your power-up slots, tap one to use it
 *
 * Usage (in the scene):
 *
 *   this.input = MobileControls.isTouchDevice()
 *       ? new MobileControls(this, player)
 *       : new PlayerInput(this);
 *   ...
 *   player.update(dt, this.input.read());
 *
 * Tip: add `canvas { touch-action: none; }` to your page CSS so the browser
 * doesn't scroll or zoom while you play.
 */
export class MobileControls {
    private scene: Scene;
    private player: Player;
    private floating: boolean;
    private shootThreshold: number;
    private aimDistance: number;
    private uiScale: number;

    // ---- what the fingers are doing ----
    private moveStick: Stick | null = null;
    private aimStick: Stick | null = null;
    private glideId: number | null = null;
    private jumpId: number | null = null;
    private jumpQueued = false;
    /** Set when the aim stick is let go while pushed: fire once. */
    private shotQueued = false;
    private slotQueue: number[] = [];
    private slotFlash: number[] = [];
    /** Last aim direction, so the launcher doesn't snap back when you let go. */
    private lastAim: P = { x: 1, y: 0 };
    /** Where the move stick last pointed: the road's heading. */
    private lastSteer: P = { x: 1, y: 0 };

    // ---- drawing ----
    private root: GameObjects.Container;
    private gfx: GameObjects.Graphics;
    private jumpText: GameObjects.Text;
    private glideText: GameObjects.Text;
    private slotTexts: GameObjects.Text[] = [];

    constructor(
        scene: Scene,
        player: Player,
        options: MobileControlsOptions = {},
    ) {
        this.scene = scene;
        this.player = player;
        this.floating = options.floatingSticks ?? true;
        this.shootThreshold = options.shootThreshold ?? 0.25;
        this.aimDistance = options.aimDistance ?? 300;
        this.uiScale = options.scale ?? 1;

        // Phaser tracks 2 pointers by default. We can have up to 4 fingers
        // down at once (move, aim, jump, glide).
        scene.input.addPointer(3);

        this.gfx = scene.add.graphics();
        this.jumpText = this.makeText("JUMP");
        this.glideText = this.makeText("GLIDE");
        for (let i = 0; i < player.maxItems; i++) {
            this.slotTexts.push(this.makeText(""));
            this.slotFlash.push(0);
        }
        this.root = scene.add
            .container(0, 0, [
                this.gfx,
                this.jumpText,
                this.glideText,
                ...this.slotTexts,
            ])
            .setScrollFactor(0)
            .setDepth(options.depth ?? 1000);

        scene.input.on("pointerdown", this.onDown, this);
        scene.input.on("pointermove", this.onMove, this);
        scene.input.on("pointerup", this.onUp, this);
        scene.input.on("pointerupoutside", this.onUp, this);
        // Draw after the scene (and the camera) has updated this frame.
        scene.events.on(Scenes.Events.POST_UPDATE, this.render, this);
        scene.events.once(Scenes.Events.SHUTDOWN, this.destroy, this);
    }

    /** True on phones and tablets (anything with a touch screen). */
    static isTouchDevice(): boolean {
        return (
            typeof window !== "undefined" &&
            ("ontouchstart" in window || navigator.maxTouchPoints > 0)
        );
    }

    // ----------------------------------------------------------------- input

    /** Call once per frame, just like PlayerInput.read(). */
    read(): FullInput {
        const mv = this.vector(this.moveStick);
        const av = this.vector(this.aimStick);

        if (av.mag > 0) this.lastAim = { x: av.x / av.mag, y: av.y / av.mag };

        // Where the "mouse" would be: out from the player along the aim.
        const pos = this.player.physics.position;
        const mouse = {
            x: pos.x + this.lastAim.x * this.aimDistance,
            y: pos.y + this.lastAim.y * this.aimDistance,
        };

        // The move stick steers the road. Let go mid-glide and it keeps going;
        // off the road it levels out, so the next glide starts flat.
        if (mv.mag > 0) {
            this.lastSteer = { x: mv.x / mv.mag, y: mv.y / mv.mag };
        } else if (this.glideId === null) {
            this.lastSteer = { x: this.lastSteer.x < 0 ? -1 : 1, y: 0 };
        }
        const steer = {
            x: pos.x + this.lastSteer.x * this.aimDistance,
            y: pos.y + this.lastSteer.y * this.aimDistance,
        };

        const shoot = this.shotQueued;
        this.shotQueued = false;

        const jump = this.jumpQueued;
        this.jumpQueued = false;
        const slots = this.slotQueue;
        this.slotQueue = [];

        return {
            horizontal: Math.abs(mv.x) > MOVE_THRESHOLD ? Math.sign(mv.x) : 0,
            jump,
            isGliding: this.glideId !== null,
            isShooting: shoot,
            aiming: shoot || av.mag > 0,
            aim: { x: mv.x, y: mv.y },
            mouse,
            steer,
            // Bonus: the slot that was tapped this frame (if any).
            useItemSlot: slots.length ? slots[0] : undefined,
        };
    }

    /** Stick push as a vector of length 0..1 (0 inside the dead zone). */
    private vector(s: Stick | null): { x: number; y: number; mag: number } {
        if (!s) return { x: 0, y: 0, mag: 0 };
        const r = this.layout().stickR;
        const dx = s.x - s.baseX;
        const dy = s.y - s.baseY;
        const len = Math.hypot(dx, dy);
        const mag = Math.min(1, len / r);
        if (mag < DEADZONE || len === 0) return { x: 0, y: 0, mag: 0 };
        return { x: (dx / len) * mag, y: (dy / len) * mag, mag };
    }

    private onDown(p: Input.Pointer) {
        const L = this.layout();

        // Power-up slots first.
        for (let i = 0; i < L.slots.length; i++) {
            const s = L.slots[i];
            if (
                Math.abs(p.x - s.x) <= L.slotSize / 2 &&
                Math.abs(p.y - s.y) <= L.slotSize / 2
            ) {
                if (this.player.items[i]) this.slotQueue.push(i);
                this.slotFlash[i] = 0.15;
                return;
            }
        }
        // Buttons.
        if (Math.hypot(p.x - L.jump.x, p.y - L.jump.y) <= L.btnR) {
            this.jumpId = p.id;
            this.jumpQueued = true;
            return;
        }
        if (Math.hypot(p.x - L.glide.x, p.y - L.glide.y) <= L.btnR) {
            this.glideId = p.id;
            return;
        }
        // Anything else is a stick: left half moves, right half aims.
        const left = p.x < this.scene.scale.width / 2;
        const rest = left ? L.moveBase : L.aimBase;
        if (
            !this.floating &&
            Math.hypot(p.x - rest.x, p.y - rest.y) > L.stickR * 1.6
        ) {
            return;
        }
        const stick: Stick = {
            id: p.id,
            baseX: this.floating ? p.x : rest.x,
            baseY: this.floating ? p.y : rest.y,
            x: p.x,
            y: p.y,
        };
        if (left && !this.moveStick) this.moveStick = stick;
        else if (!left && !this.aimStick) this.aimStick = stick;
    }

    private onMove(p: Input.Pointer) {
        for (const s of [this.moveStick, this.aimStick]) {
            if (s && s.id === p.id) {
                s.x = p.x;
                s.y = p.y;
            }
        }
    }

    private onUp(p: Input.Pointer) {
        if (this.moveStick?.id === p.id) this.moveStick = null;
        if (this.aimStick?.id === p.id) {
            // Let go while pushed to shoot; return to the centre to cancel.
            const v = this.vector(this.aimStick);
            if (v.mag >= this.shootThreshold) {
                this.lastAim = { x: v.x / v.mag, y: v.y / v.mag };
                this.shotQueued = true;
            }
            this.aimStick = null;
        }
        if (this.glideId === p.id) this.glideId = null;
        if (this.jumpId === p.id) this.jumpId = null;
    }

    // ---------------------------------------------------------------- layout

    /** Where everything sits, in screen pixels. Change the numbers to move things. */
    private layout() {
        const W = this.scene.scale.width;
        const H = this.scene.scale.height;
        const unit = Math.min(W, H) * this.uiScale;
        const m = unit * 0.06; // margin
        const stickR = Math.max(45, Math.min(90, unit * 0.14));
        const btnR = stickR * 0.55;
        const slotSize = Math.max(44, Math.min(72, unit * 0.11));
        const gap = slotSize * 0.15;

        const moveBase = { x: m + stickR, y: H - m - stickR };
        const aimBase = { x: W - m - stickR, y: H - m - stickR };

        // Buttons stack on the right edge, above the aim stick.
        const bx = W - m - btnR;
        const jump = { x: bx, y: aimBase.y - stickR - btnR - m * 0.6 };
        const glide = { x: bx, y: jump.y - btnR * 2 - m * 0.6 };

        // Power-up slots, bottom centre.
        const n = this.player.maxItems;
        const total = n * slotSize + (n - 1) * gap;
        const slots: P[] = [];
        for (let i = 0; i < n; i++) {
            slots.push({
                x: W / 2 - total / 2 + slotSize / 2 + i * (slotSize + gap),
                y: H - m * 0.6 - slotSize / 2,
            });
        }
        return {
            W,
            H,
            stickR,
            btnR,
            slotSize,
            moveBase,
            aimBase,
            jump,
            glide,
            slots,
        };
    }

    // --------------------------------------------------------------- drawing

    private render() {
        const cam = this.scene.cameras.main;
        const L = this.layout();
        const g = this.gfx;
        const dt = Math.min(this.scene.game.loop.rawDelta, 50) / 1000;

        // The game camera zooms in and out. Undo that for the controls so
        // they stay put and the same size on screen.
        const z = cam.zoom || 1;
        this.root.setScale(1 / z);
        this.root.setPosition(
            (cam.width / 2) * (1 - 1 / z),
            (cam.height / 2) * (1 - 1 / z),
        );

        g.clear();

        // ---- sticks ----
        this.drawStick(this.moveStick, L.moveBase, L.stickR, 0xffffff);
        const shooting = this.vector(this.aimStick).mag >= this.shootThreshold;
        this.drawStick(
            this.aimStick,
            L.aimBase,
            L.stickR,
            shooting ? 0xff6a00 : 0xffffff,
        );

        // ---- jump ----
        this.drawButton(L.jump, L.btnR, this.jumpId !== null, 0xffffff);
        this.jumpText.setPosition(L.jump.x, L.jump.y);

        // ---- glide: the ring shows how much energy is left ----
        const exhausted = this.player.isExhausted;
        this.drawButton(
            L.glide,
            L.btnR,
            this.glideId !== null,
            exhausted ? 0xff5555 : 0x66ccff,
        );
        const ratio = Math.max(0, Math.min(1, this.player.energyRatio));
        if (ratio > 0) {
            g.lineStyle(4, exhausted ? 0xff5555 : 0x66ccff, 0.9);
            g.beginPath();
            g.arc(
                L.glide.x,
                L.glide.y,
                L.btnR + 6,
                -Math.PI / 2,
                -Math.PI / 2 + Math.PI * 2 * ratio,
            );
            g.strokePath();
        }
        this.glideText.setPosition(L.glide.x, L.glide.y);

        // ---- power-up slots ----
        const p = this.player;
        const blockedRocket = p.ammo > 0;
        const blockedRoad = p.roadKind !== "normal";
        for (let i = 0; i < L.slots.length; i++) {
            const s = L.slots[i];
            const def = p.items[i];
            const half = L.slotSize / 2;
            this.slotFlash[i] = Math.max(0, this.slotFlash[i] - dt);
            const pressed = this.slotFlash[i] > 0;
            // Can't use a rocket item while another rocket type is running.
            const blocked =
                !!def &&
                ((!!def.rocket && blockedRocket) ||
                    (!!def.road && blockedRoad));

            if (def) {
                g.fillStyle(def.color, blocked ? 0.25 : pressed ? 0.95 : 0.7);
            } else {
                g.fillStyle(0xffffff, 0.08);
            }
            g.fillRoundedRect(
                s.x - half,
                s.y - half,
                L.slotSize,
                L.slotSize,
                10,
            );
            g.lineStyle(2, 0xffffff, def ? 0.8 : 0.25);
            g.strokeRoundedRect(
                s.x - half,
                s.y - half,
                L.slotSize,
                L.slotSize,
                10,
            );

            const t = this.slotTexts[i];
            t.setPosition(s.x, s.y);
            t.setText(def ? def.label : "");
            t.setAlpha(blocked ? 0.5 : 1);
        }
    }

    private drawStick(s: Stick | null, rest: P, r: number, color: number) {
        const g = this.gfx;
        const base = s ? { x: s.baseX, y: s.baseY } : rest;
        g.lineStyle(3, color, s ? 0.5 : 0.2);
        g.fillStyle(color, s ? 0.12 : 0.05);
        g.fillCircle(base.x, base.y, r);
        g.strokeCircle(base.x, base.y, r);

        // The thumb knob, kept inside the ring.
        let kx = base.x;
        let ky = base.y;
        if (s) {
            const dx = s.x - s.baseX;
            const dy = s.y - s.baseY;
            const len = Math.hypot(dx, dy);
            const k = len > r ? r / len : 1;
            kx += dx * k;
            ky += dy * k;
        }
        g.fillStyle(color, s ? 0.55 : 0.2);
        g.fillCircle(kx, ky, r * 0.4);
    }

    private drawButton(c: P, r: number, down: boolean, color: number) {
        const g = this.gfx;
        g.fillStyle(color, down ? 0.55 : 0.2);
        g.fillCircle(c.x, c.y, r);
        g.lineStyle(3, color, down ? 0.9 : 0.5);
        g.strokeCircle(c.x, c.y, r);
    }

    private makeText(label: string) {
        return this.scene.add
            .text(0, 0, label, {
                fontFamily: "monospace",
                fontSize: "13px",
                fontStyle: "bold",
                color: "#ffffff",
            })
            .setOrigin(0.5);
    }

    destroy() {
        const input = this.scene.input;
        input.off("pointerdown", this.onDown, this);
        input.off("pointermove", this.onMove, this);
        input.off("pointerup", this.onUp, this);
        input.off("pointerupoutside", this.onUp, this);
        this.scene.events.off(Scenes.Events.POST_UPDATE, this.render, this);
        this.root.destroy();
    }
}
