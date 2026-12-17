import { agent, agentStep, createOmega, createProviderFromModel, defineWorkflow } from "@future-agi/omega-core";
const model = process.env.NS_MODEL ?? "ollama:gemma3:4b";
const demo = defineWorkflow({ name: "spike", steps: [agentStep("review", agent({ name: "Review", instructions: "Reply OK only", model, tools: [] }))] });
const app = createOmega({ providers: [createProviderFromModel(model, { env: { OLLAMA_HOST: "http://127.0.0.1:11434" }, totalTimeoutMs: 60000 })] });
console.dir((await app.runWorkflow(demo, "Ping")).steps, { depth: 4 });
