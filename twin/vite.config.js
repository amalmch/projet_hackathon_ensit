import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    fs: {
      // Allow importing shared/geo_constants.json from parent directory
      allow: [path.resolve(__dirname, "..")],
    },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
      // API d'analyse de Firas (YOLO + Transformer, mémoire des zones, alertes, routes des agents)
      "/pg": {
        target: "http://127.0.0.1:8100",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/pg/, ""),
      },
      // État de n8n (pastille « Agents IA »)
      "/sante-n8n": {
        target: "http://127.0.0.1:5678",
        changeOrigin: true,
        rewrite: () => "/healthz",
      },
      // Webhooks des agents n8n
      "/n8n": {
        target: "http://127.0.0.1:5678",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/n8n/, "/webhook"),
      },
      "/ws": {
        target: "ws://127.0.0.1:8000",
        ws: true,
      },
    },
  },
});
