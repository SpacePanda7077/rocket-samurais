import { Cameras, Math as PMath } from "phaser";

type P = { x: number; y: number };
/** Returns where a character is, or null when it should be ignored (dead). */
type Locator = () => P | null;

export interface GameCameraOptions {
    /**
     * How many world pixels tall the screen shows at normal zoom. Smaller =
     * bigger characters. Default: 420 on phones, 720 on desktop.
     */
    viewHeight?: number;
    /** Furthest zoom out, as a fraction of normal zoom (0.75 = 25% smaller). */
    minZoomRatio?: number;
    /** Free space kept around characters, as a fraction of viewHeight. */
    paddingRatio?: number;
    /** How fast the camera catches up, per second (higher = snappier). */
    smoothing?: number;
    /** The camera never shows anything outside this rectangle (when it fits). */
    bounds?: { x: number; y: number; width: number; height: number };
}

/**
 * A camera that follows the main character and keeps the others in view
 * while they are close enough:
 *  - it centres on the main character,
 *  - slides over just enough to keep the others in view,
 *  - and zooms out, up to a limit, when they are far apart.
 *
 * Don't use camera.startFollow() or camera.setBounds() together with it:
 * pass `bounds` here instead (Phaser's own bounds fight with zooming out).
 *
 *   cam = new GameCamera(this.cameras.main, { bounds });
 *   cam.follow(() => player.position);
 *   cam.addTarget(() => bot.position);
 *   cam.snap();            // once, so the first frame is already framed
 *   cam.update(dt);        // every frame, after world.step()
 */
export class GameCamera {
    viewHeight: number;
    minZoomRatio: number;
    paddingRatio: number;
    smoothing: number;
    bounds?: { x: number; y: number; width: number; height: number };

    private main?: Locator;
    private others: Locator[] = [];

    // Current (smoothed) camera state.
    private cx = 0;
    private cy = 0;
    private zoom = 1;
    private ready = false;

    constructor(
        private camera: Cameras.Scene2D.Camera,
        options: GameCameraOptions = {},
    ) {
        const mobile = !camera.scene.sys.game.device.os.desktop;
        this.viewHeight = options.viewHeight ?? (mobile ? 420 : 720);
        this.minZoomRatio = options.minZoomRatio ?? (mobile ? 0.75 : 0.5);
        this.paddingRatio = options.paddingRatio ?? (mobile ? 0.18 : 0.22);
        this.smoothing = options.smoothing ?? 6;
        this.bounds = options.bounds;

        // Phaser's own bounds would clamp the camera when zoomed out.
        camera.removeBounds();
        camera.stopFollow();
    }

    /** The character the camera follows. */
    follow(locator: Locator) {
        this.main = locator;
    }

    /** A character that must always stay on screen. */
    addTarget(locator: Locator) {
        this.others.push(locator);
    }

    /** Jump straight to the framing for this frame (no smoothing). */
    snap() {
        this.compute(0, true);
    }

    /** Call every frame. dtSec = delta / 1000. */
    update(dtSec: number) {
        this.compute(dtSec, !this.ready);
    }

    // ----------------------------------------------------------------------

    private compute(dtSec: number, instant: boolean) {
        const cam = this.camera;
        const w = cam.width;
        const h = cam.height;

        const mainPos = this.main?.() ?? null;
        const pts: P[] = [];
        if (mainPos) pts.push(mainPos);
        for (const o of this.others) {
            const p = o();
            if (p) pts.push(p);
        }
        // Nobody to show: keep the camera where it is.
        if (pts.length === 0) return;

        // Box around everyone.
        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
            minX = Math.min(minX, p.x);
            maxX = Math.max(maxX, p.x);
            minY = Math.min(minY, p.y);
            maxY = Math.max(maxY, p.y);
        }

        // Zoom: normal, unless the box (plus padding) doesn't fit.
        // Worked out every frame, so rotating or resizing just works.
        const maxZoom = h / this.viewHeight;
        const minZoom = maxZoom * this.minZoomRatio;
        const pad = this.viewHeight * this.paddingRatio;
        const fit = Math.min(
            w / (maxX - minX + pad * 2),
            h / (maxY - minY + pad * 2),
        );
        const targetZoom = PMath.Clamp(fit, minZoom, maxZoom);

        // Centre: on the main character, pushed over just enough that the box
        // stays inside the view. If it can't fit, stay on the main character.
        const halfW = Math.max(0, w / (2 * targetZoom) - pad);
        const halfH = Math.max(0, h / (2 * targetZoom) - pad);
        const boxCx = (minX + maxX) / 2;
        const boxCy = (minY + maxY) / 2;
        const baseX = mainPos ? mainPos.x : boxCx;
        const baseY = mainPos ? mainPos.y : boxCy;

        const loX = maxX - halfW;
        const hiX = minX + halfW;
        const loY = maxY - halfH;
        const hiY = minY + halfH;
        const blend = this.viewHeight * 0.15;
        const targetX = this.fitCentre(baseX, loX, hiX, blend);
        const targetY = this.fitCentre(baseY, loY, hiY, blend);

        // Ease towards it (frame-rate independent).
        if (instant) {
            this.cx = targetX;
            this.cy = targetY;
            this.zoom = targetZoom;
            this.ready = true;
        } else {
            const k = 1 - Math.exp(-this.smoothing * dtSec);
            this.cx += (targetX - this.cx) * k;
            this.cy += (targetY - this.cy) * k;
            this.zoom += (targetZoom - this.zoom) * k;
        }

        this.keepInsideBounds(w, h);

        cam.setZoom(this.zoom);
        cam.centerOn(this.cx, this.cy);
    }

    /**
     * Where to put the centre so everyone stays in view: the main character's
     * position, pushed into [lo, hi] (the centres that keep the whole box on
     * screen). While zooming, the box fits only just, so lo and hi are almost
     * equal, and a hard "fits / doesn't fit" switch there flips back and forth
     * every frame. Instead, the more the box overflows, the more the answer
     * slides from "keep everyone in view" to "stay on the main character",
     * so it changes smoothly.
     */
    private fitCentre(base: number, lo: number, hi: number, blend: number) {
        if (lo <= hi) return PMath.Clamp(base, lo, hi);
        const overflow = PMath.Clamp((lo - hi) / blend, 0, 1);
        const squeezed = PMath.Clamp(base, hi, lo);
        return squeezed + (base - squeezed) * overflow;
    }

    /** Keep the view inside the map; if the view is bigger than the map, centre it. */
    private keepInsideBounds(w: number, h: number) {
        const b = this.bounds;
        if (!b) return;

        const viewW = w / this.zoom;
        const viewH = h / this.zoom;

        this.cx =
            viewW >= b.width
                ? b.x + b.width / 2
                : PMath.Clamp(
                      this.cx,
                      b.x + viewW / 2,
                      b.x + b.width - viewW / 2,
                  );
        this.cy =
            viewH >= b.height
                ? b.y + b.height / 2
                : PMath.Clamp(
                      this.cy,
                      b.y + viewH / 2,
                      b.y + b.height - viewH / 2,
                  );
    }
}
