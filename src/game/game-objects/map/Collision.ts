/**
 * Handles of the colliders the player passes through WHILE GLIDING
 * (the platforms; "ground" is never in here).
 *
 * Mapbuilder fills it when it builds a map, Physics reads it every move.
 * Keep this file next to Mapbuilder.ts (../map/Collision from Physics).
 */
export const glidePassable = new Set<number>();
