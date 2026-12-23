import {
    ColliderDesc,
    init as initRapier,
    World,
} from "@dimforge/rapier2d-compat";
import { GameObjects, Scene } from "phaser";
import type { FullInput } from "../game-objects/Controls";
import { glidePassable } from "../game-objects/map/Collision";
import { GlideRoadBuilder } from "../game-objects/map/GlideRoad";
import { MobileControls } from "../game-objects/MobileControls";
import { PickupManager } from "../game-objects/Pickups";
import { Player } from "../game-objects/player/Player";
import { TutorialGuide } from "./TutorialGuide";
import type { Guide } from "./TutorialGuide";
import { PlayerInput } from "../game-objects/PlayerInput";
import { RocketManager } from "../game-objects/Rockets";

interface Lesson extends Guide {
    keys: string;
    touch: string;
    /** Where you come back to if you fall during this lesson. */
    checkpoint: { x: number; y: number };
    done: () => boolean;
}

const GROUND = 600; // top of the floor
const FALL_Y = 900;
/** Collected by steering the glide up and down. */
const RINGS = [
    { x: 2500, y: 270 },
    { x: 2760, y: 410 },
    { x: 3020, y: 260 },
    { x: 3280, y: 400 },
];

/** A short course that teaches one control at a time. */
export class TutorialScene extends Scene {
    private world?: World;
    private player!: Player;
    private dummy!: Player;
    private rockets!: RocketManager;
    private pickups!: PickupManager;
    private controls!: { read(): FullInput };
    private lessons: Lesson[] = [];
    private step = 0;
    private rings: GameObjects.Arc[] = [];
    private guide!: TutorialGuide;
    private label!: GameObjects.Text;
    private touch = false;
    /** Makes sure onTutorialComplete() runs only once. */
    private completed = false;

    constructor() {
        super("tutorial");
    }

    async create() {
        this.world = undefined;
        this.step = 0;
        this.completed = false;
        this.label = this.add
            .text(this.scale.width / 2, 60, "Loading...", {
                fontFamily: "monospace",
                fontSize: "18px",
                color: "#ffffff",
                align: "center",
                backgroundColor: "#000000aa",
                padding: { x: 14, y: 10 },
                wordWrap: { width: this.scale.width - 60 },
            })
            .setOrigin(0.5)
            .setScrollFactor(0)
            .setDepth(1001);

        await initRapier();
        const world = new World({ x: 0, y: 0 });

        // ---- the course: floor, a block, a big gap, a high platform ----
        this.block(world, 0, GROUND, 900, 200);
        this.block(world, 600, GROUND - 40, 60, 40);
        this.block(world, 1600, GROUND, 2800, 200);
        this.block(world, -40, 0, 40, GROUND + 200); // left wall
        this.block(world, 4400, 0, 40, GROUND + 200); // right wall
        this.block(world, 2000, 350, 300, 24, true);
        world.step(); // so raycasts see the map on the first frame

        this.rockets = new RocketManager(this, world);
        const make = (x: number, color: number) =>
            new Player(this, world, new GlideRoadBuilder(this, world), x, 550, {
                rockets: this.rockets,
                color,
            });
        this.player = make(150, 0xff4d4d);
        this.dummy = make(3700, 0x888888); // practice target
        this.pickups = new PickupManager(this);
        this.pickups.add(4050, GROUND - 30, "homing");
        this.rings = RINGS.map((r) =>
            this.add
                .circle(r.x, r.y, 28)
                .setStrokeStyle(6, 0xffe066)
                .setDepth(50),
        );

        this.touch = MobileControls.isTouchDevice();
        this.controls = this.touch
            ? new MobileControls(this, this.player)
            : new PlayerInput(this);
        this.guide = new TutorialGuide(
            this,
            this.controls instanceof MobileControls ? this.controls : undefined,
        );

        this.cameras.main
            .setBounds(-40, 0, 4480, GROUND + 200)
            .startFollow(this.player.body, true, 0.12, 0.12);

        this.buildLessons();
        // ENTER skips the current lesson (keyboard only).
        this.input.keyboard?.on("keydown-ENTER", () => {
            this.step++;
            this.checkTutorialComplete();
        });
        this.world = world; // ready: update() may run
    }

    /** Runs once, the moment the last lesson is finished (or skipped). */
    private checkTutorialComplete() {
        if (this.completed || this.step < this.lessons.length) return;
        this.completed = true;
        this.onTutorialComplete();
    }

    /** >>> Your function: the tutorial is over. <<< */
    private onTutorialComplete() {
        this.label.setText("You're ready!");
        localStorage.setItem("first_user", "no");
        // Examples:
        this.scene.start("Menu");
        // EventBus.emit("tutorial-complete");
    }

    private buildLessons() {
        const pos = () => this.player.physics.position;
        const landed = () => this.player.physics.isOnFloor;

        this.lessons = [
            {
                keys: "Use A and D to run. Head right.",
                touch: "Drag the left stick to run. Head right.",
                checkpoint: { x: 150, y: 550 },
                action: "run",
                goal: () => ({ x: 440, y: 575 }),
                route: [
                    { x: 180, y: 575 },
                    { x: 440, y: 575 },
                ],
                done: () => pos().x > 420,
            },
            {
                keys: "Press SPACE to jump over the block.",
                touch: "Tap JUMP to get over the block.",
                checkpoint: { x: 450, y: 550 },
                action: "jump",
                goal: () => ({ x: 760, y: 575 }),
                route: [
                    { x: 450, y: 575 },
                    { x: 570, y: 570 },
                    { x: 630, y: 500 },
                    { x: 690, y: 560 },
                    { x: 760, y: 575 },
                ],
                done: () => pos().x > 720 && landed(),
            },
            {
                keys: "Hold RIGHT CLICK to glide across the gap.\nThe ice road follows your mouse.",
                touch: "Hold GLIDE to cross the gap.\nThe ice road follows your LEFT stick.",
                checkpoint: { x: 800, y: 550 },
                action: "glide",
                goal: () => ({ x: 1700, y: 575 }),
                route: [
                    { x: 860, y: 575 },
                    { x: 1250, y: 575 },
                    { x: 1700, y: 575 },
                ],
                done: () => pos().x > 1650 && landed(),
            },
            {
                keys: "Glide again and point the mouse up.\nLand on the high platform.",
                touch: "Glide again and push the LEFT stick up.\nLand on the high platform.",
                checkpoint: { x: 1700, y: 550 },
                action: "glideUp",
                goal: () => ({ x: 2150, y: 325 }),
                route: [
                    { x: 1700, y: 575 },
                    { x: 1850, y: 520 },
                    { x: 2050, y: 330 },
                    { x: 2150, y: 325 },
                ],
                done: () =>
                    landed() &&
                    pos().x > 1990 &&
                    pos().x < 2310 &&
                    pos().y < 340,
            },
            {
                keys: "YOUR MOUSE STEERS THE ROAD!\nHold RIGHT CLICK and move the mouse through every ring.",
                touch: "THE LEFT STICK STEERS THE ROAD!\nHold GLIDE and steer through every ring.",
                checkpoint: { x: 2150, y: 300 },
                action: "steer",
                // The next ring you still need.
                goal: () => this.rings.find((r) => r.visible) ?? RINGS[0],
                route: [],
                done: () => this.rings.every((r) => !r.visible),
            },
            {
                keys: "Aim with the mouse and LEFT CLICK to shoot.\nHit the grey dummy.",
                touch: "Push the right stick to aim and shoot.\nHit the grey dummy.",
                checkpoint: { x: 3450, y: 550 },
                action: "shoot",
                goal: () => this.dummy.physics.position,
                route: [],
                done: () => this.dummy.health < this.dummy.maxHealth,
            },
            {
                keys: "Grab the box. Power-ups switch on by themselves.",
                touch: "Grab the box. Power-ups switch on by themselves.",
                checkpoint: { x: 3800, y: 550 },
                action: "grab",
                goal: () => ({ x: 4050, y: 570 }),
                route: [
                    { x: 3800, y: 575 },
                    { x: 4050, y: 575 },
                ],
                done: () => this.player.ammo > 0,
            },
        ];
    }

    /** Pop rings we fly through; back up to the platform if we reach the floor. */
    private updateRings() {
        const p = this.player.physics.position;
        for (const ring of this.rings) {
            if (!ring.visible || Math.hypot(p.x - ring.x, p.y - ring.y) > 48)
                continue;
            ring.setVisible(false);
            const pop = this.add
                .circle(ring.x, ring.y, 28)
                .setStrokeStyle(6, 0x66ff99);
            this.tweens.add({
                targets: pop,
                scale: 2.2,
                alpha: 0,
                duration: 350,
                onComplete: () => pop.destroy(),
            });
        }
        // Collected rings stay collected, so just try again for the rest.
        const missed = this.rings.some((r) => r.visible);
        if (missed && this.player.physics.isOnFloor && p.y > 500) {
            this.player.physics.teleport(2150, 300);
        }
    }

    /** A solid rectangle, or a platform that gliding passes through. */
    private block(
        world: World,
        x: number,
        y: number,
        w: number,
        h: number,
        platform = false,
    ) {
        const collider = world.createCollider(
            ColliderDesc.cuboid(w / 2, h / 2).setTranslation(
                x + w / 2,
                y + h / 2,
            ),
        );
        if (platform) glidePassable.add(collider.handle);
        this.add
            .rectangle(x, y, w, h, platform ? 0x8d6e63 : 0x4e5d6c)
            .setOrigin(0);
    }

    update(_time: number, _delta: number) {
        const world = this.world;
        if (!world) return;
        // Keep the lesson text centred and wrapped when the screen resizes / rotates.
        const w = this.scale.width;
        if (this.label.x !== w / 2) {
            this.label.setX(w / 2).setWordWrapWidth(w - 60);
        }
        const dt = Math.min(this.game.loop.rawDelta, 1000 / 30) / 1000;

        const lesson = this.lessons[this.step];
        if (lesson) {
            const skip = this.touch ? "" : "   (ENTER to skip)";
            this.label.setText(
                `${this.step + 1}/${this.lessons.length}  ` +
                    (this.touch ? lesson.touch : lesson.keys) +
                    skip,
            );
            if (lesson.done()) {
                this.guide.celebrate(this.player.physics.position);
                this.step++;
                this.checkTutorialComplete();
            }
        } else {
            this.label.setText("You're ready!");
        }

        this.rockets.update(dt);
        const input = this.controls.read();
        this.player.update(dt, input);
        this.dummy.update(dt, {
            horizontal: 0,
            jump: false,
            isGliding: false,
            isShooting: false,
            aim: { x: 0, y: 0 },
            mouse: this.player.physics.position,
        });
        world.step();
        this.player.sync();
        this.dummy.sync();
        this.pickups.update(dt, [this.player]);
        this.guide.update(
            dt,
            this.lessons[this.step],
            this.player.physics.position,
            input,
        );

        if (lesson?.action === "steer") this.updateRings();

        // Fell in the gap: back to this lesson's start, no death.
        if (this.player.physics.position.y > FALL_Y) {
            const c = (lesson ?? this.lessons[this.lessons.length - 1])
                .checkpoint;
            this.player.physics.teleport(c.x, c.y);
        }
    }
}
