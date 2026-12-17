import type { SonarClient } from "../integrations/sonar.ts";
import type { StepDef } from "../kernel/pipeline.ts";

export function qualityGateStep(client: Pick<SonarClient, "getQualityGate">): StepDef {
  return {
    id: "quality_gate",
    agent: "quality",
    async run({ previous, task }) {
      const branch = previous.push_branch?.branch ?? previous.repair?.branch ?? task.payload.branch;
      if (branch !== undefined && (typeof branch !== "string" || !branch.trim())) {
        throw new Error("Invalid branch for SonarQube quality gate.");
      }
      const gate = await client.getQualityGate(branch);
      if (gate.status === "ERROR") throw new Error("SonarQube quality gate: ERROR.");
      return { ...gate };
    },
  };
}
