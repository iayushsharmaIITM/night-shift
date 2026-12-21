import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { log, shiftPaths } from "./shift.js";

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

export async function runUnattended(options: { durationMs?: number; intervalMs?: number } = {}): Promise<void> {
  const duration = options.durationMs ?? numberEnv("CODEWORLD_UNATTENDED_MS", SIX_HOURS_MS);
  const interval = options.intervalMs ?? numberEnv("CODEWORLD_HEARTBEAT_MS", FIFTEEN_MINUTES_MS);
  const paths = shiftPaths(process.cwd());
  await log(paths, "unattended", `watch started for ${duration}ms`);
  if (process.env.CODEWORLD_SKIP_SHIFT !== "1") {
    const stopped = await runCli(["--crash-after=repair"]);
    await log(paths, "unattended", `pull-the-plug child exited ${stopped}`);
    const resumed = await runCli([]);
    await log(paths, "unattended", `resume child exited ${resumed}`);
  }
  const end = Date.now() + duration;
  do {
    await log(paths, "unattended", "still on shift");
    const remaining = end - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(interval, remaining));
  } while (Date.now() < end);
  await log(paths, "unattended", "watch complete");
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function runCli(args: string[]): Promise<number> {
  const tsx = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const child = spawn(tsx, ["src/cli.ts", process.cwd(), ...args], { cwd: process.cwd(), env: process.env, stdio: "inherit" });
  return new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runUnattended();
}
