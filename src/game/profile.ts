import { ROADS, SKINS, findRoad, findSkin, roadColors, skinTint } from "../../server/src/sim/cosmetics";

/**
 * The player's wallet and wardrobe, kept in localStorage.
 * Note: anything stored on the player's device can be edited by the player, so
 * coins here are for fun, not for anything with real value.
 */
export interface ProfileState {
    coins: number;
    ownedSkins: string[];
    ownedRoads: string[];
    skin: string;
    road: string;
    lastWinDay: string;
    wins: number;
    matches: number;
}

export interface Reward {
    coins: number;
    lines: string[];
}

const KEY = "rocket_samurais_profile_v1";
const today = () => new Date().toISOString().slice(0, 10);

const fresh = (): ProfileState => ({
    coins: 0,
    ownedSkins: SKINS.filter((x) => x.price === 0).map((x) => x.id),
    ownedRoads: ["ice"],
    skin: "classic",
    road: "ice",
    lastWinDay: "",
    wins: 0,
    matches: 0,
});

function load(): ProfileState {
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
        if (raw && typeof raw === "object") {
            const s = { ...fresh(), ...raw } as ProfileState;
            // Never trust what is stored: keep only things that exist.
            s.ownedSkins = [...new Set([...fresh().ownedSkins, ...s.ownedSkins.filter((id) => findSkin(id))])];
            s.ownedRoads = [...new Set(["ice", ...s.ownedRoads.filter((id) => findRoad(id))])];
            if (!s.ownedSkins.includes(s.skin)) s.skin = "classic";
            if (!s.ownedRoads.includes(s.road)) s.road = "ice";
            s.coins = Math.max(0, Math.floor(Number(s.coins) || 0));
            return s;
        }
    } catch {
        // private mode or corrupt data: start fresh
    }
    return fresh();
}

type Listener = () => void;

class Profile {
    private state = load();
    private listeners = new Set<Listener>();

    /** The current data. A new object after every change (works with React's useSyncExternalStore). */
    get = () => this.state;

    subscribe = (fn: Listener) => {
        this.listeners.add(fn);
        return () => void this.listeners.delete(fn);
    };

    private set(patch: Partial<ProfileState>) {
        this.state = { ...this.state, ...patch };
        try {
            localStorage.setItem(KEY, JSON.stringify(this.state));
        } catch {
            // storage full or blocked: keep playing, just don't save
        }
        this.listeners.forEach((fn) => fn());
    }

    buy(kind: "skin" | "road", id: string) {
        const def = kind === "skin" ? findSkin(id) : findRoad(id);
        const owned = kind === "skin" ? this.state.ownedSkins : this.state.ownedRoads;
        if (!def || owned.includes(id) || this.state.coins < def.price) return false;
        this.set({
            coins: this.state.coins - def.price,
            ...(kind === "skin" ? { ownedSkins: [...owned, id] } : { ownedRoads: [...owned, id] }),
        });
        return true;
    }

    equip(kind: "skin" | "road", id: string) {
        const owned = kind === "skin" ? this.state.ownedSkins : this.state.ownedRoads;
        if (!owned.includes(id)) return false;
        this.set(kind === "skin" ? { skin: id } : { road: id });
        return true;
    }

    /** Coins for a finished match. Call once per match. */
    award({ won, kills, vsBot }: { won: boolean; kills: number; vsBot: boolean }): Reward {
        const lines: string[] = [];
        // Matches against a bot pay half, so they can't be farmed.
        const k = vsBot ? 0.5 : 1;
        let coins = Math.max(1, Math.round(10 * k));
        lines.push(`Match played  +${coins}`);
        if (kills > 0) {
            const c = Math.round(kills * 5 * k);
            coins += c;
            if (c > 0) lines.push(`${kills} ${kills === 1 ? "hit" : "hits"}  +${c}`);
        }
        if (won) {
            const c = Math.round(25 * k);
            coins += c;
            lines.push(`Victory  +${c}`);
            if (this.state.lastWinDay !== today()) {
                coins += 50;
                lines.push("First win of the day  +50");
            }
        }
        this.set({
            coins: this.state.coins + coins,
            matches: this.state.matches + 1,
            wins: this.state.wins + (won ? 1 : 0),
            lastWinDay: won ? today() : this.state.lastWinDay,
        });
        return { coins, lines };
    }

    // ---- what to draw ----

    get skinDef() {
        return findSkin(this.state.skin) ?? SKINS[0];
    }

    get roadDef() {
        return findRoad(this.state.road) ?? ROADS[0];
    }

    /** Tint of the equipped skin at time `t` (seconds), or of a skin being previewed. */
    tint(t: number, skinId = this.state.skin) {
        const def = findSkin(skinId) ?? SKINS[0];
        return skinTint(def, t);
    }
}

export const profile = new Profile();
export { ROADS, SKINS, findRoad, findSkin, roadColors, skinTint };
