import { describe, expect, it } from "vitest";
import { descriptionMatch, keywordMatch, normalizeComparableText, strictnessGuidance } from "./matching";
import { DEFAULT_RULE } from "./settings";
import type { BlockingRule } from "./types";

const rule: BlockingRule = {
  id: "sports",
  name: "Formula 1 results",
  description: "Winners, podiums, qualifying results, and championship standings.",
  keywords: ["final score", "wins championship"],
  enabled: true,
};

describe("matching", () => {
  it("matches direct keywords case-insensitively", () => {
    expect(keywordMatch("The FINAL SCORE was 3-2", [rule])?.ruleId).toBe("sports");
  });

  it.each([
    "New film studies, comedies and documentaries", "Trending and pending releases",
    "Skilled film editors", "A bleak winter", "Diesel engines",
  ])("leaves unrelated words readable in the starter boundary: %s", (text) => {
    expect(keywordMatch(text, [DEFAULT_RULE])).toBeNull();
  });

  it.each([
    ["Studies on who DIES", "dies"], ["A skilled detective is killed", "killed"],
    ["Trending: alternate endings", "ending"], ["The ending!", "ending"],
    ["A bleak story leaked", "leak"], ["Plot leaks", "leak"], ["Leaking the result", "leak"],
    ["#WhoDiesNext", "dies"], ["今日のENDING解説", "ending"], ["Movie spoilers", "spoiler"],
  ])("still finds the plot term in %s", (text, term) => {
    expect(keywordMatch(text, [{ ...DEFAULT_RULE, name: "Renamed" }])?.reason).toBe(`keyword: ${term}`);
  });

  it("keeps custom substring rules and respects edited starter keywords", () => {
    expect(keywordMatch("Studies", [{ ...DEFAULT_RULE, id: "custom" }])?.ruleId).toBe("custom");
    expect(keywordMatch("Studies", [{ ...DEFAULT_RULE, keywords: ["tud"] }])?.reason).toBe("keyword: tud");
    expect(keywordMatch("Who dies?", [{ ...DEFAULT_RULE, keywords: ["ending"] }])).toBeNull();
  });

  it("matches meaningful description terms", () => {
    expect(descriptionMatch("The qualifying results changed the championship standings", [rule])?.ruleId).toBe("sports");
  });

  it("skips disabled boundaries", () => {
    expect(keywordMatch("final score", [{ ...rule, enabled: false }])).toBeNull();
  });

  it("normalizes punctuation and quotes", () => {
    expect(normalizeComparableText("Finale: “Twist”!")).toBe('finale "twist"');
    expect(strictnessGuidance("strict")).toContain("clearly");
  });
});
