import { z } from "zod";
import type { ChannelBinding } from "../validators.js";

/** 网页翻译配置：与聊天模型独立选型，不修改当前聊天供应商的模型。 */
export const TranslationLanguageSchema = z.enum([
  "zh-CN", "zh-TW", "en", "ja", "ko", "fr", "de", "es", "pt", "ru", "ar",
]);
export type TranslationLanguage = z.infer<typeof TranslationLanguageSchema>;

export const TranslationConfigSchema = z.object({
  enabled: z.boolean(),
  showPrompt: z.boolean(),
  /** 静默翻译：外语页直接用已选模型开始翻译，不弹询问；进度仍显示在地址栏按钮。 */
  silent: z.boolean().optional().default(false),
  providerId: z.string().max(200).nullable(),
  model: z.string().max(240),
  /** 传给模型的推理档位；空字符串表示不指定，由模型默认决定。 */
  reasoningEffort: z.string().max(30).optional().default(""),
  targetLanguage: TranslationLanguageSchema,
  displayMode: z.enum(["bilingual", "translated"]),
}).strict();
export type TranslationConfig = z.infer<typeof TranslationConfigSchema>;

export const TranslationLanguageOptions: readonly { id: TranslationLanguage; label: string }[] = [
  { id: "zh-CN", label: "简体中文" },
  { id: "zh-TW", label: "繁體中文" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語" },
  { id: "ko", label: "한국어" },
  { id: "fr", label: "Français" },
  { id: "de", label: "Deutsch" },
  { id: "es", label: "Español" },
  { id: "pt", label: "Português" },
  { id: "ru", label: "Русский" },
  { id: "ar", label: "العربية" },
];

export const TranslationPageRequestSchema = z.object({
  tabId: z.string().min(1).max(200),
  url: z.string().min(1).max(8192),
}).strict();

export const TranslationTabRequestSchema = z.object({
  tabId: z.string().min(1).max(200),
}).strict();

export const TranslationDetectionSchema = z.object({
  language: z.string().min(2).max(24),
  confidence: z.number().min(0).max(1),
  isForeign: z.boolean(),
  sampleLength: z.number().int().nonnegative(),
  title: z.string().max(1000).optional(),
}).strict();
export type TranslationDetection = z.infer<typeof TranslationDetectionSchema>;

export const TranslationPhaseSchema = z.enum([
  "idle", "detecting", "available", "same", "unsupported", "translating", "translated", "partial", "cancelled", "error",
]);
export type TranslationPhase = z.infer<typeof TranslationPhaseSchema>;

export const TranslationPageStateSchema = z.object({
  tabId: z.string(),
  url: z.string(),
  phase: TranslationPhaseSchema,
  detection: TranslationDetectionSchema.nullable(),
  progress: z.object({
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    batchesDone: z.number().int().nonnegative(),
    batchesTotal: z.number().int().nonnegative(),
  }).nullable(),
  error: z.string().nullable(),
  revision: z.number().int().nonnegative(),
}).strict();
export type TranslationPageState = z.infer<typeof TranslationPageStateSchema>;

/** 通道 translation 域：配置持久化与页面翻译任务均走受信 IPC。 */
export const translationChannels: Record<string, ChannelBinding> = {
  "translation:getConfig": { domain: "translation", method: "getConfig", request: null, sensitive: true },
  "translation:saveConfig": { domain: "translation", method: "saveConfig", request: TranslationConfigSchema, sensitive: true },
  "translation:inspect": { domain: "translation", method: "inspect", request: TranslationPageRequestSchema, sensitive: true },
  "translation:start": { domain: "translation", method: "start", request: TranslationPageRequestSchema, sensitive: true },
  "translation:cancel": { domain: "translation", method: "cancel", request: TranslationTabRequestSchema, sensitive: true },
  "translation:restore": { domain: "translation", method: "restore", request: TranslationTabRequestSchema, sensitive: true },
  "translation:getState": { domain: "translation", method: "getState", request: TranslationTabRequestSchema, sensitive: true },
};
