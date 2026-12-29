import { openai } from "@ai-sdk/openai";

// Model is env-configurable so we can trade cost/latency/quality without code changes.
export const MODEL_ID = process.env.OPENAI_MODEL ?? "gpt-5.4-mini";
export const model = () => openai(MODEL_ID);
