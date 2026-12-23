import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { init } from "@dimforge/rapier2d-compat";
import { GameWorld } from "../src/sim/GameWorld";
import { POWERUPS } from "../src/sim/Powerups";

await init();
const map = JSON.parse(readFileSync("assets/fez.json", "utf8"));
const DT = 1 / 60;
const make = () => new GameWorld(map, [{ id: "a" }, { id: "b" }]);
const run = (g: GameWorld, seconds: number) => {
    for (let i = 0; i < seconds * 60; i++) g.step(DT, new Map());
};
const shootAt = (g: GameWorld, kind: "normal" | "ice" | "electric") => {
    const a = g.players.get("a")!, b = g.players.get("b")!;
    const t = b.physics.position;
    g.rockets.fire({ x: t.x, y: t.y - 100 }, Math.PI / 2, 0, a.physics.collider, kind, 0);
    run(g, 0.6);
};

// players land on the map
let g = make();
run(g, 2);
for (const p of g.players.values()) assert.ok(p.physics.isOnFloor, `${p.id} on floor`);

shootAt(g, "ice");
assert.ok(g.players.get("b")!.isFrozen, "ice freezes");
run(g, 3);
assert.ok(!g.players.get("b")!.isFrozen, "ice thaws");

const b = g.players.get("b")!;
shootAt(g, "electric");
assert.ok(b.energy < b.maxEnergy, "electric drains");

b.collect(POWERUPS.find((p) => p.id === "shield")!);
run(g, 4);
const health = b.health;
shootAt(g, "normal");
assert.ok(b.shieldRatio > 0 && b.shieldRatio < 1, "shield weakens");
assert.ok(b.health >= health, "shield blocks damage");
g.destroy();

// two worlds side by side stay separate, and bots play a full match
const one = new GameWorld(map, [{ id: "x", bot: true }, { id: "y", bot: true }]);
const two = new GameWorld(map, [{ id: "x", bot: true }, { id: "y", bot: true }]);
const seen = new Set<string>();
for (let i = 0; i < 121 * 60; i++) {
    one.step(DT, new Map());
    two.step(DT, new Map());
    for (const e of one.drainEvents()) seen.add(e.type);
    two.drainEvents();
    for (const p of one.players.values()) assert.ok(Number.isFinite(p.physics.position.x));
}
assert.ok(one.over && two.over);
console.log("sim OK", [...seen].join(","), Object.fromEntries(one.scores));
