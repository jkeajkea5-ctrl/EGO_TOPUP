import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const { EGO_API_PROXY_TARGET } = loadEnv(mode, ".", "EGO_");
  const target = EGO_API_PROXY_TARGET || "http://127.0.0.1:5000";
  return {
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      port: 5173,
      proxy: {
        "/api": {
          target,
          changeOrigin: true,
          configure(proxy) {
            proxy.on("proxyReq", (upstream, incoming) => {
              upstream.removeHeader("Forwarded");
              upstream.removeHeader("X-Forwarded-For");
              const address = incoming.socket.remoteAddress;
              if (address) upstream.setHeader("X-Forwarded-For", address);
            });
          },
        },
        "/uploads": { target, changeOrigin: true },
      },
    },
  };
});
