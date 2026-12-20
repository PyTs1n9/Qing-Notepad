import { describe, expect, it } from "vitest";
import { t, tWithParams, translations } from "@/utils/i18n";

const zhKeys = Object.keys(translations.zh).sort();
const enKeys = Object.keys(translations.en).sort();

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]).sort();

describe("i18n 键完整性", () => {
  it("中英表键集合完全一致", () => {
    expect(enKeys).toEqual(zhKeys);
  });

  it("每个键在两种语言下都是非空字符串", () => {
    for (const key of zhKeys) {
      const zhValue = translations.zh[key as keyof typeof translations.zh];
      const enValue = translations.en[key as keyof typeof translations.en];
      expect(typeof zhValue, `zh.${key}`).toBe("string");
      expect(typeof enValue, `en.${key}`).toBe("string");
      expect(zhValue.trim().length, `zh.${key} empty`).toBeGreaterThan(0);
      expect(enValue.trim().length, `en.${key} empty`).toBeGreaterThan(0);
    }
  });

  it("带占位符的文案在两种语言下参数名一致", () => {
    for (const key of zhKeys) {
      const zhPlaceholders = placeholders(translations.zh[key as keyof typeof translations.zh]);
      const enPlaceholders = placeholders(translations.en[key as keyof typeof translations.en]);
      expect(enPlaceholders, `placeholders of ${key}`).toEqual(zhPlaceholders);
    }
  });

  it("没有残留的未替换占位符（示例采样）", () => {
    expect(translations.zh.sidebarSearchTruncated).toContain("{total}");
    expect(translations.zh.sidebarSearchTruncated).toContain("{shown}");
    expect(translations.en.sidebarSearchTruncated).toContain("{total}");
    expect(translations.en.sidebarSearchTruncated).toContain("{shown}");
  });
});

describe("t / tWithParams", () => {
  it("t 返回对应语言文案", () => {
    expect(t("zh", "canvas")).toBe("画布");
    expect(t("en", "canvas")).toBe("Canvas");
  });

  it("tWithParams 按参数名替换占位符", () => {
    expect(tWithParams("zh", "sidebarSearchTruncated", { total: 3, shown: 2 })).toBe("共 3 篇匹配，显示前 2 篇");
    expect(tWithParams("en", "sidebarSearchTruncated", { total: 3, shown: 2 })).toBe("3 matches, showing the first 2");
  });

  it("替换值里的 $ 不会被当成特殊替换模式", () => {
    // The implementation uses String.replace with a string pattern; a `$&` in
    // a user-controlled title must stay literal instead of re-inserting `{value}`.
    const out = tWithParams("en", "sidebarSearchTruncated", { total: "$&", shown: 2 });
    expect(out).toContain("$&");
    expect(out).not.toContain("{total}");
  });
});
