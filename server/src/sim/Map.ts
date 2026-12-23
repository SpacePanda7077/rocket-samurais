import { ColliderDesc, World } from "@dimforge/rapier2d-compat";
import { glidePassable } from "./Collision";

type P = { x: number; y: number };

type TiledObj = {
    name?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rotation?: number;
    polygon?: P[];
};

export interface TiledMap {
    width: number;
    height: number;
    tilewidth: number;
    tileheight: number;
    layers: { name: string; objects?: TiledObj[] }[];
}

const SOLID = ["ground"];
const SOLID_MIN_THICKNESS = 32;

/** Turns the "colliders" layer of a Tiled map into Rapier colliders. */
export function loadMap(world: World, map: TiledMap) {
    const objects = (name: string) =>
        map.layers.find((l) => l.name === name)?.objects ?? [];

    for (const o of objects("colliders")) {
        const ox = o.x ?? 0;
        const oy = o.y ?? 0;
        const rot = ((o.rotation ?? 0) * Math.PI) / 180;
        const cos = Math.cos(rot);
        const sin = Math.sin(rot);
        const solid = SOLID.includes((o.name ?? "").toLowerCase());
        let desc: ColliderDesc | null = null;

        if (o.polygon && o.polygon.length >= 3) {
            desc = ColliderDesc.convexHull(
                new Float32Array(
                    o.polygon.flatMap((p) => [
                        ox + p.x * cos - p.y * sin,
                        oy + p.x * sin + p.y * cos,
                    ]),
                ),
            );
        } else if ((o.width ?? 0) > 0 && (o.height ?? 0) > 0) {
            const w = o.width as number;
            let h = o.height as number;
            if (solid && h < SOLID_MIN_THICKNESS) h = SOLID_MIN_THICKNESS;
            desc = ColliderDesc.cuboid(w / 2, h / 2)
                .setTranslation(
                    ox + (w / 2) * cos - (h / 2) * sin,
                    oy + (w / 2) * sin + (h / 2) * cos,
                )
                .setRotation(rot);
        }
        if (!desc) continue;

        const collider = world.createCollider(desc);
        if (!solid) glidePassable(world).add(collider.handle);
    }

    /** Point objects of a layer, without duplicates. */
    const points = (name: string) => {
        const out: { name: string; x: number; y: number }[] = [];
        for (const o of objects(name)) {
            const x = o.x ?? 0;
            const y = o.y ?? 0;
            if (!out.some((q) => q.x === x && q.y === y))
                out.push({ name: o.name ?? "", x, y });
        }
        return out;
    };

    return {
        widthInPixels: map.width * map.tilewidth,
        heightInPixels: map.height * map.tileheight,
        spawns: points("spawn-points"),
        powerups: points("powerups"),
    };
}
