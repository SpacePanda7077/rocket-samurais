import type { World } from "@dimforge/rapier2d-compat";

const sets = new WeakMap<World, Set<number>>();

/**
 * Handles of the colliders in THIS world that players pass through while
 * gliding. Per world, so two Colyseus rooms never mix their handles.
 */
export function glidePassable(world: World) {
    let set = sets.get(world);
    if (!set) sets.set(world, (set = new Set()));
    return set;
}
