import axios from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getPortfolioMock = vi.fn();
const listMarketplaceCreditsMock = vi.fn();
vi.mock("../../clients/corporate-platform.client.js", () => ({
  corporatePlatformClient: {
    getPortfolio: (...args: unknown[]) => getPortfolioMock(...args),
    listMarketplaceCredits: (...args: unknown[]) =>
      listMarketplaceCreditsMock(...args),
  },
}));

const { getBuyerPortfolio, searchMarketplaceCredits, discoveryTools } =
  await import("./discovery.tools.js");
const { logger } = await import("../../shared/logging/logger.js");

describe("searchMarketplaceCredits tool", () => {
  beforeEach(() => {
    listMarketplaceCreditsMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps buyer criteria and returns a compact result", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({
      data: [
        {
          id: "credit-1",
          projectName: "Forest Project",
          methodology: "REDD+",
          vintage: 2024,
          country: "Brazil",
          pricePerTon: 14.25,
          availableAmount: 500,
          details: "omitted",
        },
      ],
      total: 1,
    });

    const result = await searchMarketplaceCredits.run({
      methodology: "REDD+",
      maxPricePerTonne: 20,
      country: "Brazil",
      vintageFrom: 2020,
      vintageTo: 2025,
      sdgs: [13, 15],
      complianceFramework: "corsia",
      limit: 6,
    });

    expect(listMarketplaceCreditsMock).toHaveBeenCalledWith({
      methodology: "REDD+",
      priceMax: 20,
      country: "Brazil",
      vintageFrom: 2020,
      vintageTo: 2025,
      sdgs: [13, 15],
      limit: 6,
    });
    expect(JSON.parse(result as string)).toEqual({
      total: 1,
      results: [
        {
          creditId: "credit-1",
          projectName: "Forest Project",
          methodology: "REDD+",
          vintage: 2024,
          country: "Brazil",
          pricePerTonne: 14.25,
          available: 500,
        },
      ],
      unappliedFilters: ["complianceFramework"],
    });
  });

  it("defaults the result limit to 10", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({ data: [], total: 0 });

    await searchMarketplaceCredits.run({ country: "Brazil" });

    expect(listMarketplaceCreditsMock).toHaveBeenCalledWith({
      country: "Brazil",
      limit: 10,
    });
  });

  it("does not send undefined filter keys", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({ data: [], total: 0 });

    await searchMarketplaceCredits.run({});

    expect(listMarketplaceCreditsMock).toHaveBeenCalledWith({ limit: 10 });
  });

  it("passes SDGs as a numeric array for the client's repeated-key query serialization", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({ data: [], total: 0 });

    await searchMarketplaceCredits.run({ sdgs: [13, 15] });

    expect(listMarketplaceCreditsMock).toHaveBeenCalledWith({
      sdgs: [13, 15],
      limit: 10,
    });
  });

  it("serializes SDGs as repeated query keys with the corporate client serializer", () => {
    const url = axios.create().getUri({
      url: "/api/v1/marketplace/search",
      params: { sdgs: [13, 15] },
      paramsSerializer: { indexes: null },
    });

    expect(url).toBe("/api/v1/marketplace/search?sdgs=13&sdgs=15");
  });

  it("caps the requested and returned result count at 20", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({
      data: Array.from({ length: 25 }, (_, index) => ({
        id: `credit-${index}`,
        projectName: `Project ${index}`,
        pricePerTon: 10,
        availableAmount: 100,
      })),
      total: 25,
    });

    const result = await searchMarketplaceCredits.run({ limit: 100 });

    expect(listMarketplaceCreditsMock).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 20 }),
    );
    expect(JSON.parse(result as string).results).toHaveLength(20);
  });

  it("returns a structured payload when no credits match", async () => {
    listMarketplaceCreditsMock.mockResolvedValue({ data: [], total: 0 });

    const result = await searchMarketplaceCredits.run({});

    expect(JSON.parse(result as string)).toEqual({
      total: 0,
      results: [],
      message: "No marketplace credits matched the search criteria.",
    });
  });

  it("returns a structured error when the marketplace is unavailable", async () => {
    const error = Object.assign(new Error("upstream failure detail"), {
      response: { status: 503 },
    });
    const errorSpy = vi.spyOn(logger, "error");
    listMarketplaceCreditsMock.mockRejectedValue(error);

    const result = await searchMarketplaceCredits.run({
      complianceFramework: "csrd",
    });

    expect(JSON.parse(result as string)).toEqual({
      error: "marketplace search unavailable",
      message:
        "The marketplace search could not be completed. Please try again later.",
      unappliedFilters: ["complianceFramework"],
    });
    expect(result).not.toContain("upstream failure detail");
    expect(errorSpy).toHaveBeenCalledWith(
      { message: "upstream failure detail", status: 503 },
      "Marketplace search failed",
    );
  });
});

describe("getBuyerPortfolio tool", () => {
  beforeEach(() => {
    getPortfolioMock.mockReset();
  });

  it("is registered in discoveryTools", () => {
    expect(discoveryTools.map((t) => t.name)).toContain("get_buyer_portfolio");
  });

  it("calls corporatePlatformClient.getPortfolio with the given companyId and returns it as JSON", async () => {
    const portfolio = { companyId: "co-1", holdings: [] };
    getPortfolioMock.mockResolvedValue(portfolio);

    const result = await getBuyerPortfolio.run({ companyId: "co-1" });

    expect(getPortfolioMock).toHaveBeenCalledWith("co-1");
    expect(JSON.parse(result as string)).toEqual(portfolio);
  });
});
