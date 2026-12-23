# Rocket Samurais: Colyseus server

The game simulation without Phaser. The server is authoritative; a client only sends input and draws.

    npm install
    npm run dev          # ws://localhost:2567, room name "rocket"
    npm test             # headless simulation test
    npm run test:room    # real client test (server must be running)

## Layout
- `src/sim/` movement, roads, rockets, power-ups, bot, map colliders. No Colyseus in here.
- `src/rooms/` the room and the synced state.
- `assets/fez.json` your Tiled map (colliders, spawn points, power-up spots).

## Joining
    const room = await client.joinOrCreate("rocket");            // bot fills the empty slot
    const room = await client.joinOrCreate("rocket", { bot: false });

The `bot` option is taken from whoever creates the room. A match restarts when someone joins or leaves, and 8 s after it ends.

## Client prediction and reconciliation
`src/client/Prediction.ts` runs the same movement code as the server in the browser. Every 60 Hz tick the client sends a numbered `input` and predicts it at once. The server applies one input per tick and, 30 times a second, sends `"me"` (its state, all roads and the last input it used). The client rewinds to that state, replays the inputs the server hasn't seen and fades any difference away. A client can only claim back ticks in which it was starved, so it cannot speed-hack. `npm run test:predict` checks it against a running server with fake lag.

## Friends rooms and cosmetics
- `client.create("rocket", { friends: true })` makes a private room: strangers are never matched into it and no bot joins. Share `?room=<roomId>` and the other player opens it with `client.joinById(roomId)`. A room holds two players.
- On join a client may send `skin` and `road` (ids from `src/sim/cosmetics.ts`). Unknown ids fall back to the defaults. They are only for show: the server copies them into `players[id].skin` and `.roadStyle` so the opponent can draw them.

## Client to server
    room.send("input", { seq, horizontal: -1 | 0 | 1, jump: true, glide: false, shoot: false, aimX, aimY, steerX?, steerY? });

`aimX` / `aimY` are world coordinates and also steer the glide road. Send one per tick, with `seq` going up by 1.

## Server to client
- `room.state`: `players` (keyed by sessionId, or "bot"), `rockets`, `pickups`, `timeLeft`, `over`. See `src/rooms/schema.ts`.
- message `"events"`: one-off things for sounds and effects (`src/sim/events.ts`).
- message `"me"` (30 per second, to its owner only): used by `Prediction.reconcile()`.

## Not included
- Rendering, sounds, camera, HUD, touch controls, the menu and the tutorial: these belong in your client.
- Client-side prediction and interpolation.
- Everyone gets aim assist 0.6 (the Phaser build gave touch devices 0.8).
