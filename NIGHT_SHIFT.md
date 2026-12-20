# Night Shift hackathon checklist

Submissions close **Wednesday, December 23, 11:59 PM IST**.
Hackathon page: https://wemakedevs.org/hackathons/nightshift

## Setup

- [x] Tirion installed (CLI `tirion`, plus `~/Applications/Tirion.app`)
- [x] Omega CLI installed (`omega` 1.8.3)
- [x] Project scaffolded with `omega init`, Omega libraries installed
- [x] Public GitHub repo created
- [x] Omega starred on GitHub (HomeView draw)
- [ ] AWS Bedrock credentials connected to Tirion and Omega
- [ ] SonarQube Cloud: sign up with GitHub and import this repo

## Qualifying (needed to be judged)

- [ ] Built with Tirion, repo connected to SonarQube, quality gate passing on `main`
- [ ] Agents run on Omega, on their own, for **at least 6 hours**, with a log in `runs/`
- [ ] Pull-the-plug test: stop mid-job, restart, and it carries on from the last saved step
- [ ] README explains what the agents do and how to run them
- [ ] Demo video of 3 minutes or less: Tirion building, agents working, pull-the-plug test
- [ ] Feedback form on Tirion and Omega (keep notes while building)

## Bonus

- [ ] Morning report from the agents (Slack/Discord message, email digest, dashboard...)
- [ ] Posts on X and LinkedIn tagging @SonarSource, @FutureAGI_, @WeMakeDevs (links go in the submission)

## Starter prompt for Tirion

Open Tirion in this folder and paste this, with your chore filled in:

> Create a new Node.js project for an Omega agent team. Install @future-agi/omega-core, @future-agi/omega-sdk and @future-agi/omega-memory from npm (never install anything from the @omega scope). Use github.com/future-agi/omega as the reference, especially examples/cookbook/39-crash-safe-workflow and examples/cookbook/41-nightly-scheduled-agent. Build two agents that work together on [describe your chore]. Save their progress to disk so a restarted process picks up from its last saved step, and write a timestamped log of every step to a runs/ folder. Add a README with setup steps and a .env.example file. Plan first, then build, and keep the SonarQube checks passing.

For the most points, have the Omega agents hand each code change to Tirion (`tirion --prompt "..."`, see Omega cookbook recipe 52) and merge nothing until SonarQube passes it.
