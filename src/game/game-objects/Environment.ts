import { GameObjects, Math as PMath, Scene } from "phaser";

/**
 * A layer drawn in SCREEN pixels: it ignores camera scroll and zoom, so
 * weather and clouds always cover the whole screen.
 */
abstract class ScreenLayer {
    protected g: GameObjects.Graphics;

    constructor(
        protected scene: Scene,
        depth: number,
    ) {
        this.g = scene.add.graphics().setScrollFactor(0).setDepth(depth);
    }

    protected get width() {
        return this.scene.cameras.main.width;
    }

    protected get height() {
        return this.scene.cameras.main.height;
    }

    /** Cancel the camera zoom, then clear for this frame. */
    protected begin() {
        const z = this.scene.cameras.main.zoom;
        this.g
            .setScale(1 / z)
            .setPosition(
                (this.width / 2) * (1 - 1 / z),
                (this.height / 2) * (1 - 1 / z),
            );
        this.g.clear();
    }

    destroy() {
        this.g.destroy();
    }
}

interface Cloud {
    x: number;
    /** 0..1 of the screen height, so rotating the phone keeps them in place. */
    y: number;
    w: number;
    h: number;
    speed: number;
    alpha: number;
}

/** Simple rounded-rectangle clouds drifting from right to left. */
export class Clouds extends ScreenLayer {
    private clouds: Cloud[] = [];

    constructor(scene: Scene, count = 6, depth = -90) {
        super(scene, depth);
        for (let i = 0; i < count; i++) {
            // Spread across the screen at the start.
            this.clouds.push(this.make((i / count) * this.width));
        }
    }

    private make(x: number): Cloud {
        const w = PMath.Between(90, 220);
        return {
            x,
            y: PMath.FloatBetween(0.05, 0.45),
            w,
            h: w * PMath.FloatBetween(0.25, 0.4),
            speed: PMath.FloatBetween(8, 22), // pixels per second
            alpha: PMath.FloatBetween(0.45, 0.8),
        };
    }

    update(dt: number) {
        this.begin();
        for (let i = 0; i < this.clouds.length; i++) {
            let c = this.clouds[i];
            c.x -= c.speed * dt;
            // Gone off the left: come back from the right.
            if (c.x + c.w < 0) {
                c = this.clouds[i] = this.make(
                    this.width + PMath.Between(0, 150),
                );
            }
            this.g.fillStyle(0xffffff, c.alpha);
            this.g.fillRoundedRect(c.x, c.y * this.height, c.w, c.h, c.h / 2);
        }
    }
}

export type WeatherKind = "rain" | "snow";

interface Drop {
    x: number;
    y: number;
    speed: number;
    size: number;
    phase: number;
}

/** Falling rain or snow. */
export class Weather extends ScreenLayer {
    private drops: Drop[] = [];
    private time = 0;

    constructor(
        scene: Scene,
        private kind: WeatherKind = "rain",
        /** Particles on a 1280x720 screen; smaller screens get fewer. */
        private density = kind === "rain" ? 220 : 140,
        depth = 150,
    ) {
        super(scene, depth);
    }

    /** Switch between rain and snow while playing. */
    setKind(kind: WeatherKind) {
        this.kind = kind;
        this.density = kind === "rain" ? 220 : 140;
        this.drops = [];
    }

    private make(y: number): Drop {
        const rain = this.kind === "rain";
        return {
            x: PMath.FloatBetween(0, this.width),
            y,
            speed: rain ? PMath.Between(550, 800) : PMath.Between(40, 90),
            size: rain ? PMath.Between(10, 18) : PMath.FloatBetween(1.5, 3.5),
            phase: PMath.FloatBetween(0, Math.PI * 2),
        };
    }

    update(dt: number) {
        this.begin();
        this.time += dt;

        // Match the particle count to the screen size.
        const wanted = Math.round(
            this.density *
                Math.min(1.5, (this.width * this.height) / (1280 * 720)),
        );
        while (this.drops.length < wanted) {
            this.drops.push(this.make(PMath.FloatBetween(0, this.height)));
        }
        this.drops.length = wanted;

        const rain = this.kind === "rain";
        if (rain) this.g.lineStyle(1.5, 0xaecbff, 0.6);
        else this.g.fillStyle(0xffffff, 0.85);

        for (const d of this.drops) {
            d.y += d.speed * dt;
            // Both drift left, like the clouds. Snow also sways.
            d.x -=
                (rain
                    ? d.speed * 0.15
                    : 15 + Math.sin(this.time * 2 + d.phase) * 25) * dt;

            if (d.y > this.height) Object.assign(d, this.make(-20));
            if (d.x < -20) d.x += this.width + 40;
            if (d.x > this.width + 20) d.x -= this.width + 40;

            if (rain)
                this.g.lineBetween(d.x, d.y, d.x - d.size * 0.15, d.y + d.size);
            else this.g.fillCircle(d.x, d.y, d.size);
        }
    }
}

interface Puff {
    img: GameObjects.Image;
    x: number;
    y: number;
    vx: number;
    vy: number;
    age: number;
    life: number;
    size: number;
    alpha: number;
}

interface Speck {
    x: number;
    y: number;
    speed: number;
    size: number;
    phase: number;
}

const PUFF_KEY = "env-puff";

/** Aftermath of a battle: rolling smoke, blowing dust and glowing embers. */
export class WarHaze extends ScreenLayer {
    private smoke: GameObjects.Container;
    private puffs: Puff[] = [];
    private dust: Speck[] = [];
    private embers: Speck[] = [];
    private time = 0;

    /** intensity: 0.5 = light, 1 = normal, 1.5 = heavy. */
    constructor(
        scene: Scene,
        private intensity = 1,
        depth = 140,
    ) {
        super(scene, depth);
        this.makeTexture();
        this.smoke = scene.add
            .container(0, 0)
            .setScrollFactor(0)
            .setDepth(depth - 1);

        for (let i = 0; i < Math.round(22 * intensity); i++) {
            const img = scene.add.image(0, 0, PUFF_KEY);
            this.smoke.add(img);
            const puff = { img } as Puff;
            this.resetPuff(puff);
            puff.age = Math.random() * puff.life; // don't all start together
            this.puffs.push(puff);
        }
        for (let i = 0; i < Math.round(90 * intensity); i++) {
            this.dust.push(this.speck(40, 140, 1, 3));
        }
        for (let i = 0; i < Math.round(18 * intensity); i++) {
            this.embers.push(this.speck(20, 60, 1, 2.5));
        }
    }

    /** A soft round blob, drawn once, so smoke needs no image file. */
    private makeTexture() {
        if (this.scene.textures.exists(PUFF_KEY)) return;
        const canvas = this.scene.textures.createCanvas(PUFF_KEY, 128, 128)!;
        const ctx = canvas.getContext();
        const fade = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
        fade.addColorStop(0, "rgba(255,255,255,1)");
        fade.addColorStop(0.5, "rgba(255,255,255,0.5)");
        fade.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = fade;
        ctx.fillRect(0, 0, 128, 128);
        canvas.refresh();
    }

    private resetPuff(p: Puff) {
        p.x = PMath.FloatBetween(0, this.width * 1.2);
        p.y = this.height * PMath.FloatBetween(0.55, 1.05); // low on the screen
        p.vx = PMath.FloatBetween(-35, -12);
        p.vy = PMath.FloatBetween(-18, -4);
        p.age = 0;
        p.life = PMath.FloatBetween(7, 14);
        p.size =
            PMath.FloatBetween(0.2, 0.45) * Math.min(this.width, this.height);
        p.alpha = PMath.FloatBetween(0.25, 0.5);
        p.img
            .setTint(PMath.RND.pick([0x2b2b2b, 0x4a4541, 0x6b625a]))
            .setRotation(PMath.FloatBetween(0, Math.PI * 2));
    }

    private speck(
        minSpeed: number,
        maxSpeed: number,
        minSize: number,
        maxSize: number,
    ): Speck {
        return {
            x: PMath.FloatBetween(0, this.width),
            y: PMath.FloatBetween(0, this.height),
            speed: PMath.FloatBetween(minSpeed, maxSpeed),
            size: PMath.FloatBetween(minSize, maxSize),
            phase: PMath.FloatBetween(0, Math.PI * 2),
        };
    }

    private wrap(s: Speck) {
        const w = this.width;
        const h = this.height;
        if (s.x < -5) s.x += w + 10;
        if (s.x > w + 5) s.x -= w + 10;
        if (s.y < -5) s.y += h + 10;
        if (s.y > h + 5) s.y -= h + 10;
    }

    update(dt: number) {
        this.begin();
        this.smoke.setScale(this.g.scaleX).setPosition(this.g.x, this.g.y);
        this.time += dt;
        // Wind comes in gusts.
        const gust = 1 + Math.sin(this.time * 0.6) * 0.5;

        for (const p of this.puffs) {
            p.age += dt;
            if (p.age >= p.life) this.resetPuff(p);
            p.x += p.vx * gust * dt;
            p.y += p.vy * dt;
            const k = p.age / p.life;
            const size = p.size * (0.7 + k); // smoke spreads as it ages
            p.img.rotation += 0.05 * dt;
            p.img
                .setPosition(p.x, p.y)
                .setDisplaySize(size, size)
                .setAlpha(p.alpha * Math.sin(k * Math.PI)); // fade in and out
        }

        this.g.fillStyle(0xc2a878, 0.55);
        for (const d of this.dust) {
            d.x -= d.speed * gust * dt;
            d.y += Math.sin(this.time * 2 + d.phase) * 18 * dt;
            this.wrap(d);
            this.g.fillRect(d.x, d.y, d.size * 1.8, d.size);
        }

        for (const e of this.embers) {
            e.x += (Math.sin(this.time * 3 + e.phase) * 20 - 15) * dt;
            e.y -= e.speed * dt;
            this.wrap(e);
            const flicker = 0.5 + 0.5 * Math.sin(this.time * 9 + e.phase);
            this.g.fillStyle(0xff7a2a, 0.4 + 0.6 * flicker);
            this.g.fillCircle(e.x, e.y, e.size);
        }
    }

    destroy() {
        this.smoke.destroy();
        super.destroy();
    }
}
