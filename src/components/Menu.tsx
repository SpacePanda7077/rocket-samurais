import { useState } from "react";
import { EventBus } from "../game/EventBus";
import Locker, { CoinChip } from "./Locker";

export default function Menu_Ui() {
    const [locker, setLocker] = useState(false);
    return (
        <div className="absolute left-0 w-full h-full pointer-events-none overflow-hidden">
            <div className="relative flex flex-col justify-center items-center gap-5 bg-black/50 border-r-4 font-bold text-[clamp(18px,2.6vw,30px)] border-r-[#ffce64] w-[clamp(140px,30%,320px)] h-full pointer-events-auto">
                <div className="w-full flex justify-center items-center hover:scale-120">
                    <button onClick={() => EventBus.emit("play-single")}>Play</button>
                </div>
                <div className="w-full flex flex-col justify-center items-center hover:scale-120">
                    <button onClick={() => EventBus.emit("play-online")}>Online</button>
                </div>
                <div className="w-full flex flex-col justify-center items-center hover:scale-120">
                    <button onClick={() => EventBus.emit("play-friends")}>Friends</button>
                </div>
                <div className="w-full flex flex-col justify-center items-center hover:scale-120">
                    <button onClick={() => setLocker(true)}>Locker</button>
                </div>
            </div>
            <CoinChip />
            {locker && <Locker onClose={() => setLocker(false)} />}
        </div>
    );
}
