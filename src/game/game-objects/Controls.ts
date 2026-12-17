import type { MoveInput } from "./player/Constants";

/**
 * Everything the player (or a bot) can ask for in one frame: your original
 * MoveInput plus the new buttons. The extras are optional, so anything that
 * only builds a plain MoveInput still works.
 */
export type FullInput = MoveInput & {
    /** Use the first item you are holding (pressed this frame). */
    useItem?: boolean;
    /** Use the item in this slot (0 = first), e.g. a tapped touch button. */
    useItemSlot?: number;
    /** World point the glide road heads for. Falls back to the mouse. */
    steer?: { x: number; y: number };
    /** Touch only: true while the aim stick is in use (or just fired). */
    aiming?: boolean;
};
