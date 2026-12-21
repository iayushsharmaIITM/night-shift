# CODEWORLD

A repository becomes a neon city. A small Omega crew takes the night shift: it surveys every file, groups findings, prepares safe repairs on a new branch, holds critical changes for morning approval, and leaves a report. The result stays closed unless the SonarQube Cloud quality gate passes.

Built for the [Night Shift hackathon](https://wemakedevs.org/hackathons/nightshift). Agents run on Omega. Finished workflow steps are checkpointed, and completed tool steps are stored in a durable tool journal so they are not executed again after a crash.

## Setup

```bash
cd ~/Developer/codeworld
npm install
cp .env.example .env
```

`.env` is gitignored. Fill in only what you use:

| Variable | Purpose |
| --- | --- |
| `OMEGA_MODEL_API_KEY` | Hosted model credential. Leave empty while the agent spec stays on the echo model. |
| `OMEGA_MODEL_BASE_URL` | Model API base URL. |
| `OMEGA_MODEL` | Model id when not using echo. |
| `SONARQUBE_TOKEN` | SonarQube Cloud user token. Never commit it. |
| `SONARQUBE_PROJECT_KEY` | SonarCloud project key. |
| `SONARQUBE_ORGANIZATION` | SonarCloud organization key. |
| `SONARQUBE_HOST` | Defaults to `https://sonarcloud.io`. |

Connect the public GitHub repository to SonarQube Cloud, then put the project key and token in `.env`. The night shift calls `GET /api/qualitygates/project_status` and `GET /api/issues/search`. Failed gate issues are written to `runs/tirion-prompt.md` and handed to Tirion with `tirion --prompt runs/tirion-prompt.md`. No merge and no opened result is recorded unless the gate status is `OK` and the survey has no critical buildings.

## Run the city

```bash
npm start
```

Open http://127.0.0.1:4173. Drag to move. Buildings are colored by risk: rose for a breach, amber for watch, green for clear. Import roads are bright; district streets are amber. Click a building, or use the directory, to read its finding and the proposed patch.

## Run the night shift

```bash
npm run shift
```

Survey another repository:

```bash
npx tsx src/cli.ts ~/src/some-repo
```

The crew writes `runs/city.json`, groups findings in the morning report, and checks out `codeworld/night-shift` when the target is a clean git repository. Empty error handlers get a safe `console.error` patch and a commit that contains no secrets. Critical findings, including hardcoded credentials, are not edited and are not committed. If the working tree is already dirty, patches are written under `runs/patches/` and the tree is left untouched.

`runs/omega-runs.json.tool-journal.json` is the Omega durable tool journal. Its run id stays stable across a resume, so a tool step that already succeeded is replayed instead of run again. `runs/release.json` is `opened: true` only when the quality gate passes.

## Six-hour unattended run

```bash
npm run unattended
```

This runs for six hours (`CODEWORLD_UNATTENDED_MS`, default `21600000`). It appends timestamped lines to `runs/night-shift.log` about every fifteen minutes (`CODEWORLD_HEARTBEAT_MS`). At the start it performs one real stop and resume: `src/cli.ts --crash-after=repair` exits 86, then a second process continues from the Omega checkpoint. The log shows `process stopped after repair` and `power restored`.

The recorded run started at `2026-12-21T14:41:09Z` and wrote `watch complete` at `2026-12-21T20:41:12Z`. The stop is `process stopped after repair` at `14:41:11Z`. The resume is `power restored; resuming from after_superstep checkpoint, completed: survey, triage, repair` at `14:41:12Z`, with no second survey. Heartbeats continue every fifteen minutes until the end.

Leave the process running. Do not delete `runs/` during the six hours.

## Pull the plug

Stop the process after repairs are prepared, then start it again:

```bash
npx tsx src/cli.ts . --crash-after=repair
npm run shift
```

The second command resumes from the Omega checkpoint and does not repeat finished steps. `runs/night-shift.log` keeps every timestamped step, and `runs/morning-report.md` is the handover.

`CODEWORLD_STATE_DIR` can point the run files somewhere other than `./runs`.

## Checks

```bash
npm test
npx tsc --noEmit
```

`npm test` covers the city survey, crash resume, the absent tool-journal warning, journal replay, SonarQube failure blocking, safe-patch branching, and report generation. It does not call SonarQube Cloud.

## Submission

- Public repository: https://github.com/iayushsharmaIITM/night-shift
- SonarQube Cloud: https://sonarcloud.io/project/overview?id=iayushsharmaIITM_night-shift
  The project key is `iayushsharmaIITM_night-shift`. On `2026-12-21` the analyzed `main` had no open issues, ratings A, and quality-gate status `NONE` because no gate result was computed. Do not weaken a condition to force `OK`. Set `SONARQUBE_TOKEN` and run the scanner so the next analysis can compute the gate. The night shift still refuses to open a result until that status is `OK`.
- Run log: `runs/night-shift.log`, including the six-hour watch and one genuine stop-and-resume.
- Morning report: `runs/morning-report.md`.
- Demo, under three minutes: open the city at http://127.0.0.1:4173, show a breach held back and a safe patch on `codeworld/night-shift`, then show the log line `power restored` and `runs/release.json` staying closed when the gate is not `OK`.
- Tirion and Omega feedback: the durable journal removed `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` and replayed a succeeded tool step instead of executing it again. A checkpoint still skips finished steps, which the pull-the-plug log shows. The crew refused the critical test fixture and did not put it on `codeworld/night-shift`. `tirion --prompt` is the right handoff for a failed cloud gate; it was not invoked on the six-hour run because SonarQube Cloud was not configured, and the local critical finding was enough to keep the result closed.

Critical findings are never auto-applied. They stay in the morning report for approval.
