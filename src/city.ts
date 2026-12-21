import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export interface Building {
  readonly id: string;
  readonly path: string;
  readonly district: string;
  readonly language: string;
  readonly lines: number;
  readonly bytes: number;
  readonly height: number;
  readonly risk: "clear" | "watch" | "breach";
  readonly findings: readonly string[];
  readonly x: number;
  readonly z: number;
}

export interface Road {
  readonly from: string;
  readonly to: string;
  readonly kind: "import" | "call";
}

export interface City {
  readonly name: string;
  readonly root: string;
  readonly generatedAt: string;
  readonly buildings: readonly Building[];
  readonly roads: readonly Road[];
  readonly stats: { files: number; lines: number; breaches: number; districts: number };
}

const SKIP = new Set(["node_modules", ".git", "dist", "coverage", ".omega", "runs"]);
const EXTENSIONS = new Map([
  [".ts", "TypeScript"], [".tsx", "TypeScript"], [".js", "JavaScript"], [".mjs", "JavaScript"],
  [".py", "Python"], [".go", "Go"], [".rs", "Rust"], [".java", "Java"], [".rb", "Ruby"],
  [".json", "Config"], [".yaml", "Config"], [".yml", "Config"], [".toml", "Config"],
  [".md", "Docs"], [".css", "Style"], [".html", "Markup"]
]);

export async function surveyCity(root: string, limit = 240): Promise<City> {
  const files: string[] = [];
  await walk(root, files, limit);
  const buildings: Building[] = [];
  const imports = new Map<string, readonly string[]>();
  const placed = new Map<string, number>();
  for (const file of files) {
    const relative = path.relative(root, file);
    const info = await stat(file);
    const source = info.size > 250_000 ? "" : await readFile(file, "utf8").catch(() => "");
    const lines = source ? source.split(/\r?\n/).length : 0;
    const findings = inspect(source, relative);
    const district = relative.includes("/") ? relative.split("/")[0] : "core";
    const slot = placed.get(district) ?? 0;
    placed.set(district, slot + 1);
    const column = [...placed.keys()].indexOf(district);
    buildings.push({
      id: slug(relative),
      path: relative,
      district,
      language: EXTENSIONS.get(path.extname(file)) ?? "Other",
      lines, bytes: info.size,
      height: Math.max(8, Math.min(92, Math.round(Math.sqrt(Math.max(lines, 1)) * 6))),
      risk: findings.some((item) => item.startsWith("critical")) ? "breach" : findings.length ? "watch" : "clear",
      findings,
      x: column * 48 - 140,
      z: slot * 22 - 80
    });
    imports.set(relative, importSpecifiers(source));
  }
  const roads = traceRoads(buildings, imports, root);
  const districts = new Set(buildings.map((building) => building.district));
  return {
    name: path.basename(root), root, generatedAt: new Date().toISOString(), buildings, roads,
    stats: {
      files: buildings.length,
      lines: buildings.reduce((sum, building) => sum + building.lines, 0),
      breaches: buildings.filter((building) => building.risk === "breach").length,
      districts: districts.size
    }
  };
}

async function walk(directory: string, files: string[], limit: number): Promise<void> {
  if (files.length >= limit) return;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
    if (SKIP.has(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files, limit);
    else if (EXTENSIONS.has(path.extname(entry.name)) && files.length < limit) files.push(full);
  }
}

function inspect(source: string, file: string): string[] {
  const findings: string[] = [];
  if (/\beval\s*\(|\bnew\s+Function\s*\(|\briskyDynamicCall\s*\(/.test(source)) findings.push("critical: dynamic code execution");
  if (/password\s*[:=]\s*["'][^"']+["']/i.test(source)) findings.push("critical: possible hardcoded credential");
  const unfinished = new RegExp(["TO", "DO"].join("") + "|" + ["FIX", "ME"].join("") + "|" + ["HA", "CK"].join(""));
  if (unfinished.test(source)) findings.push("debt: unfinished work marked in source");
  if (source.split(/\r?\n/).length > 400) findings.push("debt: file is too large to inspect safely");
  if (file.endsWith(".test.ts") === false && /catch\s*\([^)]*\)\s*\{\s*\}/.test(source)) findings.push("risk: empty error handler");
  return findings;
}

function importSpecifiers(source: string): string[] {
  return [...source.matchAll(/(?:import|export)\s+(?:type\s+)?(?:[^"'`]*?\sfrom\s+)?["'](\.[^"']+)["']/g)].map((match) => match[1]);
}

function traceRoads(buildings: readonly Building[], imports: ReadonlyMap<string, readonly string[]>, root: string): Road[] {
  const known = new Set(buildings.map((building) => building.path));
  const byPath = new Map(buildings.map((building) => [building.path, building.id]));
  const roads: Road[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string, kind: Road["kind"]) => {
    if (from === to || seen.has(`${kind}:${from}:${to}`)) return;
    seen.add(`${kind}:${from}:${to}`);
    roads.push({ from, to, kind });
  };
  for (const building of buildings) {
    for (const spec of imports.get(building.path) ?? []) {
      const resolved = resolveImport(root, building.path, spec, known);
      const target = resolved ? byPath.get(resolved) : undefined;
      if (target) add(building.id, target, "import");
    }
  }
  const byDistrict = new Map<string, Building[]>();
  for (const building of buildings) {
    const group = byDistrict.get(building.district) ?? [];
    group.push(building);
    byDistrict.set(building.district, group);
  }
  for (const group of byDistrict.values()) {
    const ordered = [...group].sort((left, right) => left.path.localeCompare(right.path));
    for (let index = 1; index < ordered.length; index += 1) add(ordered[index - 1].id, ordered[index].id, "call");
  }
  return roads.slice(0, 500);
}

function resolveImport(root: string, fromFile: string, spec: string, known: ReadonlySet<string>): string | undefined {
  const base = path.normalize(path.join(path.dirname(fromFile), spec));
  const stripped = base.replace(/\.(tsx|ts|jsx|js|mjs|json)$/, "");
  const candidates = [base, stripped, `${stripped}.ts`, `${stripped}.tsx`, `${stripped}.js`, `${stripped}.mjs`, `${stripped}.json`, path.join(stripped, "index.ts"), path.join(stripped, "index.js")];
  for (const candidate of candidates) {
    const relative = path.relative(root, path.join(root, candidate));
    if (known.has(relative)) return relative;
  }
  return undefined;
}

function slug(value: string): string {
  return value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}
