import type { BlockingRule, Match, Strictness } from "./types";
import { DEFAULT_RULE } from "./settings";
import { activeCriteriaRules } from "./rule-criteria";

const FALLBACK_STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "avoid", "block", "but", "can", "content", "details",
  "does", "dont", "from", "has", "hide", "include", "includes", "including", "into", "major",
  "not", "online", "other", "should", "show", "that", "the", "their", "them", "then", "there",
  "these", "thing", "this", "those", "through", "when", "where", "with", "what", "will",
]);

// These English starter terms often occur inside unrelated words (studies,
// trending, skilled, bleak). Keep custom boundaries and other keywords literal.
const PLOT_WORDS = new Map([
  ["dies", /(?<!\p{Script=Latin})dies(?!\p{Script=Latin})/iu],
  ["ending", /(?<!\p{Script=Latin})endings?(?!\p{Script=Latin})/iu],
  ["killed", /(?<!\p{Script=Latin})killed(?!\p{Script=Latin})/iu],
  ["leak", /(?<!\p{Script=Latin})leak(?:s|ed|ing)?(?!\p{Script=Latin})/iu],
]);

export function keywordMatch(text: string, rules: BlockingRule[]): Match | null {
  const source = normalizeComparableText(text);
  if (!source) return null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (const keyword of rule.keywords) {
      const needle = normalizeComparableText(keyword);
      if (needle && source.includes(needle)) {
        const word = rule.id === DEFAULT_RULE.id && PLOT_WORDS.get(needle);
        // Keep camel-case tags such as #WhoDiesNext recognizable.
        if (word && !word.test(text) && !word.test(text.replace(/(\p{Ll})(?=\p{Lu}\p{Ll})/gu, "$1 "))) continue;
        return { ruleId: rule.id, ruleName: rule.name, reason: `keyword: ${keyword}` };
      }
    }
  }
  return null;
}

export function descriptionMatch(text: string, rules: BlockingRule[]): Match | null {
  const source = normalizeComparableText(text);
  if (!source) return null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const terms = fallbackTerms(rule);
    if (!terms.length) continue;
    const matched = terms.filter((term) => source.includes(term));
    if (matched.length >= Math.min(2, terms.length)) {
      return {
        ruleId: rule.id,
        ruleName: rule.name,
        reason: `description fallback: ${matched.slice(0, 3).join(", ")}`,
      };
    }
  }
  return null;
}

export function normalizeComparableText(text: unknown): string {
  return String(text ?? "")
    .toLocaleLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, "\"")
    .replace(/[^\p{L}\p{N}'" ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeWhitespace(text: unknown): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function buildRulesSummary(rules: BlockingRule[]): string {
  return activeCriteriaRules(rules).slice(0, 30).map((rule, index) => {
    const keywords = rule.keywords.slice(0, 20).join(", ") || "none";
    return `${index + 1}. boundary-${index + 1}: ${rule.description || "No description."} Keywords: ${keywords}`;
  }).join("\n");
}

export function strictnessGuidance(strictness: Strictness): string {
  if (strictness === "loose") return "Mask content when it probably relates to any rule, including indirect hints.";
  if (strictness === "strict") return "Mask only when the content clearly and specifically matches a rule.";
  return "Mask when there is a clear semantic match. Do not mask generic unrelated text.";
}

function fallbackTerms(rule: BlockingRule): string[] {
  const input = rule.description;
  const quoted = input.match(/"([^"]+)"|'([^']+)'/g) ?? [];
  const phrases = quoted.map((phrase) => normalizeComparableText(phrase.slice(1, -1))).filter((phrase) => phrase.length >= 4);
  const words = normalizeComparableText(input).split(" ").filter((word) => (
    word.length >= 4 && !FALLBACK_STOP_WORDS.has(word) && !/^\d+$/.test(word)
  ));
  return Array.from(new Set([...phrases, ...words])).slice(0, 30);
}
