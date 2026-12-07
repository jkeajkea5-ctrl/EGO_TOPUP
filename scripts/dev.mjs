import { spawn } from "node:child_process";

const procs = [
  spawn("npm", ["--prefix", "server-next", "run", "dev"], { stdio: "inherit", shell: true }),
  spawn("npm", ["--prefix", "frontend", "run", "dev", "--", "--host", "--port", "5173"], { stdio: "inherit", shell: true }),
];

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
