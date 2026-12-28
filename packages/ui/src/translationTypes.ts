import type { TranslationConfig, TranslationPageState } from "loopsoar-contracts/schemas";

/** 网页翻译域在 preload 中暴露的方法面（与 contracts channels 一一对应）。 */
export interface TranslationApi {
  getConfig(): Promise<TranslationConfig>;
  saveConfig(payload: TranslationConfig): Promise<TranslationConfig>;
  inspect(payload: { tabId: string; url: string }): Promise<TranslationPageState>;
  start(payload: { tabId: string; url: string }): Promise<TranslationPageState>;
  cancel(payload: { tabId: string }): Promise<TranslationPageState>;
  restore(payload: { tabId: string }): Promise<TranslationPageState>;
  getState(payload: { tabId: string }): Promise<TranslationPageState>;
}

declare module "./types.js" {
  interface LoopsoarAPI {
    /** 网页翻译域（与 preload 的 translation 方法面一一对应）。 */
    translation: TranslationApi;
  }
}
