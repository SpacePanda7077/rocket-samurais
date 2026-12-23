// Start the server first (PORT=... to use another port), then: npm run test:room
import assert from "node:assert/strict";
import { Client } from "@colyseus/sdk";

const client = new Client(`ws://localhost:${process.env.PORT ?? 2567}`);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quiet = (room: any) => { room.onMessage("events", () => {}); room.onMessage("me", () => {}); room.onMessage("opponentLeft", () => {}); return room; };
const humans = (room: any) => [...room.state.players.keys()].filter((id: string) => id !== "bot");

// 1. Alone: wait for an opponent first, and only get a bot when the timer runs out.
const solo = quiet(await client.joinOrCreate<any>("rocket", { searchSeconds: 2 }));
await wait(600);
assert.equal(solo.state.phase, "searching");
assert.equal(solo.state.players.size, 0, "nothing is simulated while searching");
assert.ok(solo.state.searchLeft > 0.5 && solo.state.searchLeft < 2);
await wait(2000);
assert.equal(solo.state.phase, "playing");
assert.ok(solo.state.players.has("bot"), "bot joined when the timer ended");
assert.ok(solo.state.players.get("bot").color > 0, "bot has its own colour");
await solo.leave();

// 2. Two people: a real match starts at once, no bot. Rematch needs BOTH of them.
const opts = { searchSeconds: 30, matchSeconds: 2 };
const a = quiet(await client.create<any>("rocket", opts));
await wait(300);
assert.equal(a.state.phase, "searching");
const b = quiet(await client.joinById<any>(a.roomId));
await wait(500);
assert.equal(a.state.phase, "playing");
assert.equal(a.state.players.size, 2);
assert.ok(!a.state.players.has("bot"));
const match = a.state.match;
await wait(2500);
assert.equal(a.state.phase, "over");

a.send("rematch");
await wait(300);
assert.equal(a.state.phase, "over", "one player cannot start the rematch alone");
assert.equal(a.state.players.get(a.sessionId).ready, true);
await wait(9000); // the old build restarted by itself after 8 s
assert.equal(b.state.phase, "over", "no automatic restart for the other player");
b.send("rematch");
await wait(500);
assert.equal(a.state.phase, "playing");
assert.equal(a.state.match, match + 1);
assert.equal(a.state.players.get(a.sessionId).ready, false);

// 3. If one leaves, the other goes back to searching.
await b.leave();
await wait(400);
assert.equal(a.state.phase, "searching");
await a.leave();
// 4. Friends room: private (strangers are never matched into it), no bot, joined by id.
const fa = quiet(await client.create<any>("rocket", { friends: true, searchSeconds: 1, skin: "rainbow", road: "lava" }));
await wait(300);
assert.equal(fa.state.friends, true);
const stranger = quiet(await client.joinOrCreate<any>("rocket", { searchSeconds: 30 }));
assert.notEqual(stranger.roomId, fa.roomId, "Online never lands in a friends room");
await stranger.leave();
await wait(1500);
assert.equal(fa.state.phase, "searching", "no bot after the timer in a friends room");
const fb = quiet(await client.joinById<any>(fa.roomId, { skin: "nonsense", road: "gold" }));
await wait(500);
assert.equal(fa.state.phase, "playing");
assert.ok(!fa.state.players.has("bot"));
assert.equal(fa.state.players.get(fa.sessionId).skin, "rainbow");
assert.equal(fa.state.players.get(fa.sessionId).roadStyle, "lava");
assert.equal(fa.state.players.get(fb.sessionId).skin, "classic", "unknown skin falls back");
assert.equal(fb.state.players.get(fa.sessionId).roadStyle, "lava", "the friend sees my road style");
let full = false;
try { await client.joinById<any>(fa.roomId, {}); } catch { full = true; }
assert.ok(full, "a third person cannot join");
await fb.leave(); await fa.leave();
console.log("room OK");
process.exit(0);
