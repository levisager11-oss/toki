import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { comingTerms, nextTermsApply, TERMS_CHANGES, TERMS_NEXT_DATE, termsApply, termsDate } from "../src/lib/terms";
import { PRIVACY_DATE } from "../src/lib/policy";
import { legalDe } from "../src/lib/texts/legalDe";
import { legalEn } from "../src/lib/texts/legalEn";

describe("the announced change to the terms", () => {
  it("applies from midnight Swiss time on its day, by itself", () => {
    expect(TERMS_NEXT_DATE).toBe("2026-11-28");
    expect(nextTermsApply(new Date("2026-11-27T22:59:59Z"))).toBe(false);
    expect(nextTermsApply(new Date("2026-11-27T23:00:00Z"))).toBe(true);
  });

  it("comes at least 14 days after the day it was announced", () => {
    const announced = Date.parse("2026-11-13T00:00:00Z");
    expect((Date.parse(`${TERMS_NEXT_DATE}T00:00:00+01:00`) - announced) / 86_400_000).toBeGreaterThanOrEqual(14);
  });

  it("swaps only the part about reports, in both languages", () => {
    for (const t of [legalEn, legalDe] as Record<string, string>[]) {
      expect(t["legal.terms.body"]).toContain("- {reports}");
      expect(t["legal.terms.reports.now"]).not.toMatch(/\bAI\b|\bKI\b/);
      expect(t["legal.terms.reports.next"]).toMatch(/\bAI\b|\bKI\b/);
      expect(t["legal.terms.coming"]).toContain("{date}");
      expect(t["legal.terms.coming"]).toContain("(/updates)");
    }
  });

  it("is checked on the server before the AI looks at reports", () => {
    const api = readFileSync(join(import.meta.dirname, "..", "api", "assist.ts"), "utf8");
    expect(api).toMatch(/if \(!nextTermsApply\(\)\) return json\(\{ error: "not_yet" \}/);
  });
});

describe("the rules for Toki Tokens", () => {
  it("apply from 5 December, by themselves", () => {
    expect(termsApply("tokens", new Date("2026-12-04T22:59:59Z"))).toBe(false);
    expect(termsApply("tokens", new Date("2026-12-04T23:00:00Z"))).toBe(true);
    expect(termsDate(new Date("2026-11-20T12:00:00Z"))).toBeNull();
    expect(termsDate(new Date("2026-11-30T12:00:00Z"))).toBe("2026-11-28");
    expect(termsDate(new Date("2026-12-05T12:00:00Z"))).toBe("2026-12-05");
    expect(comingTerms(new Date("2026-11-30T12:00:00Z")).map((c) => c.id)).toEqual(["tokens", "support", "moderation"]);
  });

  it("a withdrawn change never applies and isn't mentioned as coming", () => {
    expect(termsApply("credit", new Date("2027-06-01T12:00:00Z"))).toBe(false);
    expect(comingTerms(new Date("2026-12-10T12:00:00Z")).map((c) => c.id)).not.toContain("credit");
    expect(termsDate(new Date("2027-06-01T12:00:00Z"))).toBe("2026-12-16");
  });

  it("moderators and the other new moderation rules apply from 16 December, by themselves", () => {
    expect(termsApply("moderation", new Date("2026-12-15T22:59:00Z"))).toBe(false);
    expect(termsApply("moderation", new Date("2026-12-15T23:00:00Z"))).toBe(true);
    expect(termsDate(new Date("2026-12-16T12:00:00Z"))).toBe("2026-12-16");
  });

  it("every change comes at least 14 days after it was announced", () => {
    for (const c of TERMS_CHANGES) {
      // Announced during that day (Swiss time): counted from its very end, to be safe.
      expect((Date.parse(`${c.date}T00:00:00+01:00`) - Date.parse(`${c.announced}T23:59:59+01:00`)) / 86_400_000).toBeGreaterThanOrEqual(14 - 1 / 86_400);
    }
  });

  it("are in both languages, as their own section", () => {
    for (const t of [legalEn, legalDe] as Record<string, string>[]) {
      expect(t["legal.terms.body"]).toContain("{tokens}{support}\n\n## ");
      expect(t["legal.terms.tokens"]).toMatch(/^\n\n## /);
      expect(t["legal.terms.coming.tokens"]).toContain("{date}");
      expect(t["legal.terms.coming.tokens"]).toContain("(/updates)");
    }
  });

  it("trading waits for them in the database too", () => {
    const sql = readFileSync(join(import.meta.dirname, "..", "supabase", "migrations", "20261212090000_toki_tokens.sql"), "utf8");
    expect(sql).toContain("'2026-12-05 00:00:00+01'");
  });
});

describe("the privacy policy on the holiday games", () => {
  it("says what is kept, who sees it and for how long, in both languages", () => {
    const en = (legalEn as Record<string, string>)["legal.privacy.body"];
    const de = (legalDe as Record<string, string>)["legal.privacy.body"];
    for (const [t, words] of [
      [en, ["your best score in the holiday games", "Scores in the holiday games", "until January 31", "until the next season starts in December", "your best scores in the holiday games", "whether you switched the holiday look off"]],
      [de, ["dein Rekord in den Festtagsspielen", "Punkte in den Festtagsspielen", "bis zum 31. Januar", "bis im Dezember die nächste Saison beginnt", "deine Rekorde in den Festtagsspielen", "ob du den Festtagslook ausgeschaltet hast"]],
    ] as [string, string[]][])
      for (const w of words) expect(t).toContain(w);
  });
});

describe("the privacy policy on the chat with a moderator", () => {
  it("says who reads it and for how long, in both languages", () => {
    for (const [t, words] of [
      [legalEn, ["“Talk to a moderator”", "Only you and Toki's moderators see it", "Chats with a moderator: {keep.support|# day|# days} after they were closed"]],
      [legalDe, ["„Mit einem Moderator sprechen“", "Das sehen nur du und die Moderatoren von Toki", "Chats mit einem Moderator: {keep.support|# Tag|# Tage}, nachdem sie geschlossen wurden"]],
    ] as [Record<string, string>, string[]][])
      for (const w of words) expect(t["legal.privacy.body"]).toContain(w);
    expect(PRIVACY_DATE).toBe("2026-12-26");
  });
});

describe("the rules for supporting Toki", () => {
  it("apply from 15 December, by themselves", () => {
    expect(termsApply("support", new Date("2026-12-14T22:59:59Z"))).toBe(false);
    expect(termsApply("support", new Date("2026-12-14T23:00:00Z"))).toBe(true);
    expect(termsDate(new Date("2026-12-15T12:00:00Z"))).toBe("2026-12-15");
  });

  it("are in both languages, as their own section, and say the Supporter look can't be traded", () => {
    for (const t of [legalEn, legalDe] as Record<string, string>[]) {
      expect(t["legal.terms.support"]).toMatch(/^\n\n## /);
      expect(t["legal.terms.support"]).toMatch(/Ko-fi/);
      expect(t["legal.terms.support"]).toMatch(/traded|getauscht/);
      expect(t["legal.terms.coming.support"]).toContain("{date}");
      expect(t["legal.terms.coming.support"]).toContain("(/updates)");
      expect(t["legal.privacy.body"]).toContain("{kofi_line}");
      expect(t["legal.imprint.body"]).toContain("{money}");
    }
  });
});
