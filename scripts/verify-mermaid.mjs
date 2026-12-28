/**
 * Headless verification for Mermaid block detection, decoration coordination,
 * autolink/bare-URL styling, SVG attribute scrubbing, and Mermaid v13 render.
 *
 *   node scripts/verify-mermaid.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

let checks = 0;
let failures = 0;

function check(name, ok, detail) {
  checks += 1;
  if (ok) {
    console.log(`  PASS  ${name}`);
    return;
  }
  failures += 1;
  console.log(`  FAIL  ${name}${detail === undefined ? "" : `\n        ${detail}`}`);
}

const section = (title) => console.log(`\n${title}`);
const src = (rel) => JSON.stringify(path.join(root, rel).replaceAll("\\", "/"));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mermaid-verify-"));
const outfile = path.join(tmpDir, "mermaid.bundle.mjs");

await esbuild.build({
  stdin: {
    contents: [
      `export { collectMermaidSpecs } from ${src("src/utils/livePreview/mermaidField.ts")};`,
      `export { isSafeSvgAttribute } from ${src("src/utils/livePreview/mermaidRenderer.ts")};`,
      `export { collectLivePreviewRanges } from ${src("src/utils/livePreview/decorations.ts")};`,
      `export { EditorState } from "@codemirror/state";`,
      `export { ensureSyntaxTree } from "@codemirror/language";`,
      `export { markdown, markdownLanguage } from "@codemirror/lang-markdown";`,
    ].join("\n"),
    resolveDir: root,
    loader: "ts",
    sourcefile: "verify-mermaid-entry.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["mermaid"],
  outfile,
  logLevel: "silent",
});

const {
  collectMermaidSpecs,
  isSafeSvgAttribute,
  collectLivePreviewRanges,
  EditorState,
  ensureSyntaxTree,
  markdown,
  markdownLanguage,
} = await import(pathToFileURL(outfile).href);

const language = markdown({ base: markdownLanguage });

function makeState(doc, anchor = 0) {
  const state = EditorState.create({ doc, extensions: [language], selection: { anchor } });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

const SEQ = [
  "```mermaid",
  "sequenceDiagram",
  "    participant A as 客户端",
  "    participant B as 服务端",
  "    A->>B: 请求登录",
  "    B-->>A: 返回结果",
  "```",
].join("\n");

// ------------------------------------------------------------------ specs
section("Mermaid spec 收集（状态字段边界）");

{
  const doc = `前言\n\n${SEQ}\n\n后文\n`;
  const outside = makeState(doc, 0);
  const specs = collectMermaidSpecs(outside, true);
  check("光标在块外时识别 1 个 Mermaid 块", specs.length === 1, String(specs.length));
  check(
    "spec code 只包含围栏正文（不含 ```mermaid 与 ```）",
    specs[0]?.code.startsWith("sequenceDiagram") && !specs[0]?.code.includes("```"),
    JSON.stringify(specs[0]?.code),
  );
  check(
    "spec range 覆盖整个围栏块",
    Boolean(specs[0]) && doc.slice(specs[0].from, specs[0].to) === SEQ,
    JSON.stringify(specs[0]),
  );

  const inside = makeState(doc, doc.indexOf("请求登录"));
  check("实时渲染：光标在块内时不替换（回退可编辑源码）", collectMermaidSpecs(inside, true).length === 0);
  check("只读/纯预览编辑：光标在块内仍保持替换", collectMermaidSpecs(inside, false).length === 1);

  const mixedCase = makeState(`前言\n\n\`\`\`Mermaid title="login"\nsequenceDiagram\nA->>B: hi\n\`\`\`\n`, 0);
  check("大小写不敏感且忽略附加属性", collectMermaidSpecs(mixedCase, true).length === 1);

  const empty = makeState("前言\n\n```mermaid\n```\n", 0);
  check("空 mermaid 块不替换", collectMermaidSpecs(empty, true).length === 0);

  const blank = makeState("前言\n\n```mermaid\n   \n```\n", 0);
  check("仅空白行 mermaid 块不替换", collectMermaidSpecs(blank, true).length === 0);

  const unclosed = makeState("前言\n\n```mermaid\nsequenceDiagram\nA->>B: hi\n", 0);
  check("未闭合围栏不替换（正在输入）", collectMermaidSpecs(unclosed, true).length === 0);

  const jsBlock = makeState("前言\n\n```js\nconsole.log(1)\n```\n", 0);
  check("普通代码围栏不替换", collectMermaidSpecs(jsBlock, true).length === 0);

  const quoted = makeState(`前言\n\n> \`\`\`mermaid\n> sequenceDiagram\n> A->>B: hi\n> \`\`\`\n`, 0);
  check("引用内嵌套的 mermaid 块不替换", collectMermaidSpecs(quoted, true).length === 0);
}

// ------------------------------------------------------------------ decorations
section("装饰层协作与自动链接/裸 URL 样式");

{
  const doc = `前言\n\n${SEQ}\n`;
  const state = makeState(doc, 0);
  const blockFrom = doc.indexOf("```mermaid");
  const blockTo = blockFrom + SEQ.length;

  const skipped = collectLivePreviewRanges(state, [{ from: 0, to: doc.length }], {
    codeLanguage: { mode: "menu", plainText: "纯文本" },
    renderMermaid: true,
  });
  check(
    "renderMermaid=true 且未 reveal 时跳过该块的 code-block / codeLang / hljs 装饰",
    !skipped.some((r) => r.from >= blockFrom && r.from <= blockTo),
    JSON.stringify(skipped),
  );

  const revealed = collectLivePreviewRanges(state, [{ from: 0, to: doc.length }], {
    reveal: { from: blockFrom, to: blockTo },
    codeLanguage: { mode: "menu", plainText: "纯文本" },
    renderMermaid: true,
  });
  check(
    "reveal 时仍输出普通可编辑代码块装饰（cm-md-code-block 与 cm-md-code-info）",
    revealed.some((r) => r.kind === "line" && r.className.includes("cm-md-code-block")) &&
      revealed.some((r) => r.kind === "mark" && r.className === "cm-md-code-info"),
    JSON.stringify(revealed),
  );

  const linkDoc = [
    "自动 <https://example.com/auto> 结束",
    "邮箱 <a@b.com> 结束",
    "裸 https://example.com/bare 结束",
    "图片 ![a](https://example.com/i.png)",
    "[ref]: https://example.com/ref",
  ].join("\n\n");
  const linkState = makeState(linkDoc, 0);
  const linkRanges = collectLivePreviewRanges(linkState, [{ from: 0, to: linkDoc.length }], {});
  const linkMarks = linkRanges
    .filter((r) => r.kind === "mark" && r.className === "cm-md-link")
    .map((r) => linkDoc.slice(r.from, r.to));
  check(
    "自动链接与裸 URL 获得 cm-md-link，邮箱/图片/引用定义不误加",
    JSON.stringify(linkMarks) === JSON.stringify(["https://example.com/auto", "https://example.com/bare"]),
    JSON.stringify(linkMarks),
  );
}

// ------------------------------------------------------------------ sanitizer
section("SVG 安全属性校验（isSafeSvgAttribute）");

{
  check("拒绝 onclick 事件属性", !isSafeSvgAttribute("onclick", "alert(1)"));
  check("拒绝 ONLOAD 大写事件属性", !isSafeSvgAttribute("ONLOAD", "alert(1)"));
  check("拒绝 javascript: href", !isSafeSvgAttribute("href", "javascript:alert(1)"));
  check("拒绝 data: xlink:href", !isSafeSvgAttribute("xlink:href", "data:image/svg+xml,x"));
  check("拒绝 file: href", !isSafeSvgAttribute("href", "file:///C:/a.txt"));
  check("拒绝外部 url() style", !isSafeSvgAttribute("style", "background:url(https://evil.com/x)"));
  check("拒绝 @import style", !isSafeSvgAttribute("style", "@import url(x.css)"));
  check("拒绝非锚点 marker-end url()", !isSafeSvgAttribute("marker-end", "url(https://evil.com/m)"));
  check("放行本地 #arrow marker-end", isSafeSvgAttribute("marker-end", "url(#arrow)"));
  check("放行本地 #id href", isSafeSvgAttribute("href", "#section-1"));
  check("放行 https href", isSafeSvgAttribute("href", "https://example.com"));
  check(
    "放行 Mermaid v13 CSS 变量 style",
    isSafeSvgAttribute("style", "max-width:450px;--_ab:var(--mermaid-actorBkg,#f0f1fe)"),
  );
}

// ------------------------------------------------------------------ mermaid runtime smoke
section("Mermaid 13 离线渲染冒烟");

{
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
  const good = await mermaid.render(
    "verify-seq-1",
    [
      "sequenceDiagram",
      "    participant A as 客户端",
      "    participant B as 服务端",
      "    A->>B: 请求登录",
      "    B-->>A: 返回结果",
    ].join("\n"),
    { config: { startOnLoad: false, securityLevel: "strict", theme: "default" } },
  );
  check(
    "sequenceDiagram 生成有效 SVG 且不含 script/foreignObject",
    good.svg.startsWith("<svg") &&
      good.svg.includes("客户端") &&
      good.svg.includes("请求登录") &&
      !good.svg.includes("<script") &&
      !good.svg.includes("foreignObject"),
    good.svg.slice(0, 160),
  );

  let badThrew = false;
  try {
    await mermaid.render("verify-seq-bad", "sequenceDiagram\n  A->>: broken", {
      config: { startOnLoad: false, securityLevel: "strict", theme: "default" },
    });
  } catch {
    badThrew = true;
  }
  check("无效 sequenceDiagram 正常抛错以触发源码回退", badThrew);
}

section("结果");
console.log(`  ${checks} 项检查 · ${failures} 项失败`);

fs.rmSync(tmpDir, { recursive: true, force: true });
if (failures > 0) process.exitCode = 1;
