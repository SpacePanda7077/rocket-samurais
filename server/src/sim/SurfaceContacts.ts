import {
    Collider,
    KinematicCharacterController,
    Vector2,
} from "@dimforge/rapier2d-compat";

export type WallSide = -1 | 0 | 1;

/**
 * Classifies what a KinematicCharacterController is touching (floor, wall,
 * ceiling) from the collisions of its last computeColliderMovement call.
 */
export class SurfaceContacts {
    private grounded = false;
    private on_wall = false;
    private on_ceiling = false;
    private wall_side: WallSide = 0;
    private floor_collider: Collider | null = null;

    /** How closely a surface normal must align with up/down to count as floor/ceiling. */
    private surface_threshold: number;

    constructor(
        private readonly controller: KinematicCharacterController,
        private readonly up: Vector2,
        max_floor_angle_deg = 50,
    ) {
        this.surface_threshold = Math.cos(
            (max_floor_angle_deg * Math.PI) / 180,
        );
    }

    setMaxFloorAngle(deg: number) {
        this.surface_threshold = Math.cos((deg * Math.PI) / 180);
    }

    /** Call right after controller.computeColliderMovement(). */
    update() {
        this.on_wall = false;
        this.on_ceiling = false;
        this.wall_side = 0;
        this.floor_collider = null;
        this.grounded = this.controller.computedGrounded();

        const count = this.controller.numComputedCollisions();
        for (let i = 0; i < count; i++) {
            const collision = this.controller.computedCollision(i);
            if (!collision) continue;

            // normal1 is the surface normal of what we hit, pointing toward us
            const n = collision.normal1;
            const alignment = n.x * this.up.x + n.y * this.up.y;

            if (alignment >= this.surface_threshold) {
                this.floor_collider = collision.collider;
            } else if (alignment <= -this.surface_threshold) {
                this.on_ceiling = true;
            } else {
                this.on_wall = true;
                // normal points away from the wall, so the wall is on the opposite side
                this.wall_side = n.x > 0 ? -1 : 1;
            }
        }
    }

    get isOnFloor() {
        return this.grounded;
    }

    save() {
        return [this.grounded, this.on_wall, this.on_ceiling, this.wall_side] as const;
    }

    load(s: ReturnType<SurfaceContacts["save"]>) {
        [this.grounded, this.on_wall, this.on_ceiling, this.wall_side] = s;
    }

    get isOnWall() {
        return this.on_wall;
    }

    get isOnCeiling() {
        return this.on_ceiling;
    }

    /** -1 = left, 1 = right, 0 = not touching a wall */
    get wallSide(): WallSide {
        return this.wall_side;
    }

    /** The collider we're standing on, from the last move. */
    get floorCollider() {
        return this.floor_collider;
    }
}
