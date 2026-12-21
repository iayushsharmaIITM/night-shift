import { spawn } from "node:child_process";

export interface SonarIssue {
  readonly key: string;
  readonly severity: string;
  readonly message: string;
  readonly component: string;
  readonly line?: number;
}

export interface SonarReport {
  readonly configured: boolean;
  readonly status: "OK" | "WARN" | "ERROR" | "NONE";
  readonly projectKey?: string;
  readonly issues: readonly SonarIssue[];
  readonly error?: string;
}

export interface ReleaseDecision {
  readonly opened: boolean;
  readonly reason: string;
}

export interface FetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type FetchLike = (input: string | URL, init?: { headers?: Record<string, string> }) => Promise<FetchResponse>;

export function releaseDecision(report: SonarReport, localBreaches: number): ReleaseDecision {
  if (localBreaches > 0) return { opened: false, reason: "critical findings are still open" };
  if (!report.configured) return { opened: false, reason: "SonarQube Cloud is not configured" };
  if (report.status !== "OK") return { opened: false, reason: `SonarQube quality gate is ${report.status}` };
  return { opened: true, reason: "SonarQube quality gate passed" };
}

export function renderTirionPrompt(report: SonarReport, localBreaches: number): string {
  const lines = [
    "CODEWORLD night shift stopped before opening a result.",
    `SonarQube quality gate: ${report.configured ? report.status : "UNCONFIGURED"}.`,
    `Local critical buildings: ${localBreaches}.`,
    "Do not merge and do not open the final result until the quality gate is OK.",
    "",
    "Failed issues:"
  ];
  if (report.issues.length === 0) lines.push("- No SonarQube issues were returned.");
  for (const issue of report.issues) {
    lines.push(`- ${issue.severity} ${issue.component}:${issue.line ?? "?"} ${issue.message} (${issue.key})`);
  }
  if (report.error) lines.push("", `Request note: ${report.error}`);
  return `${lines.join("\n")}\n`;
}

export async function querySonarQualityGate(env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): Promise<SonarReport> {
  const token = env.SONARQUBE_TOKEN?.trim() ?? "";
  const projectKey = env.SONARQUBE_PROJECT_KEY?.trim() ?? "";
  const host = (env.SONARQUBE_HOST?.trim() || "https://sonarcloud.io").replace(/\/$/, "");
  const organization = env.SONARQUBE_ORGANIZATION?.trim() ?? "";
  if (!token || !projectKey) return { configured: false, status: "NONE", issues: [] };
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  try {
    const gateUrl = new URL("/api/qualitygates/project_status", host);
    gateUrl.searchParams.set("projectKey", projectKey);
    const issuesUrl = new URL("/api/issues/search", host);
    issuesUrl.searchParams.set("componentKeys", projectKey);
    issuesUrl.searchParams.set("resolved", "false");
    issuesUrl.searchParams.set("ps", "100");
    if (organization) {
      gateUrl.searchParams.set("organization", organization);
      issuesUrl.searchParams.set("organization", organization);
    }
    const gateResponse = await fetchImpl(gateUrl, { headers });
    if (!gateResponse.ok) {
      return { configured: true, status: "ERROR", projectKey, issues: [], error: `quality gate request failed: ${gateResponse.status}` };
    }
    const gateBody = await gateResponse.json() as { projectStatus?: { status?: string } };
    const status = normalizeStatus(gateBody.projectStatus?.status);
    const issuesResponse = await fetchImpl(issuesUrl, { headers });
    const issuesBody = issuesResponse.ok ? await issuesResponse.json() as { issues?: RawIssue[] } : { issues: [] };
    return { configured: true, status, projectKey, issues: (issuesBody.issues ?? []).map(toIssue) };
  } catch {
    return { configured: true, status: "ERROR", projectKey, issues: [], error: "quality gate request failed" };
  }
}

export function handoffToTirion(promptFile: string): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/env", ["tirion", "--prompt", promptFile], { stdio: "ignore" });
    child.on("error", () => resolve());
    child.on("exit", () => resolve());
  });
}

interface RawIssue {
  readonly key?: string;
  readonly severity?: string;
  readonly message?: string;
  readonly component?: string;
  readonly line?: number;
}

function toIssue(issue: RawIssue): SonarIssue {
  return {
    key: issue.key ?? "unknown",
    severity: issue.severity ?? "UNKNOWN",
    message: issue.message ?? "issue",
    component: issue.component ?? "unknown",
    line: issue.line
  };
}

function normalizeStatus(status: string | undefined): SonarReport["status"] {
  if (status === "OK" || status === "WARN" || status === "ERROR") return status;
  return "ERROR";
}
