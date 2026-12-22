import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { corporatePlatformClient } from "../../clients/corporate-platform.client.js";
import { logger } from "../../shared/logging/logger.js";

const MAX_MARKETPLACE_RESULTS = 20;

export const searchMarketplaceCredits = betaZodTool({
  name: "search_marketplace_credits",
  description:
    "Search marketplace credits by methodology, maximum price per tonne, country, vintageFrom/vintageTo, and SDGs (1-17). The optional limit defaults to 10 and is capped at 20. complianceFramework (csrd, cbam, corsia, sbti, ghg-protocol) is not applied as a marketplace filter and is reported as unapplied.",
  inputSchema: z.object({
    methodology: z.string().optional(),
    maxPricePerTonne: z.number().optional(),
    country: z.string().optional(),
    vintageFrom: z.number().int().optional(),
    vintageTo: z.number().int().optional(),
    sdgs: z.array(z.number().int().min(1).max(17)).optional(),
    limit: z.number().int().positive().optional(),
    complianceFramework: z
      .enum(["csrd", "cbam", "corsia", "sbti", "ghg-protocol"])
      .optional(),
  }),
  run: async (input) => {
    const limit = Math.min(input.limit ?? 10, MAX_MARKETPLACE_RESULTS);
    const unappliedFilters = input.complianceFramework
      ? ["complianceFramework"]
      : undefined;

    try {
      const result = await corporatePlatformClient.listMarketplaceCredits({
        ...(input.methodology === undefined
          ? {}
          : { methodology: input.methodology }),
        ...(input.maxPricePerTonne === undefined
          ? {}
          : { priceMax: input.maxPricePerTonne }),
        ...(input.country === undefined ? {} : { country: input.country }),
        ...(input.vintageFrom === undefined
          ? {}
          : { vintageFrom: input.vintageFrom }),
        ...(input.vintageTo === undefined
          ? {}
          : { vintageTo: input.vintageTo }),
        ...(input.sdgs === undefined ? {} : { sdgs: input.sdgs }),
        limit,
      });
      const results = result.data.slice(0, limit).map((credit) => ({
        creditId: credit.id,
        projectName: credit.projectName,
        methodology: credit.methodology ?? null,
        vintage: credit.vintage ?? null,
        country: credit.country ?? null,
        pricePerTonne: credit.pricePerTon,
        available: credit.availableAmount,
      }));

      if (results.length === 0) {
        return JSON.stringify({
          total: result.total,
          results,
          ...(unappliedFilters ? { unappliedFilters } : {}),
          message: "No marketplace credits matched the search criteria.",
        });
      }

      return JSON.stringify({
        total: result.total,
        results,
        ...(unappliedFilters ? { unappliedFilters } : {}),
      });
    } catch (error) {
      const caughtError = error as {
        message?: unknown;
        status?: unknown;
        response?: { status?: unknown };
      };
      const message =
        typeof caughtError?.message === "string"
          ? caughtError.message
          : String(error);
      const status =
        typeof caughtError?.response?.status === "number"
          ? caughtError.response.status
          : typeof caughtError?.status === "number"
            ? caughtError.status
            : undefined;
      logger.error({ message, status }, "Marketplace search failed");
      return JSON.stringify({
        error: "marketplace search unavailable",
        message:
          "The marketplace search could not be completed. Please try again later.",
        ...(unappliedFilters ? { unappliedFilters } : {}),
      });
    }
  },
});

// Buyer-preference lookup (issue #581) — grounds a recommendation in the
// buyer's existing holdings/diversification instead of shortlisting purely
// off the marketplace search above.
export const getBuyerPortfolio = betaZodTool({
  name: "get_buyer_portfolio",
  description:
    "Fetch a buyer's current carbon credit portfolio (summary metrics and holdings) to ground credit recommendations in their existing diversification, risk profile, and prior purchases.",
  inputSchema: z.object({
    companyId: z.string(),
  }),
  run: async (input) => {
    const portfolio = await corporatePlatformClient.getPortfolio(
      input.companyId,
    );
    return JSON.stringify(portfolio);
  },
});

export const discoveryTools = [searchMarketplaceCredits, getBuyerPortfolio];
