import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vitejs.dev/config/
export default defineConfig({
    base: "./",
    // server/src is shared with the client: keep a single copy of rapier.
    resolve: { dedupe: ["@dimforge/rapier2d-compat"] },
    plugins: [react(), tailwindcss()],
    server: {
        port: 8080,
    },
});

