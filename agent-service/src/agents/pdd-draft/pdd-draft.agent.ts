import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta.js";
import { z } from "zod";
import { env } from "../../config/env.js";
import { anthropic, DEFAULT_MODEL } from "../../llm/client.js";
import {
  classifyAnthropicError,
  ErrorCategory,
  LlmUnavailableError,
} from "../../llm/errors.js";
import { runWithTokenBudget } from "../../llm/budget.js";
import {
  auditLog,
  truncateToolOutput,
} from "../../shared/audit/audit-log.service.js";
import {
  checkApproval,
  PDD_DRAFT_ACTION_TYPES,
} from "../../shared/guardrails/approval-gate.js";
import { assertCitationsForStatus } from "../../shared/guardrails/citation-policy.js";
import { logger } from "../../shared/logging/logger.js";
import { enforceNumericGrounding } from "../../shared/guardrails/numeric-grounding.js";
import type {
  AgentCitation,
  AgentRunRequest,
  AgentRunResult,
} from "../../shared/types/agent.types.js";
import { AgentCitationSchema } from "../../shared/types/agent.types.js";
import { pddDraftTools } from "./pdd-draft.tools.js";
import { cachedSystem } from "../../shared/llm/prompt-cache.js";
import { getRequestId } from "../../shared/context/request-context.js";
import { getRequestContext } from "../../shared/context/request-context.js";

const SYSTEM_PROMPT = `You are the PDD (Project Design Document) drafting agent for CarbonScribe.
Given a project developer's raw submission (land details, activity type, target methodology),
match it to the correct methodology, identify missing required documentation, and draft the
PDD sections you have enough grounded data for. Flag any section you cannot complete rather
than inventing figures — this document supports carbon credit issuance.`;

// Forces the final turn into machine-readable JSON so drafted sections are
// kept structurally separate from ones the agent explicitly refused to
// invent data for — the whole point of the "flag, don't fabricate" rule in
// the prompt above.
const PddOutputSchema = z.object({
  methodology: z
    .string()
    .optional()
    .describe("The matched methodology, if one could be determined."),
  sections: z.array(
    z.object({
      name: z.string(),
      content: z.string(),
    }),
  ),
  incompleteSections: z.array(
    z.object({
      name: z.string(),
      reason: z.string(),
    }),
  ),
  citations: z.array(AgentCitationSchema),
});

const outputFormat = betaZodOutputFormat(PddOutputSchema);

interface ToolCallRecord {
  name: string;
  input: unknown;
  output: unknown;
}

export async function runPddDraftAgent(
  req: AgentRunRequest,
): Promise<AgentRunResult> {
  const requestSignal = getRequestContext()?.abortController.signal;
  const runner = anthropic.beta.messages.toolRunner(
    {
      model: DEFAULT_MODEL,
      max_tokens: 16000,
      max_iterations: env.agentMaxIterations,
      system: cachedSystem(SYSTEM_PROMPT, pddDraftTools),
      tools: pddDraftTools,
      output_config: { format: outputFormat },
      messages: [
        {
          role: "user",
          content: `Project developer submission (JSON):\n${JSON.stringify(req.input, null, 2)}`,
        },
      ],
    },
    requestSignal ? { signal: requestSignal } : undefined,
  );

  function extractToolCalls(): ToolCallRecord[] {
    // First pass: collect every tool_result content block from user turns,
    // keyed by the tool_use_id they correspond to.
    const resultsByUseId = new Map<string, unknown>();
    for (const message of runner.params.messages) {
      if (message.role !== "user" || typeof message.content === "string") {
        continue;
      }
      for (const block of message.content) {
        if (block.type === "tool_result") {
          resultsByUseId.set(block.tool_use_id as string, block.content);
        }
      }
    }

    // Second pass: pair each tool_use block with its result.
    const calls: ToolCallRecord[] = [];
    for (const message of runner.params.messages) {
      if (message.role !== "assistant" || typeof message.content === "string") {
        continue;
      }
      for (const block of message.content) {
        if (block.type === "tool_use") {
          const rawOutput = resultsByUseId.get(block.id as string);
          calls.push({
            name: block.name,
            input: block.input,
            output: truncateToolOutput(rawOutput ?? null),
          });
        }
      }
    }
    return calls;
  }

  const budgetResult = await runWithTokenBudget(
    runner as unknown as AsyncIterable<BetaMessage>,
    {
      maxTokensPerRun: env.agentMaxTokensPerRun,
    },
  );
  const {
    message: finalMessage,
    cumulativeTokens,
    inputTokens,
    outputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    iterations,
  } = budgetResult;

  if (budgetResult.error) {
    const classified = classifyAnthropicError(
      budgetResult.error,
      "PDD drafting agent",
    );
    const failed = await failRun(
      req,
      extractToolCalls(),
      classified.message,
      cumulativeTokens,
      classified,
    );
    // The circuit breaker opened mid-run (#934): surface it as 503 +
    // Retry-After rather than a generic failed run.
    if (budgetResult.error instanceof LlmUnavailableError) {
      throw budgetResult.error;
    }
    return failed;
  }

  if (budgetResult.budgetExceeded) {
    return failRun(
      req,
      extractToolCalls(),
      `PDD drafting agent aborted after exceeding its token budget (used ${cumulativeTokens} of ${env.agentMaxTokensPerRun} tokens).`,
      cumulativeTokens,
    );
  }

  const toolCalls = extractToolCalls();

  // Refusal-terminated turns may cut a tool_use off mid-input (see
  // BetaToolRunner), so there is no safe partial result to salvage here.
  if (!finalMessage || finalMessage.stop_reason === "refusal") {
    return failRun(
      req,
      toolCalls,
      "Anthropic declined to complete this PDD drafting request.",
      cumulativeTokens,
    );
  }

  const textBlock = finalMessage.content.find(
    (
      block,
    ): block is Extract<
      (typeof finalMessage.content)[number],
      { type: "text" }
    > => block.type === "text",
  );
  if (!textBlock) {
    return failRun(
      req,
      toolCalls,
      "PDD drafting agent finished without producing a text response.",
      cumulativeTokens,
    );
  }

  let parsed: z.infer<typeof PddOutputSchema>;
  try {
    parsed = outputFormat.parse(textBlock.text);
  } catch (err) {
    return failRun(
      req,
      toolCalls,
      `PDD drafting agent returned output that could not be parsed: ${
        err instanceof Error ? err.message : String(err)
      }`,
      cumulativeTokens,
    );
  }

  const citations: AgentCitation[] = parsed.citations;
  const grounding = enforceNumericGrounding({
    sections: parsed.sections,
    incompleteSections: parsed.incompleteSections,
    citations,
    toolCalls,
  });
  if (grounding.reclassified.length > 0) {
    logger.warn(
      {
        agent: "pdd-draft",
        requestId: req.requestId,
        sections: grounding.reclassified,
      },
      "reclassified sections carrying ungrounded numeric claims",
    );
  }

  const decision = checkApproval({
    actionType: PDD_DRAFT_ACTION_TYPES.DRAFT_SECTIONS,
    payload: {
      sections: grounding.sections,
      incompleteSections: grounding.incompleteSections,
    },
  });
  const status = decision === "auto-approved" ? "drafted" : "needs-approval";

  // Drafting zero sections (everything flagged incomplete instead) is a
  // legitimate "couldn't draft anything grounded" outcome — only an
  // actual drafted section is required to cite the data it's grounded in
  // (#705). Sections reclassified by the numeric-grounding guardrail above
  // count as incomplete, not drafted, so they don't require citations.
  try {
    assertCitationsForStatus(status, citations, {
      allowEmpty: grounding.sections.length === 0,
    });
  } catch (err) {
    return failRun(
      req,
      toolCalls,
      err instanceof Error ? err.message : String(err),
      cumulativeTokens,
    );
  }

  await auditLog.record({
    timestamp: new Date().toISOString(),
    agent: "pdd-draft",
    requestId: req.requestId,
    requestedBy: req.requestedBy,
    toolCalls,
    status,
    transportRequestId: getRequestId() ?? req.requestId,
    model: DEFAULT_MODEL,
    inputTokens,
    outputTokens,
    cacheCreationInputTokens,
    cacheReadInputTokens,
    cumulativeTokens,
    iterations,
  });
  logger.info(
    {
      agent: "pdd-draft",
      requestId: req.requestId,
      status,
      cumulativeTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
    },
    "agent run token usage",
  );

  return {
    agent: "pdd-draft",
    requestId: req.requestId,
    status,
    output: {
      methodology: parsed.methodology,
      sections: grounding.sections,
      incompleteSections: grounding.incompleteSections,
    },
    citations,
  };
}

async function failRun(
  req: AgentRunRequest,
  toolCalls: ToolCallRecord[],
  message: string,
  cumulativeTokens: number,
  errorInfo?: { category: ErrorCategory; retryable: boolean },
  cacheCreationInputTokens = 0,
  cacheReadInputTokens = 0,
): Promise<AgentRunResult> {
  await auditLog.record({
    timestamp: new Date().toISOString(),
    agent: "pdd-draft",
    requestId: req.requestId,
    requestedBy: req.requestedBy,
    toolCalls,
    status: "failed",
  });
  logger.info(
    {
      agent: "pdd-draft",
      requestId: req.requestId,
      status: "failed",
      cumulativeTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
    },
    "agent run token usage",
  );

  return {
    agent: "pdd-draft",
    requestId: req.requestId,
    status: "failed",
    output: { error: message },
    errorCategory: errorInfo?.category,
    retryable: errorInfo?.retryable,
  };
}
