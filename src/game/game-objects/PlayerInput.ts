import { Input, Scene } from "phaser";
import type { FullInput } from "./Controls";

type Key = Input.Keyboard.Key;

const LEFT_BUTTON = 0;
const RIGHT_BUTTON = 2;

export class PlayerInput {
    private left: Key;
    private right: Key;
    private up: Key;
    private down: Key;
    private jump_key: Key;
    private use_key: Key;
    /** Power-up slots: 1/X = first, 2/C = second, 3/V = third. */
    private slot_keys: Key[][];
    pointer: Input.Pointer;
    mouse = { x: 0, y: 0 };
    scene: Scene;

    // Tracked per button. pointer.button / pointer.isDown only describe the
    // LAST button pressed or released, so with right-click held (glide) a
    // left click (shoot) would turn the glide off.
    private leftDown = false;
    private rightDown = false;

    constructor(scene: Scene) {
        this.scene = scene;
        const kb = scene.input.keyboard;
        if (!kb) throw new Error("Keyboard input is not available");

        const { KeyCodes } = Input.Keyboard;
        this.left = kb.addKey(KeyCodes.A);
        this.right = kb.addKey(KeyCodes.D);
        this.up = kb.addKey(KeyCodes.W);
        this.down = kb.addKey(KeyCodes.S);
        this.jump_key = kb.addKey(KeyCodes.SPACE);
        this.use_key = kb.addKey(KeyCodes.Q); // use the first item you hold
        this.slot_keys = [
            [kb.addKey(KeyCodes.ONE), kb.addKey(KeyCodes.X)],
            [kb.addKey(KeyCodes.TWO), kb.addKey(KeyCodes.C)],
            [kb.addKey(KeyCodes.THREE), kb.addKey(KeyCodes.V)],
        ];
        this.pointer = scene.input.activePointer;

        // Right-click is the glide button: don't open the browser menu.
        scene.input.mouse?.disableContextMenu();

        scene.input.on("pointermove", (p: Input.Pointer) => {
            this.mouse.x = p.x;
            this.mouse.y = p.y;
        });
        scene.input.on("pointerdown", (p: Input.Pointer) => {
            if (p.button === LEFT_BUTTON) this.leftDown = true;
            if (p.button === RIGHT_BUTTON) this.rightDown = true;
        });
        const release = (p: Input.Pointer) => {
            if (p.button === LEFT_BUTTON) this.leftDown = false;
            if (p.button === RIGHT_BUTTON) this.rightDown = false;
        };
        scene.input.on("pointerup", release);
        scene.input.on("pointerupoutside", release);
    }

    /** Call once per frame. */
    read(): FullInput {
        const x = (this.right.isDown ? 1 : 0) - (this.left.isDown ? 1 : 0);
        const y = (this.down.isDown ? 1 : 0) - (this.up.isDown ? 1 : 0);
        // Screen position -> world position, allowing for camera scroll AND zoom.
        const world = this.scene.cameras.main.getWorldPoint(
            this.mouse.x,
            this.mouse.y,
        );

        // Which power-up slot was pressed this frame (if any).
        let useItemSlot: number | undefined;
        this.slot_keys.forEach((keys, i) => {
            for (const key of keys) {
                if (Input.Keyboard.JustDown(key)) useItemSlot = i;
            }
        });

        return {
            horizontal: x,
            jump: Input.Keyboard.JustDown(this.jump_key),
            isGliding: this.rightDown,
            isShooting: this.leftDown,
            useItem: Input.Keyboard.JustDown(this.use_key),
            useItemSlot,
            aim: { x, y },
            mouse: { x: world.x, y: world.y },
        };
    }
}
