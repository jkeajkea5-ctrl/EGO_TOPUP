import { spawn } from "node:child_process";
import { createConnection } from "node:net";

const frontendUrl = "http://localhost:5173";

function portResponds(port, host) {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host, timeout: 600 });
    const finish = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function isBackendRunning() {
  try {
    const health = await fetch("http://127.0.0.1:5000/api/health", { signal: AbortSignal.timeout(5000) });
    return (await health.json()).service === "ego-topup-nextjs-api";
  } catch {
    return false;
  }
}

async function isFrontendRunning() {
  try {
    const page = await fetch("http://127.0.0.1:5173", { signal: AbortSignal.timeout(5000) });
    return page.ok && (await page.text()).includes("<title>EGO TOPUP");
  } catch {
    return false;
  }
}

const occupiedPorts = (await Promise.all([5000, 5173].map(async (port) => {
  const results = await Promise.all(["127.0.0.1", "::1"].map((host) => portResponds(port, host)));
  return results.some(Boolean) ? port : null;
}))).filter(Boolean);

const [reuseBackend, reuseFrontend] = await Promise.all([
  occupiedPorts.includes(5000) && isBackendRunning(),
  occupiedPorts.includes(5173) && isFrontendRunning(),
]);
const conflicts = occupiedPorts.filter((port) => port === 5000 ? !reuseBackend : !reuseFrontend);
if (conflicts.length) {
  console.error(`Cannot start EGO TOPUP. Could not recognize the server on port(s) ${conflicts.join(", ")}.`);
  process.exit(1);
}
if (reuseBackend && reuseFrontend) {
  console.log(`EGO TOPUP is already running at ${frontendUrl}`);
  process.exit(0);
}

const procs = [];
if (reuseBackend) console.log("Using the EGO TOPUP backend already running on port 5000.");
else procs.push(spawn("npm", ["--prefix", "server-next", "run", "dev"], { stdio: "inherit", shell: true }));
if (reuseFrontend) console.log(`Using the EGO TOPUP storefront already running at ${frontendUrl}.`);
else procs.push(spawn("npm", ["--prefix", "frontend", "run", "dev", "--", "--host", "--port", "5173", "--strictPort"], { stdio: "inherit", shell: true }));

const shutdown = () => {
  for (const p of procs) {
    try {
      p.kill();
    } catch {
      // ignore
    }
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
