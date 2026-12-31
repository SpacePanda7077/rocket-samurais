// Speed test:  npx tsx test/load.ts ws://IP:2567 [matches] [seconds]
import { Client } from "@colyseus/sdk";

const url = process.argv[2] ?? "ws://localhost:2567";
const matches = Number(process.argv[3] ?? 1);
const seconds = Number(process.argv[4] ?? 30);
const pings: number[] = [];
const delays: number[] = []; // input sent -> server says it has used it
let drops = 0;
let done = false;
const rooms: any[] = [];

function play(room: any) {
    rooms.push(room);
    const sent = new Map<number, number>();
    let seq = 0;
    let acked = 0;
    let horizontal = 1;
    room.onMessage("me", (m: any) => {
        for (; acked < m.seq; ) {
            const at = sent.get(++acked);
            if (at) delays.push(performance.now() - at);
            sent.delete(acked);
        }
    });
    room.onMessage("events", () => {});
    room.onMessage("opponentLeft", () => {});
    const input = setInterval(() => {
        if (Math.random() < 0.02) horizontal = -horizontal;
        sent.set(++seq, performance.now());
        room.send("input", {
            seq, horizontal, jump: Math.random() < 0.03, glide: false,
            shoot: Math.random() < 0.02, aimX: Math.random() * 1000, aimY: Math.random() * 600,
        });
    }, 1000 / 60);
    const ping = setInterval(() => room.ping((ms: number) => pings.push(ms)), 1000);
    room.onLeave(() => {
        if (!done) drops++;
        clearInterval(input);
        clearInterval(ping);
    });
}

for (let i = 0; i < matches; i++) {
    const first = await new Client(url).create("rocket", { bot: false, matchSeconds: seconds + 60 });
    play(first);
    play(await new Client(url).joinById(first.roomId));
}
console.log(`${matches} match(es) running for ${seconds}s...`);
await new Promise((r) => setTimeout(r, seconds * 1000));
done = true;

const show = (name: string, list: number[]) => {
    list.sort((a, b) => a - b);
    const at = (p: number) => list[Math.floor((list.length - 1) * p)]?.toFixed(0);
    console.log(`${name}: typical ${at(0.5)} ms, 95% under ${at(0.95)} ms, worst ${at(1)} ms`);
};
show("Ping       ", pings);
show("Input delay", delays);
console.log(`Dropped connections: ${drops}`);
process.exit(0);
