export const JUMP_HEIGHT = 80;
export const JUMP_TIME_TO_PEAK = 0.5;
export const JUMP_TIME_TO_DESCENT = 0.6;
export const MAX_FALL_SPEED = 1200;
export const MOVE_SPEED = 300;

export interface MoveInput {
    /** -1 = left, 0 = none, 1 = right */
    horizontal: number;
    /** True only on the frame jump was pressed. */
    jump: boolean;
    isGliding: boolean;
    isShooting: boolean;
    aim: { x: number; y: number };
    mouse: { x: number; y: number };
}
