import { defineRoom, defineServer } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { GameRoom } from "./rooms/GameRoom";

const server = defineServer({
    rooms: { rocket: defineRoom(GameRoom) },
    transport: new WebSocketTransport(),
});
//server.simulateLatency(80);
const port = Number(process.env.PORT ?? 2567);
server
    .listen(port)
    .then(() => console.log(`Listening on ws://localhost:${port}`));
