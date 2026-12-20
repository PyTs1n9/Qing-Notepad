import { describe, expect, it, vi } from "vitest";

// Network and filesystem are out of scope for these pure-render assertions.
vi.mock("@/utils/storage", () => ({
  getDataDirectory: async () => "/data",
  getStorageLocation: async () => ({ path: "/data", custom: true, available: true }),
  resolveImageAttachment: async () => null,
}));

import { isSafeImageSrc, isSafeLinkHref, renderMarkdown, resolveHtmlImages } from "@/utils/markdown";

describe("isSafeLinkHref", () => {
  it("放行 http/https/mailto/tel、相对路径、锚点与协议相对地址", () => {
    for (const href of [
      "https://example.com/a?b=1",
      "  http://example.com  ",
      "mailto:someone@example.com",
      "tel:+8613800000000",
      "#anchor",
      "/absolute/path",
      "relative/note.md",
      "//cdn.example.com/x",
    ]) {
      expect(isSafeLinkHref(href), href).toBe(true);
    }
  });

  it("拒绝危险或未知 scheme 与空值", () => {
    for (const href of [
      "",
      "   ",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "file:///C:/Windows/win.ini",
      "ftp://example.com/x",
      "jAvAsCrIpT:alert(1)",
    ]) {
      expect(isSafeLinkHref(href), href).toBe(false);
    }
  });
});

describe("isSafeImageSrc", () => {
  it("放行图片 scheme、相对路径与协议相对地址", () => {
    for (const src of [
      "https://example.com/a.png",
      "http://example.com/a.png",
      "//cdn.example.com/a.png",
      "/data/img/a.png",
      "a/b.png",
      "data:image/png;base64,AAAA",
      "blob:https://example.com/uuid",
      "attachment:a.png",
      "asset://localhost/a.png",
    ]) {
      expect(isSafeImageSrc(src), src).toBe(true);
    }
  });

  it("拒绝非图片 data、脚本 scheme 与空值", () => {
    for (const src of [
      "",
      "   ",
      "javascript:alert(1)",
      "data:text/html,<b>x</b>",
      "vbscript:x",
      "file:///C:/a.png",
      "ftp://example.com/a.png",
    ]) {
      expect(isSafeImageSrc(src), src).toBe(false);
    }
  });
});

describe("renderMarkdown", () => {
  it("标题、强调与安全链接正常渲染", async () => {
    const html = await renderMarkdown("# 标题\n\n**粗体** 与 [链接](https://example.com)");
    expect(html).toContain("<h1");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain('<a href="https://example.com"');
    expect(html).toContain(">链接</a>");
  });

  it("危险 scheme 的链接降级为纯文本（不产出 <a>，不保留 javascript:）", async () => {
    const html = await renderMarkdown("[点我](javascript:alert(1))");
    expect(html).toContain("点我");
    expect(html).not.toContain("<a ");
    expect(html.toLowerCase()).not.toContain("javascript:");
  });

  it("原始 HTML 被转义，不能注入标签", async () => {
    const html = await renderMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("任务列表渲染为禁用的 checkbox，围栏代码带语言类名", async () => {
    const html = await renderMarkdown("- [x] 完成\n- [ ] 未完成");
    expect(html).toMatch(/<input[^>]*checked[^>]*type="checkbox"/);
    expect(html.match(/<input[^>]*type="checkbox"/g)).toHaveLength(2);

    const code = await renderMarkdown("```js\nconst a = 1;\n```");
    expect(code).toContain('<pre class="markdown-code-block"');
    expect(code).toContain("<code");
    expect(code).toContain("language-js");
  });

  it("危险 src 的图片不产出 <img>，回退为替代文本", async () => {
    const html = await renderMarkdown("![替代](javascript:alert(1))");
    expect(html).not.toContain("<img");
    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html).toContain("替代");
  });
});

describe("resolveHtmlImages", () => {
  it("没有 <img> 时原样返回", async () => {
    const content = "<p>纯文本 without images</p>";
    expect(await resolveHtmlImages(content)).toBe(content);
  });

  it("非文件来源的 <img> 原样保留", async () => {
    const content = '<p><img src="https://example.com/a.png" alt="a"></p>';
    expect(await resolveHtmlImages(content)).toBe(content);
  });
});
