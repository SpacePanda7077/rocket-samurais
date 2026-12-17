import { useRef, useState } from "react";
import { IRefPhaserGame, PhaserGame } from "./PhaserGame";
import "./App.css";
import Menu_Ui from "./components/Menu";

function App() {
    const phaserRef = useRef<IRefPhaserGame | null>(null);
    const [sceneKey, setSceneKey] = useState<string | null>(null);

    return (
        <div id="app">
            <PhaserGame
                ref={phaserRef}
                currentActiveScene={(scene) => setSceneKey(scene.scene.key)}
            />
            {sceneKey === "Menu" && <Menu_Ui />}
        </div>
    );
}

export default App;
