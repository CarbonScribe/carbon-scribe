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
  DISCOVERY_ACTION_TYPES,
} from "../../shared/guardrails/approval-gate.js";
import {
  assertAllRecommendationsCited,
  assertCitationsForStatus,
} from "../../shared/guardrails/citation-policy.js";
import { logger } from "../../shared/logging/logger.js";
import type {
  AgentCitation,
  AgentRunRequest,
  AgentRunResult,
} from "../../shared/types/agent.types.js";
import { AgentCitationSchema } from "../../shared/types/agent.types.js";
import { discoveryTools } from "./discovery.tools.js";
import { cachedSystem } from "../../shared/llm/prompt-cache.js";
import { getRequestId } from "../../shared/context/request-context.js";
import { getRequestContext } from "../../shared/context/request-context.js";

const SYSTEM_PROMPT = `You are the credit-discovery agent for CarbonScribe's corporate marketplace.
Given a buyer's stated goals (methodology, maximum price per tonne, country, vintage range,
SDG co-benefits, and any compliance framework), search the marketplace using its supported
filters. A supplied compliance framework is not applied as a marketplace filter, so be
transparent about that limitation. Produce a shortlist of credits with a short justification
for each. Always cite the specific credit records you relied on. Never claim a credit is
"the best" without pointing to the data that supports it — this output feeds a compliance
review, not just a recommendation widget.`;

// Forces the final turn into machine-readable JSON so citations can be
// mapped onto the AgentCitation contract instead of scraped from prose.
const DiscoveryOutputSchema = z.object({
  recommendations: z.array(
    z.object({
      creditId: z.string(),
      justification: z.string(),
    }),
  ),
  citations: z.array(AgentCitationSchema),
  notes: z
    .string()
    .optional()
    .describe(
      "Explanation for an empty or partial shortlist, e.g. no credits matched the buyer's criteria or the marketplace search was unavailable.",
    ),
});

const outputFormat = betaZodOutputFormat(DiscoveryOutputSchema);

interface ToolCallRecord {
  name: string;
  input: unknown;
  output: unknown;
}

export async function runDiscoveryAgent(
  req: AgentRunRequest,
): Promise<AgentRunResult> {
  const requestSignal = getRequestContext()?.abortController.signal;
  const runner = anthropic.beta.messages.toolRunner(
    {
      model: DEFAULT_MODEL,
      max_tokens: 16000,
      max_iterations: env.agentMaxIterations,
      system: cachedSystem(SYSTEM_PROMPT, discoveryTools),
      tools: discoveryTools,
      output_config: { format: outputFormat },
      messages: [
        {
          role: "user",
          content: `Buyer request (JSON):\n${JSON.stringify(req.input, null, 2)}`,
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
          // block.content is either a string or an array of content blocks.
          // Normalise to the raw value so callers see what the tool returned.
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
      "Discovery agent",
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
      `Discovery agent aborted after exceeding its token budget (used ${cumulativeTokens} of ${env.agentMaxTokensPerRun} tokens).`,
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
      "Anthropic declined to complete this discovery request.",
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
      "Discovery agent finished without producing a text response.",
      cumulativeTokens,
    );
  }

  let parsed: z.infer<typeof DiscoveryOutputSchema>;
  try {
    parsed = outputFormat.parse(textBlock.text);
  } catch (err) {
    return failRun(
      req,
      toolCalls,
      `Discovery agent returned output that could not be parsed: ${
        err instanceof Error ? err.message : String(err)
      }`,
      cumulativeTokens,
    );
  }

  const citations: AgentCitation[] = parsed.citations;
  const decision = checkApproval({
    actionType: DISCOVERY_ACTION_TYPES.RECOMMEND_CREDITS,
    payload: { recommendations: parsed.recommendations, citations },
  });
  const status = decision === "auto-approved" ? "drafted" : "needs-approval";

  // An empty shortlist is a legitimate "nothing matched" outcome (see
  // `notes`), not an ungrounded claim — only a non-empty shortlist is
  // required to cite the records it's recommending (#705). That check only
  // guards "citations is empty at all"; assertAllRecommendationsCited
  // additionally guards against a shortlist where some, but not all,
  // recommendations are backed by a citation (#708) — rejecting the run
  // (status: "failed") rather than demoting it, consistent with how #705's
  // check is already handled immediately below.
  try {
    assertCitationsForStatus(status, citations, {
      allowEmpty: parsed.recommendations.length === 0,
    });
    assertAllRecommendationsCited(parsed.recommendations, citations);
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
    agent: "discovery",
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
      agent: "discovery",
      requestId: req.requestId,
      status,
      cumulativeTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
    },
    "agent run token usage",
  );

  return {
    agent: "discovery",
    requestId: req.requestId,
    status,
    output: {
      recommendations: parsed.recommendations,
      notes: parsed.notes,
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
    agent: "discovery",
    requestId: req.requestId,
    requestedBy: req.requestedBy,
    toolCalls,
    status: "failed",
  });
  logger.info(
    {
      agent: "discovery",
      requestId: req.requestId,
      status: "failed",
      cumulativeTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
    },
    "agent run token usage",
  );

  return {
    agent: "discovery",
    requestId: req.requestId,
    status: "failed",
    output: { error: message },
    errorCategory: errorInfo?.category,
    retryable: errorInfo?.retryable,
  };
}
