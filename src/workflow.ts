import fs from "node:fs";

import { readJson, writeJson } from "./store.ts";

import {
  ToolRegistry,
  defineWorkflow,
  inputStep,
  toolStep,
  outputStep,
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
} from "@future-agi/omega-core";

export const STEPS = ["fix", "check", "publish", "gate"] as const;
export type StepName = (typeof STEPS)[number];

export type StepOutput = Record<string, string | number | boolean>;

export interface IssueRun {
  ok: boolean;
  stage: string;
  reason: string;
  output: StepOutput;
  resumedAt?: string;
}

interface SavedCheckpoint {
  issueKey: string;
  checkpoint: { nextNodeIds?: string[] } | unknown;
}

interface WorkflowStep {
  nodeId: string;
  status: string;
  error?: string;
}

interface WorkflowResult {
  status: string;
  output?: unknown;
  steps?: WorkflowStep[];
}

export async function runIssue(
  issueKey: string,
  steps: Record<StepName, (issueKey: string) => Promise<StepOutput>>,
  checkpointPath: string,
  onStep: (step: string) => void = () => {},
): Promise<IssueRun> {
  const tools = new ToolRegistry();
  for (const name of STEPS) {
    tools.register({
      name,
      description: name,
      inputSchema: { key: "string" },
      execute: async ({ key }) => {
        onStep(name);
        return steps[name](key);
      },
    });
  }

  const workflow = defineWorkflow({
    id: "issue",
    name: "issue",
    steps: [
      inputStep(),
      ...STEPS.map((name) =>
        toolStep(name, name, { arguments: { key: "{{input.key}}" } }),
      ),
      outputStep("final", { inputFrom: "nodes.gate.content" }),
    ],
  }).workflow;

  const runner = new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools, providers: new ProviderRegistry() }),
    agents: [],
    onEvent: (event) => {
      if (event.kind === "workflow.checkpointed") {
        writeJson(checkpointPath, { issueKey, checkpoint: event.checkpoint });
      }
    },
  });

  let resumedAt: string | undefined;
  const saved = readJson<SavedCheckpoint | undefined>(checkpointPath, undefined);
  let result: WorkflowResult;
  if (saved !== undefined && saved.issueKey === issueKey) {
    const nextNodeIds = (saved.checkpoint as { nextNodeIds?: string[] })
      .nextNodeIds;
    resumedAt = nextNodeIds?.[0];
    result = await runner.resume(
      workflow,
      { input: { key: issueKey } },
      { checkpoint: saved.checkpoint },
    ) as WorkflowResult;
  } else {
    result = await runner.run(workflow, { input: { key: issueKey } }) as WorkflowResult;
  }

  try {
    fs.rmSync(checkpointPath, { force: true });
  } catch {
    // ignore missing or already-removed checkpoint files
  }

  if (result.status === "succeeded") {
    const run: IssueRun = {
      ok: true,
      stage: "done",
      reason: "",
      output: result.output as StepOutput,
    };
    if (resumedAt !== undefined) run.resumedAt = resumedAt;
    return run;
  }

  const failed = (result.steps ?? []).findLast((step) => step.error);
  return {
    ok: false,
    stage: failed?.nodeId ?? "unknown",
    reason: failed?.error ?? "",
    output: {},
  };
}