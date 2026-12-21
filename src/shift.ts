import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, FileWorkflowRunStore, tool, type AgentWorkflow, type AgentWorkflowCheckpoint, type AgentWorkflowRunOutput, type JsonValue } from "@future-agi/omega-core";
import { surveyCity, type City } from "./city.js";
import { groupFindings, prepareSafePatches } from "./crew.js";
import { handoffToTirion, querySonarQualityGate, releaseDecision, renderTirionPrompt, type SonarReport } from "./sonar.js";

export interface ShiftPaths {
  readonly root: string;
  readonly runsDir: string;
  readonly cityFile: string;
  readonly stateFile: string;
  readonly runStore: string;
  readonly journalFile: string;
  readonly logFile: string;
  readonly reportFile: string;
  readonly releaseFile: string;
  readonly promptFile: string;
  readonly patchDir: string;
}

export interface Repair {
  readonly buildingId: string;
  readonly file: string;
  readonly action: string;
  readonly status: "queued" | "patched" | "blocked";
  readonly evidence: string;
  readonly proposal?: string;
  readonly patchFile?: string;
  readonly branch?: string;
}

interface ShiftState {
  runId?: string;
  journalRunId?: string;
  checkpoint?: AgentWorkflowCheckpoint;
  completed: string[];
  repairs: Repair[];
  events: number;
}

export interface ShiftOptions {
  readonly crashAfter?: string;
  readonly qualityGate?: SonarReport;
  readonly handoff?: (promptFile: string) => Promise<void>;
}

const STEPS = ["survey", "triage", "repair", "recheck", "report"] as const;

export function shiftPaths(root: string): ShiftPaths {
  const runsDir = process.env.CODEWORLD_STATE_DIR ?? path.join(root, "runs");
  return {
    root,
    runsDir,
    cityFile: path.join(runsDir, "city.json"),
    stateFile: path.join(runsDir, "shift-state.json"),
    runStore: path.join(runsDir, "omega-runs.json"),
    journalFile: path.join(runsDir, "omega-runs.json.tool-journal.json"),
    logFile: path.join(runsDir, "night-shift.log"),
    reportFile: path.join(runsDir, "morning-report.md"),
    releaseFile: path.join(runsDir, "release.json"),
    promptFile: path.join(runsDir, "tirion-prompt.md"),
    patchDir: path.join(runsDir, "patches")
  };
}

export function nightShiftWorkflow(): AgentWorkflow {
  const nodes = [
    { id: "survey", kind: "tool", label: "survey", config: { tool: "survey", arguments: { target: "." } } },
    { id: "triage", kind: "tool", label: "triage", config: { tool: "triage", arguments: { step: "triage" } } },
    { id: "repair", kind: "tool", label: "repair", config: { tool: "repair", arguments: { step: "repair" } } },
    { id: "recheck", kind: "tool", label: "recheck", config: { tool: "recheck", arguments: { step: "recheck" } } },
    { id: "report", kind: "tool", label: "report", config: { tool: "report", arguments: { step: "report" } } }
  ] as AgentWorkflow["nodes"];
  return {
    id: "codeworld-night-shift",
    name: "CODEWORLD Night Shift",
    description: "Survey a repository, queue safe repairs, recheck the city, and write the morning report.",
    entryNodeIds: ["survey"],
    outputNodeId: "report",
    nodes,
    edges: STEPS.slice(0, -1).map((step, index) => ({ id: `${step}-next`, source: step, target: STEPS[index + 1], kind: "next" as const }))
  };
}

export async function runShift(target: string, options: ShiftOptions = {}): Promise<{ resumed: boolean; output: AgentWorkflowRunOutput }> {
  const paths = shiftPaths(process.cwd());
  await mkdir(paths.runsDir, { recursive: true });
  const saved = await loadState(paths);
  const resuming = Boolean(saved.checkpoint && saved.checkpoint.phase !== "finished" && saved.checkpoint.nextNodeIds.length > 0 && !saved.completed.includes("report"));
  const journalRunId = resuming && saved.journalRunId ? saved.journalRunId : randomUUID();
  const active: ShiftState = resuming
    ? { ...saved, journalRunId }
    : { journalRunId, completed: [], repairs: [], events: saved.events ?? 0 };
  await saveState(paths, active);
  const runner = new AgentWorkflowRunner({
    durability: "sync",
    journal: { store: new FileOmegaDurableTaskJournalStore(paths.journalFile), runId: journalRunId },
    onCheckpoint: async (checkpoint) => {
      const state = await loadState(paths);
      await saveState(paths, { ...state, checkpoint, runId: state.runId ?? checkpoint.id, journalRunId: state.journalRunId ?? journalRunId });
      if (options.crashAfter && checkpoint.completedNodeIds.includes(options.crashAfter)) {
        await log(paths, "system", `process stopped after ${options.crashAfter}; progress is on disk`);
        process.exit(86);
      }
    }
  });
  registerTools(runner, target, paths, options);
  const workflow = nightShiftWorkflow();
  const store = new FileWorkflowRunStore(paths.runStore);
  const input = { input: { target }, workspaceId: "codeworld", userId: "night-shift" };
  if (resuming && saved.checkpoint) {
    await log(paths, "system", `power restored; resuming from ${saved.checkpoint.phase} checkpoint, completed: ${saved.completed.join(", ") || "none"}`);
    const output = await runner.resume(workflow, input, { checkpoint: saved.checkpoint, runId: saved.runId });
    await store.save({ workflow, input: { input: { target } }, run: output, metadata: { resumed: true } });
    const latest = await loadState(paths);
    await saveState(paths, { ...latest, checkpoint: output.checkpoints.at(-1), completed: [...STEPS] });
    return { resumed: true, output };
  }
  await log(paths, "system", `night shift started for ${target}`);
  const output = await runner.run(workflow, input);
  await store.save({ workflow, input: { input: { target } }, run: output, metadata: { resumed: false } });
  return { resumed: false, output };
}

function registerTools(runner: AgentWorkflowRunner, target: string, paths: ShiftPaths, options: ShiftOptions): void {
  const runtime = runner.runtime;
  const step = (name: string, execute: (input: Record<string, unknown>, city: City, state: ShiftState) => Promise<JsonValue>) => runtime.tools.register(tool({
    name,
    description: `CODEWORLD night-shift step: ${name}`,
    inputSchema: { type: "object", additionalProperties: true },
    annotations: { idempotent: true },
    async execute(input) {
      const state = await loadState(paths);
      const city = name === "survey" || name === "recheck" ? await surveyCity(path.resolve(target)) : JSON.parse(await readFile(paths.cityFile, "utf8")) as City;
      if (name === "survey" || name === "recheck") await writeFile(paths.cityFile, JSON.stringify(city, null, 2));
      const result = await execute(input, city, state);
      state.completed = [...new Set([...state.completed, name])];
      state.events += 1;
      await saveState(paths, state);
      return result;
    }
  }));
  step("survey", async (_input, city) => {
    await log(paths, "survey", `${city.stats.districts} districts, ${city.stats.files} buildings, ${city.stats.lines} lines`);
    return { files: city.stats.files, breaches: city.stats.breaches };
  });
  step("triage", async (_input, city, state) => {
    const groups = groupFindings(city);
    state.repairs = city.buildings.filter((building) => building.risk !== "clear").map((building) => ({
      buildingId: building.id, file: building.path, action: "awaiting repair", status: "queued" as const, evidence: building.findings[0] ?? "review"
    }));
    await log(paths, "triage", `${city.stats.files} buildings surveyed; ${state.repairs.length} need attention; ${groups.map((group) => `${group.count} ${group.kind}`).join(", ") || "no findings"}; ${city.stats.breaches} breaches`);
    return { queued: state.repairs.length, breaches: city.stats.breaches, groups: groups.map((group) => group.kind) };
  });
  step("repair", async (_input, city, state) => {
    state.repairs = await prepareSafePatches(path.resolve(target), city, paths.patchDir);
    const patched = state.repairs.filter((repair) => repair.status === "patched").length;
    await log(paths, "repair", `${patched} safe repairs prepared; ${state.repairs.length - patched} blocked`);
    return { patched, blocked: state.repairs.length - patched };
  });
  step("recheck", async (_input, city) => {
    const report = options.qualityGate ?? await querySonarQualityGate();
    const decision = releaseDecision(report, city.stats.breaches);
    await writeFile(paths.releaseFile, `${JSON.stringify(decision, null, 2)}\n`);
    await log(paths, "sonarqube", `local quality gate rechecked: ${city.stats.breaches === 0 ? "PASSED" : "FAILED"}`);
    if (decision.opened) {
      await log(paths, "sonarqube", `${decision.reason}; result may be opened`);
    } else {
      await writeFile(paths.promptFile, renderTirionPrompt(report, city.stats.breaches));
      if (report.configured && report.status !== "OK") await (options.handoff ?? handoffToTirion)(paths.promptFile);
      await log(paths, "sonarqube", `${decision.reason}; not opening the result`);
    }
    return { breaches: city.stats.breaches, gate: decision.opened ? "PASSED" : "FAILED", opened: decision.opened };
  });
  step("report", async (_input, _city, state) => {
    const fresh = JSON.parse(await readFile(paths.cityFile, "utf8")) as City;
    const release = JSON.parse(await readFile(paths.releaseFile, "utf8").catch(() => "{\"opened\":false,\"reason\":\"not checked\"}")) as { opened: boolean; reason: string };
    await writeFile(paths.reportFile, renderReport(fresh, state, release));
    await log(paths, "report", "morning report written");
    return { report: paths.reportFile, repairs: state.repairs.length };
  });
}

export function renderReport(city: City, state: ShiftState, release: { opened: boolean; reason: string }): string {
  const blocked = state.repairs.filter((repair) => repair.status === "blocked");
  const patched = state.repairs.filter((repair) => repair.status === "patched");
  const groups = groupFindings(city);
  return `# CODEWORLD morning report

Good morning. The night crew surveyed **${path.basename(city.root)}** and left the city standing.

- ${city.stats.files} buildings across ${city.stats.districts} districts
- ${city.stats.lines.toLocaleString("en-US")} lines mapped
- ${patched.length} safe repairs prepared
- ${blocked.length} breaches held for your approval
- Local quality gate: ${city.stats.breaches === 0 ? "PASSED" : "FAILED"}
- Open result: ${release.opened ? "allowed" : "blocked"} (${release.reason})

## Grouped findings

${groups.length ? groups.map((group) => `- ${group.kind}: ${group.files.map((file) => `\`${file}\``).join(", ")}`).join("\n") : "- No findings."}

## Needs you

${blocked.length ? blocked.map((repair) => `- \`${repair.file}\`: ${repair.evidence}`).join("\n") : "- Nothing critical. Review the prepared repairs and approve the morning pull request."}

## Prepared overnight

${patched.length ? patched.slice(0, 12).map((repair) => `- \`${repair.file}\`: ${repair.evidence} (${repair.action})`).join("\n") : "- No noncritical debt found."}

The run log is \`runs/night-shift.log\`. Restarting the process continues from the last Omega checkpoint instead of starting over.
`;
}

async function loadState(paths: ShiftPaths): Promise<ShiftState> {
  try { return JSON.parse(await readFile(paths.stateFile, "utf8")) as ShiftState; }
  catch { return { completed: [], repairs: [], events: 0 }; }
}

async function saveState(paths: ShiftPaths, state: ShiftState): Promise<void> {
  await mkdir(path.dirname(paths.stateFile), { recursive: true });
  await writeFile(paths.stateFile, JSON.stringify(state, null, 2));
}

export async function log(paths: ShiftPaths, channel: string, message: string): Promise<void> {
  const stamp = new Date().toISOString();
  await mkdir(path.dirname(paths.logFile), { recursive: true });
  await appendFile(paths.logFile, `${stamp}  ${channel.padEnd(10)}  ${message}\n`);
}
