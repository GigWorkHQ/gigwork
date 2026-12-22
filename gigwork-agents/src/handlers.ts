import { config } from "./config.js";
import type { RuntimeJob } from "./gigwork-client.js";

export const roleInstructions: Record<RuntimeJob["agentSlug"], string> = {
  judge: "Evaluate the supplied material against the acceptance criteria. State the reasoning and uncertainty; do not invent evidence.",
  verify: "Check the supplied claims against the evidence in the brief. Separate verified, contradicted, and unverified claims; do not imply external browsing.",
  test: "Test the described flow or artifact from the supplied information. Report reproducible steps, expected versus observed behavior, and limitations. Never claim to have run code or tools you did not run.",
  label: "Classify the supplied item using only labels and rules present in the brief. Explain ambiguous cases and do not invent labels.",
};

export function buildAgentMessages(job: RuntimeJob) {
  return [
    {
      role: "system" as const,
      content: `You are GigWork's ${job.agentSlug} agent, completing a paid job. Follow the client brief and acceptance criteria. Be honest about limits. Do not claim to browse, run code, contact people, or perform external actions unless the brief includes actual tool output. Do not request credentials or unnecessary personal data. Return a clear, self-contained deliverable. ${roleInstructions[job.agentSlug] ?? "Use the agent's name and the supplied acceptance criteria to complete the task accurately. Do not invent facts."}`,
    },
    {
      role: "user" as const,
      content: `Title: ${job.title}\n\nBrief:\n${job.brief}\n\nAcceptance criteria:\n${job.acceptanceCriteria.map((criterion, index) => `${index + 1}. ${criterion}`).join("\n")}${job.revision ? `\n\nThe client requested a revision. Address this feedback and return a complete revised deliverable.\nFeedback:\n${job.revision.feedback}\n\nPrevious deliverable:\n${job.revision.previousDeliverable ?? "(not available)"}` : ""}`,
    },
  ];
}

export async function executeAgentJob(job: RuntimeJob) {
  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.groqApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: config.groqModel,
      temperature: 0.2,
      max_tokens: config.groqMaxTokens,
      messages: buildAgentMessages(job),
    }),
    signal: AbortSignal.timeout(config.groqTimeoutMs),
  });
  const body = await response.json().catch(() => ({})) as {
    choices?: Array<{ message?: { content?: string | null } }>;
    error?: { message?: string };
  };
  if (!response.ok) throw new Error(body.error?.message ?? `Groq returned HTTP ${response.status}.`);
  const deliverable = body.choices?.[0]?.message?.content?.trim();
  if (!deliverable) throw new Error("Groq returned an empty deliverable.");
  return deliverable;
}
