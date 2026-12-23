# Night Crew

A night shift for your SonarQube backlog. It fixes small issues one at a time, tests each fix, and leaves pull requests for you to review in the morning.

[SonarQube project and quality gate](https://sonarcloud.io/project/overview?id=athacoder_night-crew) · [The 6-hour log](runs/night/night-shift.log) · [Morning report](runs/night/morning-report.html) · [Pull requests it opened](https://github.com/athacoder/boltons/pulls) · [Demo video](https://youtu.be/-iEMv2FJpGs)

## The problem

Static analysis finds hundreds of small issues that nobody has time for. Each one is easy, but each one also needs a branch, a test run, a scan and a review, so the backlog only grows. Night Crew does the repetitive part while nobody is at the keyboard, and rejects an edit when a check fails.

## The run

One unattended shift on 2026-12-23, 11:56:50 to 17:59:51 UTC: **6.1 hours**, on one laptop, with a local model.

| Open issues before | Queued | Attempted | Kept | Rejected | Pull requests | Restarts |
|---|---|---|---|---|---|---|
| 342 | 99 | 99 | **98** | 1 | 23 | 0 |

- The queue was empty after 2.4 hours. For the rest of the shift the Scout checked for new issues every 15 minutes.
- 3 issues needed more than one attempt. The rejected one kept failing: SonarQube suggests `!=` there, but inside `__ne__` that makes the method call itself forever, and the tests caught it.
- The kill and restart in the video is from a separate test before this shift.
- The log is as the crew wrote it. The report was rendered again after the shift, from the crew's saved results, with a clearer layout.

![Top of the morning report](runs/night/morning-report.png)

Target: [athacoder/boltons](https://github.com/athacoder/boltons), a fork of [mahmoud/boltons](https://github.com/mahmoud/boltons), a Python library with 621 tests. Pull requests are opened only on the fork.

## The crew

| Role | Job | Uses a model |
|---|---|---|
| Scout | Reads the open issues from SonarQube Cloud and queues only 8 low-risk rules | No |
| Fixer | Gives one issue to Tirion, which edits the file | Yes, a local one |
| Checker | Rejects edits away from the reported line, edits to other files, large edits, and anything that fails the test suite. Commits the rest | No |
| Publisher | Opens one pull request per file and waits for the SonarQube quality gate. If the gate fails, the fix is taken back out | No |

Only one role uses a model, on purpose: the checks that decide what is kept are plain code. An issue gets up to 3 attempts, and the next attempt is told why the last one was rejected. **The crew never merges.** A person does that.

## How the three tools work together

- **SonarQube Cloud** supplies the work and judges it: the backlog comes from its API, and every pull request waits for its quality gate.
- **Tirion** wrote the crew's code, and is also the nightly Fixer.
- **Omega** runs each issue as a workflow of four steps, `fix`, `check`, `publish`, `gate`, and starts Tirion as a subagent. Its checkpoint is saved to disk after every step.

## Pull the plug yourself

Needs Node 22.18 or later, git, the GitHub CLI signed in, Tirion set up with any model, and a clone of **your own fork** of a Python project that is on SonarQube Cloud, with a Python environment that runs its tests.

```sh
npm install
export REPO=~/yourfork PYTHON=~/yourfork/.venv/bin/python GH=gh
export PROJECT_KEY=you_yourfork SLUG=you/yourfork ORG=your-sonar-org BASE=main
export MODEL_URL=http://127.0.0.1:11434/api/version RUN_DIR=runs/plug-test LIMIT=1
node src/crew.ts
```

In a second terminal, wait for `step publish` in `runs/plug-test/night-shift.log`, then `kill -9` the node process. Run `node src/crew.ts` again. The log shows `restarted` and then `step publish`: the fix and the tests are not repeated.

For a night, drop `LIMIT` and set `SHIFT_HOURS`. When the queue is empty, the Scout checks for new issues every 15 minutes.

| Variable | Meaning | Default |
|---|---|---|
| `REPO`, `PYTHON` | The local clone and its Python | required |
| `PROJECT_KEY`, `SLUG`, `ORG`, `BASE` | SonarQube project, GitHub repository, SonarQube organisation, target branch | our boltons fork |
| `SHIFT_HOURS`, `LIMIT` | Length of the shift, most issues to try | 7, no limit |
| `TIRION`, `GH` | The commands to run | `tirion`, `gh.exe` |
| `MODEL_URL` | Address checked before each attempt, so a stopped model server pauses the shift | Ollama's |

## Limits

- "Kept" means the edit was at the reported line, the tests passed and the quality gate passed. It doesn't prove the change is right, which is why a person reviews it.
- After a crash, the step that was interrupted runs again. Finished steps don't.
- Nothing restarts the program by itself after a crash. Run the same command again.
- It handles 8 rules in Python files, all of them small and mechanical.

## Tools used

| Tool | What it did |
|---|---|
| [Tirion](https://github.com/tirioncode/tirion) | Main build tool: wrote the code in `src/`. Also runs as the nightly Fixer |
| [Omega](https://docs.futureagi.com/docs/omega) | Runs the per-issue workflow, checkpoints and the Fixer subagent |
| [SonarQube Cloud](https://sonarcloud.io) | The backlog, the pull request checks, and the quality gate on this repository |
| Qwen4-35B-A3B, run locally with llama.cpp | The model behind Tirion, for the build and for the shift |
| Ollama with qwen2.5 7B | Tried as the nightly model in trials, then replaced because it failed easy fixes |
| Claude Code | Planning, the specifications given to Tirion, acceptance checks, code review, the scripts that start and record the crew, and drafts of this README and the video script |
| GitHub CLI | Opens the pull requests |

## Licence

MIT
