import { Sketch } from "@uiw/react-color";
import { useEffect, useState } from "react";
import { EventBus } from "../game/EventBus";

export default function Menu_Ui() {
    const [hex, setHex] = useState("#ffffff");
    const [show, setShow] = useState(false);
    // Shrink the colour picker on small screens so it always fits.
    const [fit, setFit] = useState(1);
    useEffect(() => {
        const update = () => {
            const panel = Math.min(320, Math.max(140, window.innerWidth * 0.3));
            setFit(
                Math.max(
                    0.5,
                    Math.min(
                        1,
                        (window.innerHeight - 16) / 305,
                        (window.innerWidth - panel - 70) / 250,
                    ),
                ),
            );
        };
        update();
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, []);
    useEffect(() => {
        EventBus.on("change-appearance", () => {
            setShow(true);
        });
        return () => {
            EventBus.removeAllListeners("change-appearance");
        };
    });
    useEffect(() => {
        EventBus.emit("change-color", hex);
    }, [hex]);
    const done = () => {
        EventBus.emit("color-choosen");
        setShow(false);
    };
    return (
        <div className="absolute left-0 w-full h-full pointer-events-none overflow-hidden">
            <div className="relative flex flex-col justify-center items-center gap-5 bg-black/50 border-r-4 font-bold text-[clamp(18px,2.6vw,30px)] border-r-[#ffce64] w-[clamp(140px,30%,320px)] h-full pointer-events-auto">
                <div className="w-full flex justify-center items-center hover:scale-120">
                    <button
                        onClick={() => {
                            EventBus.emit("play-single");
                        }}
                    >
                        Play
                    </button>
                </div>

                <div className="w-full flex flex-col justify-center items-center hover:scale-120">
                    <button className="text-[#A3A29E]">Online</button>
                    <p className="text-xs text-red-500 font-bold">
                        Coming Soon !
                    </p>
                </div>
                {show && (
                    <div
                        className="absolute left-full top-full -translate-y-full"
                        style={{
                            scale: fit,
                            transformOrigin: "bottom left",
                            marginBottom: 8,
                        }}
                    >
                        <div className="relative">
                            <Sketch
                                style={{ marginLeft: 20 }}
                                color={hex}
                                onChange={(color) => {
                                    setHex(color.hex);
                                }}
                            />
                            <button
                                onClick={done}
                                className="absolute left-full -translate-1/2 top-0 text-xs bg-gray-800 py-1 px-2 font-bold rounded-sm"
                            >
                                Done
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
