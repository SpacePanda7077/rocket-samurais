import type { RocketKind } from "./Powerups";

/** One-off things clients turn into sounds and effects. */
export type GameEvent =
    | { type: "fire"; x: number; y: number; kind: RocketKind }
    | { type: "explode"; x: number; y: number; kind: RocketKind; radius: number }
    | { type: "split" | "absorb"; x: number; y: number }
    | { type: "zap"; x: number; y: number; tx: number; ty: number }
    | { type: "pickup" | "use"; id: string; item: string }
    | { type: "damage"; id: string; amount: number }
    | { type: "death"; id: string };

export type Emit = (event: GameEvent) => void;
