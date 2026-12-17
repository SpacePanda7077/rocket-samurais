import { Sketch } from "@uiw/react-color";
import { useEffect, useState } from "react";
import { EventBus } from "../game/EventBus";

export default function Menu_Ui() {
    const [hex, setHex] = useState("#ffffff");
    const [show, setShow] = useState(false);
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
        <div className="absolute left-0 w-full h-full">
            <div className="relative flex flex-col justify-center items-center gap-5 bg-black/50 border-r-4 font-bold text-3xl border-r-[#ffce64] w-[30%] h-full">
                <div className="w-full flex justify-center items-center hover:scale-120">
                    <button
                        onClick={() => {
                            EventBus.emit("play-single");
                        }}
                    >
                        Play
                    </button>
                </div>

                <div className="relative w-full flex justify-center items-center hover:scale-120">
                    <button className="text-[#A3A29E]">Online</button>
                    <div className="absolute text-xs top-[60%] left-[55%] text-red-500 font-bold">
                        <p>Coming Soon !</p>
                    </div>
                </div>
                {show && (
                    <div className="absolute left-full top-full -translate-y-full">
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
