import { schema, t, type SchemaType } from "@colyseus/schema";

export const PlayerState = schema({
    color: t.number(),
    /** Cosmetics (ids from sim/cosmetics.ts) shown to the other player. */
    skin: t.string(),
    roadStyle: t.string(),
    x: t.number(),
    y: t.number(),
    tilt: t.number(),
    aimAngle: t.number(),
    facing: t.number(),
    anim: t.string(),
    health: t.number(),
    energy: t.number(),
    dead: t.boolean(),
    frozen: t.boolean(),
    /** 0 = no shield, 1 = full strength */
    shield: t.number(),
    rocket: t.string(),
    ammo: t.number(),
    road: t.string(),
    items: t.array("string"),
    score: t.number(),
    /** Pressed "play again" on the end screen. */
    ready: t.boolean(),
}, "PlayerState");

export const RocketState = schema({
    x: t.number(),
    y: t.number(),
    angle: t.number(),
    kind: t.string(),
}, "RocketState");

export const PickupState = schema({
    x: t.number(),
    y: t.number(),
    active: t.boolean(),
}, "PickupState");

export const GameState = schema({
    players: t.map(PlayerState),
    rockets: t.map(RocketState),
    pickups: t.array(PickupState),
    timeLeft: t.number(),
    over: t.boolean(),
    /** "searching" (waiting for an opponent), "playing" or "over". */
    phase: t.string(),
    /** A private room made with "play with friends": nobody is matched in, no bot. */
    friends: t.boolean(),
    /** Seconds until a bot is added while searching. */
    searchLeft: t.number(),
    /** Goes up every time a new match starts. */
    match: t.number(),
}, "GameState");
export type GameState = SchemaType<typeof GameState>;
