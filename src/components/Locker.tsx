import { useEffect, useState, useSyncExternalStore } from "react";
import { profile, ROADS, SKINS, roadColors, skinTint } from "../game/profile";

const hex = (c: number) => "#" + c.toString(16).padStart(6, "0");

/** Re-render ~20 times a second, so animated skins and roads move in their previews. */
function useClock() {
    const [t, setT] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setT(performance.now() / 1000), 50);
        return () => clearInterval(id);
    }, []);
    return t;
}

function Coin({ n, dim }: { n: number; dim?: boolean }) {
    return (
        <span className={`inline-flex items-center gap-1 ${dim ? "opacity-50" : ""}`}>
            <span className="inline-block w-[0.8em] h-[0.8em] rounded-full bg-[#ffd23c] border-2 border-[#b8860b]" />
            {n}
        </span>
    );
}

export function CoinChip() {
    const { coins } = useSyncExternalStore(profile.subscribe, profile.get);
    return (
        <div className="absolute top-2 right-3 pointer-events-none bg-black/60 rounded-full px-3 py-1 text-[clamp(14px,2vw,22px)] font-bold text-[#ffd23c]">
            <Coin n={coins} />
        </div>
    );
}

export default function Locker({ onClose }: { onClose: () => void }) {
    const p = useSyncExternalStore(profile.subscribe, profile.get);
    const [tab, setTab] = useState<"skin" | "road">("skin");
    const t = useClock();

    const items = tab === "skin" ? SKINS : ROADS;
    const owned = tab === "skin" ? p.ownedSkins : p.ownedRoads;
    const equipped = tab === "skin" ? p.skin : p.road;

    return (
        <div className="absolute inset-0 bg-[#10162a]/95 pointer-events-auto flex flex-col text-white font-bold">
            <div className="flex items-center gap-3 px-4 py-2 border-b-2 border-[#ffce64]/60">
                <div className="text-[clamp(18px,3vw,30px)]">LOCKER</div>
                <div className="flex gap-2 ml-2 text-[clamp(12px,1.8vw,18px)]">
                    {(["skin", "road"] as const).map((k) => (
                        <button
                            key={k}
                            onClick={() => setTab(k)}
                            className={`px-3 py-1 rounded-md ${tab === k ? "bg-[#ffce64] text-black" : "bg-white/10"}`}
                        >
                            {k === "skin" ? "Skins" : "Glide roads"}
                        </button>
                    ))}
                </div>
                <div className="ml-auto text-[#ffd23c] text-[clamp(14px,2vw,22px)]">
                    <Coin n={p.coins} />
                </div>
                <button onClick={onClose} className="px-3 py-1 rounded-md bg-[#3a6fd8] text-[clamp(12px,1.8vw,18px)]">
                    Back
                </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 grid gap-3 content-start grid-cols-[repeat(auto-fill,minmax(130px,1fr))]">
                {items.map((item) => {
                    const isOwned = owned.includes(item.id);
                    const isOn = equipped === item.id;
                    const afford = p.coins >= item.price;

                    // What it looks like (animated ones move).
                    const preview =
                        tab === "skin"
                            ? (() => {
                                  const c = skinTint(item as (typeof SKINS)[number], t);
                                  return <div className="w-14 h-14 rounded-full border-4 border-white/80" style={{ background: hex(c), boxShadow: `0 0 14px ${hex(c)}` }} />;
                              })()
                            : (() => {
                                  const c = roadColors(item as (typeof ROADS)[number], t);
                                  return (
                                      <div className="w-full h-14 flex items-center">
                                          <div
                                              className="w-full h-[6px] rounded-full"
                                              style={{ background: hex(c.color), boxShadow: `0 0 10px 4px ${hex(c.glow)}88, 0 0 0 1px #fff8 inset` }}
                                          />
                                      </div>
                                  );
                              })();

                    return (
                        <div key={item.id} className={`rounded-xl p-3 flex flex-col items-center gap-2 bg-white/5 border-2 ${isOn ? "border-[#66ff99]" : "border-white/10"}`}>
                            {preview}
                            <div className="text-[clamp(12px,1.6vw,16px)]">{item.name}</div>
                            {isOwned ? (
                                <button
                                    disabled={isOn}
                                    onClick={() => profile.equip(tab, item.id)}
                                    className={`w-full py-1 rounded-md text-[clamp(11px,1.5vw,15px)] ${isOn ? "bg-[#2e9e5b]" : "bg-[#3a6fd8]"}`}
                                >
                                    {isOn ? "Equipped" : "Equip"}
                                </button>
                            ) : (
                                <button
                                    disabled={!afford}
                                    onClick={() => {
                                        if (profile.buy(tab, item.id)) profile.equip(tab, item.id);
                                    }}
                                    className={`w-full py-1 rounded-md text-[clamp(11px,1.5vw,15px)] ${afford ? "bg-[#c98a00]" : "bg-white/10 text-white/60"}`}
                                >
                                    <Coin n={item.price} dim={!afford} />
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
