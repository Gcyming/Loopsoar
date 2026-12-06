/**
 * 器魂（soul）——Loopsoar 的「决定这把剑怎么挥」的那一层。
 *
 * 定位：不是「更聪明的模型」，是「决定用器的哪几路」的意志。
 *   · 定意向（陪着聊 / 让我干活 / 我去查 / 问我自己的事）
 *   · 选路子（六路锋刃里开哪几路，扬长避短）
 *   · 立标准（做到什么算够，写下来可核对）
 *   · 论成败（对着标准核，没标准就说不算）
 *
 * 明确**不**负责：拆步骤、写代码、抓页面、算结果——那些交给借来的 LLM 与工具执行器。
 * 明确**不**负责：权限、沙箱、确认——那些是 permissions/sandbox 的 fail-closed 领域。
 *   器魂只影响「开哪几路」，永不影响「这一路要不要确认」。
 *
 * 纯逻辑、零 IO、零 Electron 依赖：与 permissions/rules/memory 同级约束。
 */
export {
  STAGE_WHEN,
  STAGE_TRIGGERS,
  DELIVERY_WORDS,
  hitStages,
  hasDeliverySignal,
  stageViews,
  stageToolTotal,
  type SoulStageView,
} from "./stages.js";

export {
  decide,
  explain,
  shortExplain,
  SOUL_MODE_LABEL,
  extractAcceptance,
  type SoulMode,
  type SoulDecision,
} from "./decide.js";

export {
  verify,
  type SoulVerifyInput,
  type SoulVerifyCheck,
  type SoulVerifyOutcome,
} from "./verify.js";

export {
  addDoubt,
  settleDoubts,
  insightOf,
  refutedRuleCount,
  practiceNote,
  rowNote,
  emptyPractice,
  noteObservation,
  divergences,
  parsePractice,
  serializePractice,
  EMPTY_PRACTICE,
  type PendingDoubt,
  type SettledDoubt,
  type PracticeState,
  type RuleObservation,
  type Divergence,
} from "./practice.js";

export {
  decideAdvice,
  dedupeAdvice,
  renderAdvice,
  ADVICE_MAX_ITEMS,
  ADVICE_THRESHOLDS,
  type AdviceItem,
  type AdviceKind,
  type AdviceSignals,
} from "./advice.js";

export {
  decodeText,
  stripBom,
  detectDelimiter,
  normalizeNumberCell,
  isBlankRow,
  type DecodeResult,
  type CsvDelimiter,
} from "./dataset.js";

export {
  mineCandidates,
  describeCandidate,
  type MinedCandidate,
  type MineOptions,
} from "./mining.js";

export {
  verifySources,
  extractSources,
  domainOf,
  needsSourceCheck,
  type SoulSourceCheck,
  type SoulSourceOutcome,
} from "./sources.js";

export {
  toLoopStages,
  allowedToolNames,
  blockedBySoul,
  blockedToolNames,
  shouldNarrow,
} from "./plan.js";

export {
  emptyGaps,
  noteGap,
  closeGap,
  gapsToSoulGaps,
  parseGaps,
  serializeGaps,
  MAX_GAP_COUNT,
  MAX_GAPS,
  type GapEntry,
  type GapLedger,
} from "./gaps.js";

export {
  planQueries,
  questEntryTerms,
  acceptAnswer,
  preferSource,
  shouldQuest,
  questDirective,
  termOf,
  worthQuerying,
  type SoulGaps,
  type SoulKnowledgeQuery,
  type SoulKnowledgeAnswer,
} from "./quest.js";

export {
  ChxError,
  CHX_ATOMS,
  SOURCE_RANK,
  MAX_CARDS,
  GAIN_VERIFIED,
  GAIN_PARTIAL,
  PENALTY_REFUTED,
  RULE_START,
  MIN_REACH,
  MIN_JUDGED_ABS,
  PRIOR_HIT,
  PRIOR_MISS,
  RULE_MIN,
  RULE_MAX,
  parseChx,
  evalChx,
  cardGate,
  ruleKey,
  runPraxis,
  praxisVerdictText,
  praxisDirective,
  praxisSelfCheck,
  type ChxAtom,
  type PraxisCard,
  type PraxisHypothesis,
  type PraxisConfig,
  type PraxisVerdict,
  type PraxisRuleResult,
  type PraxisRuleRow,
  type RunPraxisOptions,
  type RunPraxisOutput,
  type CardGate,
} from "./praxis.js";

