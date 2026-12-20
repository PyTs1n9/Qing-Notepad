import { describe, expect, it } from "vitest";
import {
  classifyMarkdownLines,
  computeMarkdownStats,
  stripInlineMarkdown,
  toVisibleText,
} from "@/utils/markdownStats";

describe("stripInlineMarkdown", () => {
  it("去掉图片、链接、引用链接、自动链接、标签、行内代码与强调标记但保留文字", () => {
    expect(stripInlineMarkdown("![alt](img.png)")).toBe("alt");
    expect(stripInlineMarkdown("[text](https://x.com)")).toBe("text");
    expect(stripInlineMarkdown("[text][ref]")).toBe("text");
    expect(stripInlineMarkdown("<https://example.com>")).toBe("https://example.com");
    expect(stripInlineMarkdown("<b>bold</b>")).toBe("bold");
    expect(stripInlineMarkdown("`code`")).toBe("code");
    expect(stripInlineMarkdown("**bold** __bold__")).toBe("bold bold");
    expect(stripInlineMarkdown("*em* _em_")).toBe("em em");
    expect(stripInlineMarkdown("~~del~~")).toBe("del");
    expect(stripInlineMarkdown("<!-- hidden -->visible")).toBe("visible");
  });

  it("2*3 这类单星号不被当成强调（但会按成对规则剥离）", () => {
    // `*3` has no closing partner, so the arithmetic expression stays intact.
    expect(stripInlineMarkdown("2*3")).toBe("2*3");
  });
});

describe("classifyMarkdownLines", () => {
  it("区分 fence / code / markup，围栏字符不同的行仍是 code", () => {
    const lines = classifyMarkdownLines("```js\nconst a = 1;\n~~~\n```\n后文");
    expect(lines.map((line) => line.kind)).toEqual(["fence", "code", "code", "fence", "markup"]);
    expect(lines.map((line) => line.line)).toEqual([0, 1, 2, 3, 4]);
  });

  it("统一 CRLF，并保留 front matter 的行号占位", () => {
    const source = "---\r\ntitle: x\r\n---\r\n正文";
    const lines = classifyMarkdownLines(source);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({ kind: "markup", line: 0 });
    expect(lines[3]).toMatchObject({ kind: "markup", text: "正文", line: 3 });
  });
});

describe("toVisibleText", () => {
  it("去掉标题、引用、列表、任务框与分隔线等结构标记", () => {
    expect(toVisibleText("# 标题")).toBe("标题");
    expect(toVisibleText("> 引用")).toBe("引用");
    expect(toVisibleText("> # 引用标题")).toBe("引用标题");
    expect(toVisibleText("- [x] 完成")).toBe("完成");
    expect(toVisibleText("1. 第一项")).toBe("第一项");
    expect(toVisibleText("---")).toBe("");
    expect(toVisibleText("[ref]: https://example.com")).toBe("");
  });

  it("代码块内容原样保留，围栏行与表格分隔行丢弃", () => {
    // Fence rows become empty lines, so the code line keeps its own blank
    // neighbours when joined back.
    expect(toVisibleText("```js\nconst a = *b*;\n```")).toBe("\nconst a = *b*;\n");
    expect(toVisibleText("| A | B |\n| --- | --- |\n| a | b |")).toBe("A B\n\na b");
  });

  it("折叠连续空白并逐行 trim", () => {
    expect(toVisibleText("a    b\n\n  c   d  ")).toBe("a b\n\nc d");
  });
});

describe("computeMarkdownStats", () => {
  it("空文档四项均为 0", () => {
    expect(computeMarkdownStats("")).toEqual({ lines: 0, words: 0, cjk: 0, chars: 0 });
  });

  it("行数按换行切分（含 CRLF），右侧空行计入", () => {
    expect(computeMarkdownStats("a\nb").lines).toBe(2);
    expect(computeMarkdownStats("a\r\nb").lines).toBe(2);
    expect(computeMarkdownStats("a\n").lines).toBe(2);
  });

  it("词数只数西文与数字串，CJK 单独计入 cjk，字符数不含换行", () => {
    expect(computeMarkdownStats("hello world")).toEqual({ lines: 1, words: 2, cjk: 0, chars: 11 });
    expect(computeMarkdownStats("# 标题")).toEqual({ lines: 1, words: 0, cjk: 2, chars: 2 });
    expect(computeMarkdownStats("你好 world 123")).toEqual({ lines: 1, words: 2, cjk: 2, chars: 12 });
    expect(computeMarkdownStats("don't state-of-the-art")).toEqual({ lines: 1, words: 2, cjk: 0, chars: 22 });
  });

  it("链接 URL、标题井号、围栏与表格分隔行都不计入字数", () => {
    expect(computeMarkdownStats("**bold** [link](https://x.com) `code`")).toEqual({
      lines: 1,
      words: 3,
      cjk: 0,
      chars: 14,
    });
    expect(computeMarkdownStats("```\ncode\n```")).toEqual({ lines: 3, words: 1, cjk: 0, chars: 4 });
    expect(computeMarkdownStats("| A | B |\n| --- | --- |\n| a | b |")).toEqual({
      lines: 3,
      words: 4,
      cjk: 0,
      chars: 6,
    });
  });
});
