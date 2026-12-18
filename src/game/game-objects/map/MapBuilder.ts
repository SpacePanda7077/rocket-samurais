import { Collider, ColliderDesc, World } from "@dimforge/rapier2d-compat";
import { GameObjects, Scene, Tilemaps } from "phaser";
import { glidePassable } from "./Collision";

type P = { x: number; y: number };

/** The bits of a Tiled object we use (rectangles and polygons). */
type TiledObj = {
    name?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rotation?: number; // degrees, clockwise, around the top-left corner
    polygon?: P[]; // points relative to (x, y)
};

export interface MapbuilderOptions {
    /**
     * Collider objects with these names are always solid. Every other
     * collider object is a platform: solid normally, but you pass through
     * it while gliding. Compared ignoring upper/lower case.
     */
    solidNames?: string[];
    /** Name of the Tiled object layer that holds the colliders. */
    colliderLayer?: string;
    /** Tileset name (as in Tiled) -> texture key. Missing = the tileset name. */
    tilesetImages?: Record<string, string>;
    /** Tile layers drawn IN FRONT of the player. All others are behind. */
    frontLayers?: string[];
    /**
     * Solid colliders thinner than this are made this thick, growing DOWN from
     * their top edge (thin floors are easy to fall through). 0 = leave as is.
     */
    solidMinThickness?: number;
    /** Draw every collider: always-solid in green, glide-through in blue. */
    debug?: boolean;
}

/**
 * Builds a level from a Tiled JSON map:
 *  - every tile layer is drawn,
 *  - every object in the "colliders" layer becomes a Rapier collider.
 *
 * Colliders named in `solidNames` (default: "ground") always block the player.
 * Every other collider is a platform: solid normally, but the player passes
 * through it while gliding (Physics checks the `glidePassable` set).
 *
 *   preload():  Mapbuilder.preload(this, "level1", "maps/level1.json", { fez: "fez.png" });
 *   create():   const map = new Mapbuilder(this, world);
 *               map.build("level1");
 */
export class Mapbuilder {
    private layers: Tilemaps.TilemapLayer[] = [];
    private tilemap: Tilemaps.Tilemap | null = null;
    private colliders: Collider[] = [];
    private debugGraphics: GameObjects.Graphics | null = null;

    private solidNames: string[];
    private colliderLayer: string;
    private tilesetImages: Record<string, string>;
    private frontLayers: string[];
    private solidMinThickness: number;
    private debug: boolean;

    /** Map size in pixels (for camera bounds). Valid after build(). */
    widthInPixels = 0;
    heightInPixels = 0;

    constructor(
        private scene: Scene,
        private world: World,
        options: MapbuilderOptions = {},
    ) {
        this.solidNames = (options.solidNames ?? ["ground"]).map((n) =>
            n.toLowerCase(),
        );
        this.colliderLayer = options.colliderLayer ?? "colliders";
        this.tilesetImages = options.tilesetImages ?? {};
        this.frontLayers = options.frontLayers ?? ["front", "upper-front"];
        this.solidMinThickness = options.solidMinThickness ?? 32;
        this.debug = options.debug ?? false;
    }

    /** Call from the scene's preload(). `tilesetImages` is texture key -> image url. */
    static preload(
        scene: Scene,
        key: string,
        jsonUrl: string,
        tilesetImages: Record<string, string>,
    ) {
        scene.load.tilemapTiledJSON(key, jsonUrl);
        for (const [textureKey, url] of Object.entries(tilesetImages)) {
            scene.load.image(textureKey, url);
        }
    }

    /** Builds the map that was loaded under `key`. Replaces any earlier map. */
    build(key: string) {
        this.clear();

        const map = this.scene.make.tilemap({ key });
        this.tilemap = map;
        this.widthInPixels = map.widthInPixels;
        this.heightInPixels = map.heightInPixels;

        // ---- tile layers ----
        const tilesets: Tilemaps.Tileset[] = [];
        for (const ts of map.tilesets) {
            const added = map.addTilesetImage(
                ts.name,
                this.tilesetImages[ts.name] ?? ts.name,
            );
            if (added) tilesets.push(added);
            else console.warn(`Mapbuilder: no image for tileset "${ts.name}"`);
        }

        const front = this.frontLayers.map((n) => n.toLowerCase());
        map.layers.forEach((data, i) => {
            const layer = map.createLayer(data.name, tilesets, 0, 0);
            if (!layer) return;
            // Behind the player in file order, or in front of it.
            layer.setDepth(
                front.includes(data.name.toLowerCase()) ? 10 : -10 + i,
            );
            this.layers.push(layer);
        });

        // ---- colliders ----
        const objects = (map.getObjectLayer(this.colliderLayer)?.objects ??
            []) as TiledObj[];
        if (this.debug) {
            this.debugGraphics = this.scene.add.graphics().setDepth(20);
        }
        for (const o of objects) this.addCollider(o);
    }

    /**
     * The point objects of a Tiled object layer, e.g. "spawn-points" or
     * "powerups". Duplicates (two points on the same spot) are removed.
     * Valid after build(); empty if the layer doesn't exist.
     */
    points(layerName: string): { name: string; x: number; y: number }[] {
        const objects = (this.tilemap?.getObjectLayer(layerName)?.objects ??
            []) as TiledObj[];
        const out: { name: string; x: number; y: number }[] = [];
        for (const o of objects) {
            const x = o.x ?? 0;
            const y = o.y ?? 0;
            if (out.some((q) => q.x === x && q.y === y)) continue;
            out.push({ name: o.name ?? "", x, y });
        }
        return out;
    }

    private addCollider(o: TiledObj) {
        const ox = o.x ?? 0;
        const oy = o.y ?? 0;
        const rot = ((o.rotation ?? 0) * Math.PI) / 180;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const solid = this.solidNames.includes((o.name ?? "").toLowerCase());

        let desc: ColliderDesc | null = null;
        let outline: P[] = [];

        if (o.polygon && o.polygon.length >= 3) {
            // Points are relative to (x, y) and turn around it.
            outline = o.polygon.map((p) => ({
                x: ox + p.x * cos - p.y * sin,
                y: oy + p.x * sin + p.y * cos,
            }));
            const flat = new Float32Array(outline.length * 2);
            outline.forEach((p, i) => {
                flat[i * 2] = p.x;
                flat[i * 2 + 1] = p.y;
            });
            desc = ColliderDesc.convexHull(flat);
        } else if ((o.width ?? 0) > 0 && (o.height ?? 0) > 0) {
            const w = o.width as number;
            let h = o.height as number;
            // Grow thin solid floors downwards so nothing slips through.
            if (solid && h < this.solidMinThickness) h = this.solidMinThickness;

            // Tiled turns rectangles around their top-left corner.
            const cx = ox + (w / 2) * cos - (h / 2) * sin;
            const cy = oy + (w / 2) * sin + (h / 2) * cos;
            desc = ColliderDesc.cuboid(w / 2, h / 2)
                .setTranslation(cx, cy)
                .setRotation(rot);

            outline = [
                { x: -w / 2, y: -h / 2 },
                { x: w / 2, y: -h / 2 },
                { x: w / 2, y: h / 2 },
                { x: -w / 2, y: h / 2 },
            ].map((p) => ({
                x: cx + p.x * cos - p.y * sin,
                y: cy + p.x * sin + p.y * cos,
            }));
        }

        if (!desc) {
            console.warn(
                `Mapbuilder: skipped collider "${o.name ?? ""}" (only rectangles and polygons are supported)`,
            );
            return;
        }

        // Everything is solid. Platforms are also registered as glide-through:
        // Physics ignores them while the player is gliding.
        const collider = this.world.createCollider(desc.setSensor(false));
        this.colliders.push(collider);
        if (!solid) glidePassable.add(collider.handle);

        if (this.debugGraphics) {
            this.debugGraphics.lineStyle(2, solid ? 0x00ff66 : 0x4ca6ff, 0.9);
            this.debugGraphics.strokePoints(outline, true, true);
        }
    }

    clear() {
        for (const c of this.colliders) {
            glidePassable.delete(c.handle);
            this.world.removeCollider(c, false);
        }
        this.colliders = [];

        for (const l of this.layers) l.destroy();
        this.layers = [];

        this.tilemap?.destroy();
        this.tilemap = null;

        this.debugGraphics?.destroy();
        this.debugGraphics = null;
    }

    destroy() {
        this.clear();
    }
}
