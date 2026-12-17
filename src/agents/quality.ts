import { setTimeout as sleep } from "node:timers/promises";
import { AnalysisNotFound, type SonarClient } from "../integrations/sonar.ts";
import { NonRetryableError, type StepDef } from "../kernel/pipeline.ts";
import { redactDeep } from "../redact.ts";

export function qualityGateStep(client: Pick<SonarClient, "getQualityGate">, poll?: { intervalMs: number }): StepDef {
  return {
    id: "quality_gate",
    agent: "quality",
    async run({ previous, task, signal }) {
      const branch = previous.push_branch?.branch ?? previous.repair?.branch ?? task.payload.branch;
      if (branch !== undefined && (typeof branch !== "string" || !branch.trim())) {
        throw new Error("Invalid branch for SonarQube quality gate.");
      }
      if (poll && (!branch || branch !== previous.push_branch?.branch)) throw new NonRetryableError("Missing pushed branch");
      for (let attempt = 0; attempt < 12; attempt++) {
        if (attempt && poll) await sleep(poll.intervalMs, undefined, { signal });
        signal.throwIfAborted();
        try {
          const gate = await client.getQualityGate(branch);
          if (poll && gate.branch !== branch) throw new NonRetryableError("SonarQube gate branch mismatch");
          if (gate.status === "ERROR") {
            const message = "SonarQube quality gate: ERROR.";
            if (poll) throw Object.assign(new NonRetryableError(message), { output: redactDeep(gate) });
            throw new Error(message);
          }
          if (!poll || gate.status === "OK") return redactDeep({ ...gate });
        } catch (error) {
          if (!poll || !(error instanceof AnalysisNotFound)) throw error;
        }
      }
      throw new NonRetryableError("SonarQube branch analysis unavailable after 12 checks");
    },
  };
}
