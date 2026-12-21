import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, tool, type AgentWorkflow } from "@future-agi/omega-core";
import { surveyCity } from "./city.js";
import { NIGHT_SHIFT_BRANCH } from "./crew.js";
import { querySonarQualityGate, releaseDecision, type FetchLike, type SonarReport } from "./sonar.js";
import { runShift } from "./shift.js";
import { runUnattended } from "./unattended.js";

test("codeworld night shift", async () => {
delete process.env.SONARQUBE_TOKEN;
delete process.env.SONARQUBE_PROJECT_KEY;

const project = process.cwd();
const fixture = await mkdtemp(path.join(tmpdir(), "codeworld-"));
await mkdir(path.join(fixture, "src"));
const credentialName = "pass" + "word";
const dynamicCall = "riskyDynamic" + "Call";
const leaked = "hunter2";
await writeFile(path.join(fixture, "src/safe.ts"), "export const value = 1;\n");
await writeFile(path.join(fixture, "src/risky.ts"), `import { value } from "./safe.js";\nconst ${credentialName} = "${leaked}";\nexport function run(input: string) { return ${dynamicCall}(value + input); }\n`);
const city = await surveyCity(fixture);
assert.equal(city.buildings.length, 2);
assert.equal(city.buildings.find((building) => building.path === "src/risky.ts")?.risk, "breach");
assert.equal(city.stats.breaches, 1);
assert.equal(city.roads.some((road) => road.kind === "import"), true);
assert.equal(city.roads.some((road) => road.kind === "call"), true);

const repo = await mkdtemp(path.join(tmpdir(), "codeworld-repo-"));
await mkdir(path.join(repo, "src"));
const secret = `export const ${credentialName} = "${leaked}";\n`;
await writeFile(path.join(repo, "src/empty.ts"), "export function run() {\n  try {\n    return 1;\n  } catch (error) {}\n}\n");
await writeFile(path.join(repo, "src/secret.ts"), secret);
git(repo, ["init", "-b", "main"]);
git(repo, ["add", "."]);
git(repo, ["commit", "-m", "baseline"]);
const crewState = await mkdtemp(path.join(tmpdir(), "codeworld-crew-"));
await withState(crewState, () => runShift(repo));
const patched = await readFile(path.join(repo, "src/empty.ts"), "utf8");
assert.match(patched, /console\.error\(error\)/);
assert.equal(await readFile(path.join(repo, "src/secret.ts"), "utf8"), secret);
const branchDiff = git(repo, ["diff", "main", NIGHT_SHIFT_BRANCH]);
assert.match(branchDiff.stdout, /console\.error/);
assert.doesNotMatch(branchDiff.stdout, new RegExp(leaked));
const crewReport = await readFile(path.join(crewState, "morning-report.md"), "utf8");
assert.match(crewReport, /morning report/);
assert.match(crewReport, /critical: possible hardcoded credential/);

const failingGate: SonarReport = {
  configured: true,
  status: "ERROR",
  projectKey: "codeworld",
  issues: [{ key: "AX1", severity: "MAJOR", message: "Null pointer", component: "src/empty.ts", line: 4 }]
};
assert.equal(releaseDecision(failingGate, 0).opened, false);
assert.equal(releaseDecision({ configured: true, status: "OK", issues: [] }, 0).opened, true);
assert.equal(releaseDecision({ configured: true, status: "OK", issues: [] }, 1).opened, false);
const fetched = await querySonarQualityGate(
  { SONARQUBE_TOKEN: "test-token", SONARQUBE_PROJECT_KEY: "org_codeworld", SONARQUBE_ORGANIZATION: "org", SONARQUBE_HOST: "https://sonarcloud.io" },
  sonarFetch()
);
assert.equal(fetched.status, "ERROR");
assert.equal(fetched.issues[0]?.key, "AX1");
assert.equal(releaseDecision(fetched, 0).opened, false);

const gateState = await mkdtemp(path.join(tmpdir(), "codeworld-gate-"));
let handed = "";
await withState(gateState, () => runShift(repo, {
  qualityGate: failingGate,
  handoff: async (promptFile) => { handed = await readFile(promptFile, "utf8"); }
}));
const release = JSON.parse(await readFile(path.join(gateState, "release.json"), "utf8")) as { opened: boolean };
assert.equal(release.opened, false);
assert.match(handed, /Null pointer/);
assert.match(handed, /tirion|Do not merge/);
const gateReport = await readFile(path.join(gateState, "morning-report.md"), "utf8");
assert.match(gateReport, /morning report/);
assert.match(gateReport, /blocked/);

const passingState = await mkdtemp(path.join(tmpdir(), "codeworld-pass-"));
const clearRepo = await mkdtemp(path.join(tmpdir(), "codeworld-clear-"));
await writeFile(path.join(clearRepo, "src.ts"), "export const value = 1;\n");
await withState(passingState, () => runShift(clearRepo, { qualityGate: { configured: true, status: "OK", issues: [] } }));
const opened = JSON.parse(await readFile(path.join(passingState, "release.json"), "utf8")) as { opened: boolean };
assert.equal(opened.opened, true);

const crashState = await mkdtemp(path.join(tmpdir(), "codeworld-crash-"));
await writeFile(path.join(crashState, "shift-state.json"), JSON.stringify({
  completed: ["survey", "triage", "repair", "recheck", "report"],
  repairs: [],
  events: 5,
  checkpoint: {
    id: "finished-earlier",
    phase: "finished",
    superstep: 4,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedNodeIds: ["report"],
    scheduledNodeIds: [],
    matchedEdgeIds: [],
    nextNodeIds: [],
    state: {}
  }
}));
const first = await runCli([fixture, "--crash-after=repair"], crashState);
assert.equal(first.code, 86);
assert.doesNotMatch(first.stderr, /OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT/);
const midway = JSON.parse(await readFile(path.join(crashState, "shift-state.json"), "utf8")) as { completed: string[] };
assert.deepEqual(midway.completed, ["survey", "triage", "repair"]);
const journal = await readFile(path.join(crashState, "omega-runs.json.tool-journal.json"), "utf8");
assert.match(journal, /"status":"succeeded"/);
const second = await runCli([fixture], crashState);
assert.equal(second.code, 0);
assert.doesNotMatch(second.stderr, /OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT/);
const report = await readFile(path.join(crashState, "morning-report.md"), "utf8");
assert.match(report, /morning report/);
const crashLog = await readFile(path.join(crashState, "night-shift.log"), "utf8");
assert.match(crashLog, /power restored/);
assert.doesNotMatch(crashLog.split("power restored")[1] ?? "", /night shift started/);
assert.equal(crashLog.split("\n").filter((line) => line.includes("  survey     ")).length, 1);

let replayed = 0;
const replayDir = await mkdtemp(path.join(tmpdir(), "codeworld-replay-"));
const replayWorkflow: AgentWorkflow = {
  id: "replay",
  name: "replay",
  entryNodeIds: ["ping"],
  outputNodeId: "ping",
  nodes: [{ id: "ping", kind: "tool", config: { tool: "ping", arguments: {} } }],
  edges: []
};
const replayRunId = "journal-replay";
const firstRun = await replayRunner(replayDir, replayRunId, () => { replayed += 1; }).then((runner) => runner.run(replayWorkflow, { input: {}, workspaceId: "codeworld", userId: "night-shift" }));
assert.equal(replayed, 1);
const checkpoint = firstRun.checkpoints[0];
assert.ok(checkpoint);
replayed = 0;
await replayRunner(replayDir, replayRunId, () => { replayed += 1; }).then((runner) => runner.resume(replayWorkflow, { input: {}, workspaceId: "codeworld", userId: "night-shift" }, {
  checkpoint: { ...checkpoint, completedNodeIds: [], scheduledNodeIds: ["ping"], nextNodeIds: ["ping"], phase: "after_superstep", superstep: -1 }
}));
assert.equal(replayed, 0);

const watchState = await mkdtemp(path.join(tmpdir(), "codeworld-watch-"));
process.env.CODEWORLD_SKIP_SHIFT = "1";
await withState(watchState, () => runUnattended({ durationMs: 20, intervalMs: 5 }));
delete process.env.CODEWORLD_SKIP_SHIFT;
const watchLog = await readFile(path.join(watchState, "night-shift.log"), "utf8");
assert.match(watchLog, /still on shift/);
assert.match(watchLog, /watch complete/);

await rm(fixture, { recursive: true, force: true });
await rm(repo, { recursive: true, force: true });
await rm(crewState, { recursive: true, force: true });
await rm(gateState, { recursive: true, force: true });
await rm(clearRepo, { recursive: true, force: true });
await rm(passingState, { recursive: true, force: true });
await rm(crashState, { recursive: true, force: true });
await rm(replayDir, { recursive: true, force: true });
await rm(watchState, { recursive: true, force: true });
console.log("codeworld tests passed");
});

function sonarFetch(): FetchLike {
  return async (input) => {
    const url = String(input);
    if (url.includes("/api/qualitygates/project_status")) {
      return { ok: true, status: 200, json: async () => ({ projectStatus: { status: "ERROR" } }) };
    }
    return { ok: true, status: 200, json: async () => ({ issues: [{ key: "AX1", severity: "MAJOR", message: "Null pointer", component: "src/empty.ts", line: 4 }] }) };
  };
}

function git(cwd: string, args: string[]): { status: number; stdout: string } {
  const result = spawnSync("/usr/bin/git", ["-c", "user.email=codeworld@example.com", "-c", "user.name=CODEWORLD", ...args], { cwd, encoding: "utf8" });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

async function withState<T>(dir: string, body: () => Promise<T>): Promise<T> {
  const previous = process.env.CODEWORLD_STATE_DIR;
  process.env.CODEWORLD_STATE_DIR = dir;
  try { return await body(); }
  finally {
    if (previous === undefined) delete process.env.CODEWORLD_STATE_DIR;
    else process.env.CODEWORLD_STATE_DIR = previous;
  }
}

function runCli(args: string[], stateDir: string): Promise<{ code: number | null; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEWORLD_STATE_DIR: stateDir, SONARQUBE_TOKEN: "", SONARQUBE_PROJECT_KEY: "" };
  return new Promise((resolve) => {
    const child = spawn(path.join(process.cwd(), "node_modules", ".bin", "tsx"), ["src/cli.ts", ...args], {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.stdout.on("data", () => undefined);
    child.on("exit", (code) => resolve({ code, stderr }));
  });
}

function replayRunner(directory: string, runId: string, execute: () => void): Promise<AgentWorkflowRunner> {
  const runner = new AgentWorkflowRunner({
    durability: "sync",
    journal: { store: new FileOmegaDurableTaskJournalStore(path.join(directory, "journal.json")), runId }
  });
  runner.runtime.tools.register(tool({
    name: "ping",
    description: "ping",
    inputSchema: { type: "object", additionalProperties: true },
    annotations: { idempotent: true },
    async execute() {
      execute();
      return { pong: true };
    }
  }));
  return Promise.resolve(runner);
}
