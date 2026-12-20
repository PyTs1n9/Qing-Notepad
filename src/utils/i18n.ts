import type { LangType } from "@/stores/settingsStore";
import { zh as zhAi, en as enAi } from "./i18n/parts/ai";
import { zh as zhPlugin, en as enPlugin } from "./i18n/parts/plugin";
import { zh as zhWorkspace, en as enWorkspace } from "./i18n/parts/workspace";
import { zh as zhCanvas, en as enCanvas } from "./i18n/parts/canvas";
import { zh as zhEditor, en as enEditor } from "./i18n/parts/editor";
import { zh as zhAuth, en as enAuth } from "./i18n/parts/auth";
import { zh as zhGraph, en as enGraph } from "./i18n/parts/graph";
import { zh as zhSettings, en as enSettings } from "./i18n/parts/settings";
import { zh as zhCommon, en as enCommon } from "./i18n/parts/common";

/**
 * Translation facade. The 2,000-line type declaration and the two 1,000-line
 * tables that used to live here are split per domain under `./i18n/parts/`
 * (performance review P2-2); merging them back preserves the exact same
 * runtime tables and the same public API for every caller.
 */
const zh = {
  ...zhAi,
  ...zhPlugin,
  ...zhWorkspace,
  ...zhCanvas,
  ...zhEditor,
  ...zhAuth,
  ...zhGraph,
  ...zhSettings,
  ...zhCommon,
};

/** Every UI string key; typing every `t()` call against this table. */
export type TranslationKeys = typeof zh;

// Annotated with the zh-derived type: a missing English key is a compile error.
const en: TranslationKeys = {
  ...enAi,
  ...enPlugin,
  ...enWorkspace,
  ...enCanvas,
  ...enEditor,
  ...enAuth,
  ...enGraph,
  ...enSettings,
  ...enCommon,
};

/** Both language tables; exported so tests can assert key and placeholder parity. */
export const translations: Record<LangType, TranslationKeys> = { zh, en };

export function t(lang: LangType, key: keyof TranslationKeys): string {
  return translations[lang][key];
}

export function tWithParams(
  lang: LangType,
  key: keyof TranslationKeys,
  params: Record<string, string | number>,
): string {
  let result = translations[lang][key];
  for (const [k, v] of Object.entries(params)) {
    // A replacer function keeps `$&` / `$1` inside a user-supplied value (a
    // note title, a file path) literal instead of expanding them.
    result = result.replace(`{${k}}`, () => String(v));
  }
  return result;
}
