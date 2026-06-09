import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const rootEnvDir = new URL("../..", import.meta.url).pathname;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootEnvDir, "");
  const backendUrl =
    env.VITE_BACKEND_URL || (env.PORT ? `http://localhost:${env.PORT}` : "");
  const frontendPort = parsePort(env.VITE_DEV_SERVER_PORT);

  return {
    envDir: rootEnvDir,
    plugins: [react()],
    server: {
      ...(frontendPort ? { port: frontendPort, strictPort: true } : {}),
      ...(backendUrl
        ? {
            proxy: {
              "/api": {
                target: backendUrl,
                changeOrigin: true,
              },
            },
          }
        : {}),
    },
  };
});

function parsePort(value: string): number | undefined {
  if (!value) {
    return undefined;
  }

  const port = Number.parseInt(value, 10);
  if (Number.isNaN(port)) {
    throw new Error(`Invalid VITE_DEV_SERVER_PORT: ${value}`);
  }

  return port;
}
