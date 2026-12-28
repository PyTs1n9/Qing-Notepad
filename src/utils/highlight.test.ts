import { describe, expect, it } from "vitest";
import { highlightRanges } from "@/utils/highlight";

describe("highlightRanges", () => {
  it("给已知语言返回 token 区间", () => {
    const ranges = highlightRanges("const a = 1;", "ts");
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.some((range) => range.className === "hljs-keyword")).toBe(true);
  });

  it("相同文本与语言命中缓存（同一数组引用）", () => {
    const code = "function demo() { return 1; }";
    expect(highlightRanges(code, "js")).toBe(highlightRanges(code, "js"));
  });

  it("未知语言或空文本返回空数组", () => {
    expect(highlightRanges("", "js")).toEqual([]);
    expect(highlightRanges("x", "not-a-language")).toEqual([]);
  });

  it("超过条目上限时淘汰最旧结果", () => {
    const first = "const cached = 0;";
    const initial = highlightRanges(first, "js");
    for (let index = 1; index <= 12; index += 1) {
      highlightRanges(`const other${index} = ${index};`, "js");
    }
    const again = highlightRanges(first, "js");
    expect(again).not.toBe(initial);
    expect(again).toEqual(initial);
  });
});
