// Needs the server running (PORT=... to use another). Drives the client's Prediction with fake lag and checks it stays in step.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { init } from "../src/sim/rapier";
import { Client } from "@colyseus/sdk";
import { DT, Prediction } from "../src/client/Prediction";

await init();
const map = JSON.parse(readFileSync("assets/fez.json", "utf8"));
const LAG = Number(process.env.LAG ?? 60); // one way, ms
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const room = await new Client(`ws://localhost:${process.env.PORT ?? 2567}`).joinOrCreate<any>("rocket", { searchSeconds: 0.2 }); // alone: a bot arrives after 0.2 s
// NOBOT=1: an idle second player instead of a bot, so nobody shoots us.
if (process.env.NOBOT) {
    const idle = await new Client(`ws://localhost:${process.env.PORT ?? 2567}`).joinById<any>(room.roomId);
    idle.onMessage("events", () => {}); idle.onMessage("me", () => {});
}
const net = new Prediction(map, room.sessionId);
const corrections: number[] = [];
room.onMessage("events", () => {});
room.onMessage("me", (snap: any) => {
    setTimeout(() => { const o = net.reconcile(snap); corrections.push(o); if (o > 2 && process.env.DBG) console.log("off", o.toFixed(1), "seq", snap.seq, "t", t, "grind", !!snap.player.grindAt, "air", snap.player.physics.airLocked, "vy", snap.player.physics.velocity.y.toFixed(0), "pend"); }, LAG); // late arrival
});

const me = () => room.state.players.get(room.sessionId);
let t = 0;
const end = Date.now() + 8000;
let last = Date.now();
while (Date.now() < end) {
    const now = Date.now();
    for (; now - last >= DT * 1000; last += DT * 1000) {
        if (!net.ready) continue;
        t++;
        const p = net.player.physics.position;
        const input = {
            horizontal: Math.floor(t / 90) % 2 ? -1 : 1,
            jump: t % 100 === 0,
            isGliding: t % 240 > 120,
            isShooting: false,
            aim: { x: 0, y: 0 },
            mouse: { x: p.x + 300, y: p.y - 80 },
        };
        const seq = net.step(input);
        setTimeout(() => room.send("input", {
            seq, horizontal: input.horizontal, jump: input.jump, glide: input.isGliding,
            shoot: false, aimX: input.mouse.x, aimY: input.mouse.y,
        }), LAG);
    }
    await wait(2);
}
await wait(LAG * 3 + 300);
const settled = corrections.slice(10);
const big = settled.filter((c) => c > 2).length;
console.log(`lag ${LAG}ms: ${corrections.length} reconciles, ${big} corrections over 2px, worst ${Math.max(...settled).toFixed(1)}px`);
console.log("ready", net.ready, "t", t, "reconciles", corrections.length);
assert.ok(net.ready && corrections.length > 100);
assert.ok(big / settled.length < 0.1, "prediction should almost always agree with the server");
console.log("predict OK; server y", me().y.toFixed(0), "x", me().x.toFixed(0), "| predicted", net.player.physics.position.x.toFixed(0), net.player.physics.position.y.toFixed(0));
process.exit(0);
