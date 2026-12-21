import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Building, City } from "./city.js";
import type { Repair } from "./shift.js";

export const NIGHT_SHIFT_BRANCH = "codeworld/night-shift";

export interface FindingGroup {
  readonly kind: string;
  readonly count: number;
  readonly files: readonly string[];
}

const SECRET = /(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'\n]+["']|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;

export function groupFindings(city: City): FindingGroup[] {
  const groups = new Map<string, string[]>();
  for (const building of city.buildings) {
    for (const finding of building.findings) {
      const kind = finding.split(":")[0]?.trim() || "review";
      const files = groups.get(kind) ?? [];
      files.push(building.path);
      groups.set(kind, files);
    }
  }
  return [...groups.entries()].map(([kind, files]) => ({
    kind,
    count: new Set(files).size,
    files: [...new Set(files)]
  }));
}

export function fillEmptyHandlers(source: string): string {
  return source.replace(/catch\s*\(([^)]*)\)\s*\{\s*\}/g, (_match, binding: string) => {
    const name = binding.trim() || "error";
    return `catch (${name}) {\n  console.error(${name});\n}`;
  });
}

export async function prepareSafePatches(target: string, city: City, patchDirectory: string): Promise<Repair[]> {
  await mkdir(patchDirectory, { recursive: true });
  const canBranch = cleanGit(target);
  const plans = [];
  for (const building of city.buildings) {
    if (building.risk === "clear" || building.findings.length === 0) continue;
    plans.push(await planBuilding(target, building, patchDirectory));
  }
  const branch = canBranch && plans.some((plan) => plan.apply) ? checkoutBranch(target) : undefined;
  const repairs: Repair[] = [];
  const applied: string[] = [];
  for (const plan of plans) {
    if (plan.apply && branch && plan.sourcePath && plan.next !== undefined) {
      await writeFile(plan.sourcePath, plan.next);
      applied.push(plan.repair.file);
      repairs.push({ ...plan.repair, action: "safe cleanup prepared", status: "patched", branch });
      continue;
    }
    const action = plan.repair.status === "blocked"
      ? plan.repair.action
      : plan.apply
        ? "safe patch prepared; working tree left untouched"
        : plan.repair.action;
    repairs.push({ ...plan.repair, action, branch });
  }
  if (branch && applied.length > 0) return commitSafe(target, applied, repairs);
  return repairs;
}

interface BuildingPlan {
  readonly repair: Repair;
  readonly apply: boolean;
  readonly sourcePath?: string;
  readonly next?: string;
}

async function planBuilding(target: string, building: Building, patchDirectory: string): Promise<BuildingPlan> {
  const evidence = building.findings[0] ?? "review";
  const base = { buildingId: building.id, file: building.path, evidence };
  const blocked = building.findings.some((finding) => finding.startsWith("critical")) || building.findings.some((finding) => SECRET.test(finding));
  if (blocked) {
    return { apply: false, repair: { ...base, action: "held for morning approval", status: "blocked" } };
  }
  const sourcePath = insideTarget(target, building.path);
  if (!sourcePath) return { apply: false, repair: { ...base, action: "held for morning approval", status: "blocked" } };
  const original = await readFile(sourcePath, "utf8").catch(() => "");
  if (SECRET.test(original)) {
    return { apply: false, repair: { ...base, action: "held for morning approval", status: "blocked", evidence: "critical: possible hardcoded credential" } };
  }
  const next = fillEmptyHandlers(original);
  const proposal = next === original
    ? `Review only. ${building.findings.join("; ")}`
    : proposalDiff(building.path, original, next);
  const patchFile = path.join(patchDirectory, `${building.id}.patch`);
  await writeFile(patchFile, `${proposal}\n`);
  if (next === original) {
    return { apply: false, repair: { ...base, action: "safe patch noted; no automatic edit", status: "patched", proposal, patchFile } };
  }
  return { apply: true, sourcePath, next, repair: { ...base, action: "safe cleanup prepared", status: "patched", proposal, patchFile } };
}

async function commitSafe(target: string, files: readonly string[], repairs: Repair[]): Promise<Repair[]> {
  git(target, ["add", "--", ...files]);
  const staged = git(target, ["diff", "--cached", "--"]);
  if (staged.status !== 0 || SECRET.test(staged.stdout)) {
    git(target, ["reset", "HEAD", "--", ...files]);
    git(target, ["checkout", "--", ...files]);
    return withhold(repairs, files, "held for morning approval", "blocked");
  }
  if (!staged.stdout.trim()) return repairs;
  const committed = git(target, ["commit", "-m", "CODEWORLD: prepare safe night-shift repairs"]);
  if (committed.status !== 0) return withhold(repairs, files, "safe cleanup prepared; commit withheld", "patched");
  return repairs;
}

function withhold(repairs: readonly Repair[], files: readonly string[], action: string, status: Repair["status"]): Repair[] {
  return repairs.map((repair) => files.includes(repair.file) ? { ...repair, status, action } : repair);
}

function cleanGit(target: string): boolean {
  return git(target, ["rev-parse", "--is-inside-work-tree"]).status === 0 && git(target, ["status", "--porcelain"]).stdout.trim() === "";
}

function checkoutBranch(target: string): string | undefined {
  const listed = git(target, ["branch", "--list", NIGHT_SHIFT_BRANCH]);
  const checkout = listed.stdout.includes(NIGHT_SHIFT_BRANCH)
    ? git(target, ["checkout", NIGHT_SHIFT_BRANCH])
    : git(target, ["checkout", "-b", NIGHT_SHIFT_BRANCH]);
  return checkout.status === 0 ? NIGHT_SHIFT_BRANCH : undefined;
}

function git(cwd: string, args: string[]): { status: number; stdout: string } {
  const result = spawnSync("/usr/bin/git", ["-c", "user.email=codeworld@example.com", "-c", "user.name=CODEWORLD", ...args], {
    cwd,
    encoding: "utf8"
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? "" };
}

function insideTarget(target: string, relative: string): string | undefined {
  const root = path.resolve(target);
  const full = path.resolve(root, relative);
  if (full !== root && !full.startsWith(`${root}${path.sep}`)) return undefined;
  return full;
}

function proposalDiff(file: string, before: string, after: string): string {
  const removed = before.split(/\r?\n/).map((line) => `-${line}`);
  const added = after.split(/\r?\n/).map((line) => `+${line}`);
  return [`--- a/${file}`, `+++ b/${file}`, ...removed, ...added].join("\n");
}
