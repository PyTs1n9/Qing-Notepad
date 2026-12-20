import { describe, expect, it } from "vitest";
import type { Note } from "@/types";
import {
  BODY_READ_BATCH,
  MAX_BODY_CHARS,
  MAX_BODY_READS,
  MAX_COUNT,
  MAX_PASS_BODY_CHARS,
  NOTE_SEARCH_LIMIT,
  buildSearchIndex,
  cleanSnippetText,
  countOccurrences,
  planBodyReads,
  searchIndex,
  searchNotes,
  searchTitles,
} from "@/utils/noteSearch";
import {
  MAX_CACHED_BODIES,
  MAX_CACHED_BODY_CHARS,
  NoteBodyCache,
  pruneNoteBodyCache,
} from "@/utils/noteBodyCache";

const note = (id: string, title: string, content: string, updatedAt = "2026-01-01T00:00:00.000Z"): Note => ({
  id,
  title,
  content,
  tags: [],
  categoryId: null,
  pinned: false,
  order: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt,
});

const ids = (result: { hits: { noteId: string }[] }): string[] => result.hits.map((hit) => hit.noteId);

describe("searchNotes — 排序与上限", () => {
  const ranked = [
    note("n1", "alpha one", "", "2026-01-05T00:00:00.000Z"),
    note("n2", "beta", "alpha alpha alpha", "2026-01-03T00:00:00.000Z"),
    note("n3", "alpha two", "alpha alpha", "2026-01-02T00:00:00.000Z"),
    note("n4", "alpha dup", "", "2026-01-09T00:00:00.000Z"),
    note("n5", "alpha dup", "", "2026-01-01T00:00:00.000Z"),
  ];

  it("标题命中优先，其次命中数，再按 updatedAt 降序，最后 id 升序", () => {
    const result = searchNotes(ranked, "alpha");
    expect(result.totalMatched).toBe(5);
    expect(ids(result)).toEqual(["n3", "n4", "n1", "n5", "n2"]);
  });

  it("同分同时间按 id 升序", () => {
    const same = [note("zz", "alpha", ""), note("aa", "alpha", "")];
    expect(ids(searchNotes(same, "alpha"))).toEqual(["aa", "zz"]);
  });

  it("空/纯空白查询零命中", () => {
    for (const query of ["", "   ", "\n\t ", "\u3000"]) {
      expect(searchNotes(ranked, query)).toEqual({ hits: [], totalMatched: 0 });
    }
  });

  it("limit 只截断 hits，不影响 totalMatched", () => {
    const limited = searchNotes(ranked, "alpha", 2);
    expect(limited.hits).toHaveLength(2);
    expect(limited.totalMatched).toBe(5);
  });

  it("正则元字符按字面匹配，不抛错", () => {
    const fixture = [note("r1", "axxb", "axxb ab"), note("r2", "alpha", "alpha")];
    for (const query of ["(*.", "[", "\\", "(?", "a.*b"]) {
      expect(() => searchNotes(fixture, query)).not.toThrow();
      expect(searchNotes(fixture, query).totalMatched).toBe(0);
    }
    expect(searchNotes(fixture, "axxb").totalMatched).toBe(1);
  });

  it("大小写不敏感", () => {
    expect(searchNotes(ranked, "ALPHA").totalMatched).toBe(searchNotes(ranked, "alpha").totalMatched);
    expect(ids(searchNotes(ranked, "AlPhA"))).toEqual(ids(searchNotes(ranked, "alpha")));
  });
});

describe("片段与清洗", () => {
  it("片段高亮偏移切片等于 needle，标记与链接 URL 不进片段", () => {
    const body = [
      "Intro paragraph.",
      "",
      "## Heading",
      "",
      "Some **Alpha** text and `alpha` in code.",
      "",
      "[alpha link](https://example.com/alpha) tail.",
    ].join("\n");
    const hit = searchIndex(buildSearchIndex([note("m1", "x", body)]), "alpha").hits[0];
    expect(hit.snippet).toBeTruthy();
    const snippet = hit.snippet!;
    expect(snippet.ranges.length).toBeGreaterThan(0);
    for (const range of snippet.ranges) {
      expect(snippet.text.slice(range.start, range.end).toLowerCase()).toBe("alpha");
    }
    expect(snippet.text).not.toContain("**");
    expect(snippet.text).not.toContain("`");
    expect(snippet.text).not.toContain("https://");
  });

  it("标题命中但正文无命中时 snippet 为 null", () => {
    const hit = searchIndex(buildSearchIndex([note("s1", "only title alpha", "nothing here")]), "alpha").hits[0];
    expect(hit.titleMatched).toBe(true);
    expect(hit.snippet).toBeNull();
  });

  it("冷启动：bodies 未补读时只匹配标题", () => {
    const cold = [note("c1", "cold", "")];
    expect(searchNotes(cold, "needle").totalMatched).toBe(0);
    const warm = searchIndex(buildSearchIndex(cold, new Map([["c1", "a needle in the body"]])), "needle");
    expect(warm.totalMatched).toBe(1);
    expect(warm.hits[0].snippet).toBeTruthy();
  });

  it("liveBodies：打开的笔记以编辑器实时缓冲区为准，清空后不回退旧正文", () => {
    const notes = [note("live1", "title", "stale needle in store")];
    const bodies = new Map([["live1", "cached needle body"]]);
    const live = new Map([["live1", "fresh needle in editor"]]);
    const withLive = searchIndex(buildSearchIndex(notes, bodies, live), "needle");
    expect(withLive.totalMatched).toBe(1);
    expect(withLive.hits[0].snippet?.text).toContain("fresh needle");

    // An emptied buffer is authoritative: never fall back to the stale cache.
    const emptied = new Map([["live1", ""]]);
    expect(searchIndex(buildSearchIndex(notes, bodies, emptied), "needle").totalMatched).toBe(0);

    // No live entry for this note → store snapshot wins over the prefetch cache.
    const other = new Map([["someone-else", "needle"]]);
    const fallback = searchIndex(buildSearchIndex(notes, bodies, other), "needle");
    expect(fallback.totalMatched).toBe(1);
    expect(fallback.hits[0].snippet?.text).toContain("stale needle");
  });

  it("长正文裁剪后片段首尾标记与长度受控", () => {
    const longBody = `${"prefix ".repeat(60)}target ${"suffix ".repeat(60)}`;
    const hit = searchIndex(buildSearchIndex([note("l1", "long", longBody)]), "target").hits[0];
    expect(hit.snippet!.clippedHead).toBe(true);
    expect(hit.snippet!.clippedTail).toBe(true);
    expect(hit.snippet!.text.length).toBeLessThanOrEqual(140 + 10);
    expect(hit.snippet!.ranges).toHaveLength(1);
  });

  it("正文超过 MAX_BODY_CHARS 的部分不参与匹配", () => {
    const huge = `${"x".repeat(MAX_BODY_CHARS + 1)}needle`;
    expect(searchNotes([note("h1", "huge", huge)], "needle").totalMatched).toBe(0);
  });

  it("İ 小写化改变长度时退化为位置扫描，偏移仍自洽", () => {
    const dotted = note("t1", "İstanbul", "body İstanbul text");
    const doc = buildSearchIndex([dotted]);
    expect(doc[0].bodyLower).toBeNull();
    const hit = searchIndex(doc, "stanbul").hits[0];
    expect(hit).toBeTruthy();
    for (const range of hit.titleRanges) {
      expect(hit.title.slice(range.start, range.end).toLowerCase()).toBe("stanbul");
    }
    const snippet = hit.snippet!;
    for (const range of snippet.ranges) {
      expect(snippet.text.slice(range.start, range.end).toLowerCase()).toBe("stanbul");
    }
  });

  it("countOccurrences 非重叠、封顶 MAX_COUNT", () => {
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "")).toBe(0);
    expect(countOccurrences("", "abc")).toBe(0);
    expect(countOccurrences("x".repeat(5000), "x")).toBe(MAX_COUNT);
  });

  it("cleanSnippetText 清洗标记但不误伤 2*3 / snake_case", () => {
    expect(cleanSnippetText("2*3")).toBe("2*3");
    expect(cleanSnippetText("snake_case")).toBe("snake_case");
    expect(cleanSnippetText("**bold** and `code`")).toBe("bold and code");
    expect(cleanSnippetText("&amp;&lt;&gt;&quot;&nbsp;ok")).toBe('&<>" ok');
    expect(cleanSnippetText("## 标题\n- 列表\n> 引用\n正文")).toBe("标题 列表 引用 正文");
  });

  it("CJK 命中：标题偏移切片与命中数（标题 1 + 正文 3）", () => {
    const body = "第一段提到笔记。\n\n## 二级标题\n\n这里再说一次笔记，还有 [笔记链接](https://example.com/x) 结尾。";
    const hit = searchIndex(buildSearchIndex([note("cjk", "关于笔记", body)]), "笔记").hits[0];
    expect(hit.titleMatched).toBe(true);
    expect(hit.matchCount).toBe(4);
    for (const range of hit.titleRanges) {
      expect(hit.title.slice(range.start, range.end)).toBe("笔记");
    }
    expect(hit.snippet!.ranges.length).toBeGreaterThan(0);
    for (const range of hit.snippet!.ranges) {
      if (hit.snippet!.text.slice(range.start, range.end) !== "笔记") {
        // A cleaned window only ever shows whole matches.
        throw new Error(`bad range slice: ${hit.snippet!.text.slice(range.start, range.end)}`);
      }
    }
  });
});

describe("searchTitles 与 planBodyReads — 补读预算", () => {
  const titleOnlyFixture = [
    note("t-hit", "alpha in title", "body has nothing"),
    note("t-body", "other", "alpha in body only"),
    note("t-newer", "alpha newer", "", "2026-02-01T00:00:00.000Z"),
  ];

  it("searchTitles 只看标题，排序与 searchIndex 一致", () => {
    const titles = searchTitles(titleOnlyFixture, "alpha");
    expect(titles.totalMatched).toBe(2);
    expect(ids(titles)).toEqual(["t-newer", "t-hit"]);
    expect(titles.hits.every((hit) => hit.snippet === null)).toBe(true);
    expect(searchTitles(titleOnlyFixture, "   ").totalMatched).toBe(0);
  });

  it("标题命中已填满一页 → 只读展示行，且不再继续扫其它正文", () => {
    const manyTitled = Array.from({ length: 14 }, (_, index) =>
      note(
        `f${String(index).padStart(2, "0")}`,
        `alpha ${index}`,
        "",
        `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      ),
    );
    const plan = planBodyReads(manyTitled, "alpha", () => false);
    expect(plan.titleFilled).toBe(true);
    expect(plan.ids).toHaveLength(NOTE_SEARCH_LIMIT);
    expect(plan.ids[0]).toBe("f13");
    expect(plan.ids[plan.ids.length - 1]).toBe("f04");

    const cached = planBodyReads(manyTitled, "alpha", (id) => id === "f13");
    expect(cached.ids).not.toContain("f13");
    expect(cached.ids).toHaveLength(NOTE_SEARCH_LIMIT - 1);

    const inline = manyTitled.map((item, index) => (index === 13 ? { ...item, content: "inline alpha" } : item));
    expect(planBodyReads(inline, "alpha", () => false).ids).not.toContain("f13");
  });

  it("标题不足一页 → 标题命中优先，其余按 updatedAt 降序，跳过已缓存与 store 正文", () => {
    const fixture = [
      note("m-old", "plain old", "", "2026-01-01T00:00:00.000Z"),
      note("m-title", "alpha title", "", "2025-06-01T00:00:00.000Z"),
      note("m-new", "plain new", "", "2026-03-01T00:00:00.000Z"),
      note("m-inline", "plain inline", "alpha body", "2026-04-01T00:00:00.000Z"),
      note("m-cached", "plain cached", "", "2026-05-01T00:00:00.000Z"),
    ];
    const plan = planBodyReads(fixture, "alpha", (id) => id === "m-cached");
    expect(plan.titleFilled).toBe(false);
    expect(plan.ids).toEqual(["m-title", "m-new", "m-old"]);
    expect(planBodyReads(fixture, "  ", () => false).ids).toEqual([]);
  });

  it("单轮读取条数封顶 MAX_BODY_READS", () => {
    const huge = Array.from({ length: MAX_BODY_READS + 50 }, (_, index) =>
      note(`h${String(index).padStart(3, "0")}`, `note ${index}`, ""),
    );
    expect(planBodyReads(huge, "alpha", () => false).ids).toHaveLength(MAX_BODY_READS);
  });
});

describe("NoteBodyCache — 有界 LRU", () => {
  it("条目数封顶且淘汰最旧，get 刷新最近使用", () => {
    const cache = new NoteBodyCache();
    for (let index = 0; index < MAX_CACHED_BODIES + 3; index += 1) cache.set(`n${index}`, `b${index}`);
    expect(cache.size).toBe(MAX_CACHED_BODIES);
    expect([cache.has("n0"), cache.has("n1"), cache.has("n2"), cache.has("n3")]).toEqual([false, false, false, true]);
    expect(cache.get("n3")).toBe("b3");
    cache.set("fresh", "x");
    expect(cache.has("n3")).toBe(true);
    expect(cache.has("n4")).toBe(false);
  });

  it("字符预算封顶并正确维护 charCount / delete", () => {
    const cache = new NoteBodyCache();
    const bigBody = "x".repeat(MAX_BODY_CHARS);
    const entries = MAX_CACHED_BODY_CHARS / MAX_BODY_CHARS;
    for (let index = 0; index < entries; index += 1) cache.set(`big${index}`, bigBody);
    expect(cache.size).toBe(entries);
    expect(cache.charCount).toBe(MAX_CACHED_BODY_CHARS);
    cache.set("small", "abc");
    expect(cache.has("big0")).toBe(false);
    expect(cache.has("small")).toBe(true);
    expect(cache.charCount).toBe(MAX_CACHED_BODY_CHARS - MAX_BODY_CHARS + 3);
    expect(cache.delete("small")).toBe(true);
    expect(cache.delete("small")).toBe(false);
    expect(cache.charCount).toBe(MAX_CACHED_BODY_CHARS - MAX_BODY_CHARS);
  });

  it("写入即按 MAX_BODY_CHARS 截断，覆盖同键不重复计数，空正文可缓存", () => {
    const cache = new NoteBodyCache();
    cache.set("long", "y".repeat(MAX_BODY_CHARS + 500));
    expect(cache.get("long")!.length).toBe(MAX_BODY_CHARS);
    const overwritten = new NoteBodyCache();
    overwritten.set("same", "12345");
    overwritten.set("same", "1");
    expect(overwritten.charCount).toBe(1);
    overwritten.set("empty", "");
    expect(overwritten.has("empty")).toBe(true);
    expect(overwritten.get("empty")).toBe("");
  });

  it("pruneNoteBodyCache：删除的笔记与 updatedAt 戳变化的条目失效", () => {
    const cache = new NoteBodyCache();
    cache.set("keep", "body", "2026-01-01T00:00:00.000Z");
    cache.set("gone", "body", "2026-01-01T00:00:00.000Z");
    cache.set("edited", "old body", "2026-01-01T00:00:00.000Z");
    cache.set("untagged", "body");
    const dropped = pruneNoteBodyCache(cache, [
      note("keep", "keep", "", "2026-01-01T00:00:00.000Z"),
      note("edited", "edited", "", "2026-02-02T00:00:00.000Z"),
      note("untagged", "untagged", "", "2026-03-03T00:00:00.000Z"),
    ]);
    expect(dropped).toBe(2);
    expect(cache.has("gone")).toBe(false);
    expect(cache.has("edited")).toBe(false);
    expect(cache.has("keep")).toBe(true);
    expect(cache.has("untagged")).toBe(true);
    expect(cache.stampOf("keep")).toBe("2026-01-01T00:00:00.000Z");
  });

  it("单轮读取预算装得进缓存（不会在单轮内自我淘汰）", () => {
    expect(MAX_BODY_READS).toBeLessThanOrEqual(MAX_CACHED_BODIES);
    expect(MAX_PASS_BODY_CHARS + BODY_READ_BATCH * MAX_BODY_CHARS).toBeLessThanOrEqual(MAX_CACHED_BODY_CHARS);
  });
});
