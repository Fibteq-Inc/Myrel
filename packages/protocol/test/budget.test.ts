import { describe, expect, it } from "vitest";
import { budgetOrNull, budgetShare, raiseBudget, threadBudget } from "../src";

describe("budgets", () => {
  const project = { tokens: 1_000_000, costMicros: 5_000_000 };

  it("count as off with neither part set", () => {
    expect(budgetOrNull({ tokens: null, costMicros: null })).toBeNull();
    expect(budgetOrNull(project)).toEqual(project);
  });

  it("give a thread its own budget only while the project has budgets on", () => {
    const own = { tokens: 3_000_000, costMicros: null };
    expect(threadBudget(project, null)).toEqual(project);
    expect(threadBudget(project, own)).toEqual(own);
    expect(threadBudget(null, own)).toBeNull();
  });

  it("are as full as their fullest part", () => {
    expect(budgetShare(project, { tokens: 500_000, costMicros: 4_000_000 })).toBe(0.8);
    expect(budgetShare({ tokens: 1000, costMicros: null }, { tokens: 1200, costMicros: 9e9 })).toBe(1.2);
    expect(budgetShare(null, { tokens: 1, costMicros: 1 })).toBeNull();
  });

  it("raise each part that is set", () => {
    expect(raiseBudget({ tokens: 1000, costMicros: null }, 0.5)).toEqual({ tokens: 1500, costMicros: null });
    expect(raiseBudget(project, 1)).toEqual({ tokens: 2_000_000, costMicros: 10_000_000 });
  });
});
