// Detailed distribution settings stored in D1 settings(distribution_settings).
export interface DistributionSettings {
  translation: { enabled: boolean; autoTranslate: boolean;
    targetMode: "follow_ui"|"fixed"; targetLanguage: string };
  retentionDays: number; attachmentsEnabled: boolean;
  share: { enabled: boolean; defaultDays: number; defaultMaxViews: number;
    requirePassword: boolean };
  remoteImages: { blockByDefault: boolean };
  adminSessionMinutes: number;
}
export const DEFAULT_DISTRIBUTION_SETTINGS: DistributionSettings = {
  translation: { enabled: true, autoTranslate: false,
    targetMode: "follow_ui", targetLanguage: "zh-CN" },
  retentionDays: 0, attachmentsEnabled: true,
  share: { enabled: true, defaultDays: 7, defaultMaxViews: 10,
    requirePassword: false },
  remoteImages: { blockByDefault: true }, adminSessionMinutes: 0,
};
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? v as Record<string, unknown> : {};
const bool = (v: unknown, d: boolean) => typeof v === "boolean" ? v : d;
const int = (v: unknown, d: number, lo: number, hi: number) =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.floor(v))) : d;
const LANGS = ["zh-CN","zh-TW","en","ja","ko","de","fr","es","ru","ar","pt-BR","it","vi"];
export function normalizeDistributionSettings(raw: unknown): DistributionSettings {
  const b = obj(raw), t = obj(b.translation), sh = obj(b.share),
    ri = obj(b.remoteImages), d = DEFAULT_DISTRIBUTION_SETTINGS;
  return {
    translation: { enabled: bool(t.enabled, d.translation.enabled),
      autoTranslate: bool(t.autoTranslate, d.translation.autoTranslate),
      targetMode: t.targetMode === "fixed" ? "fixed" : "follow_ui",
      targetLanguage: LANGS.includes(t.targetLanguage as string)
        ? t.targetLanguage as string : d.translation.targetLanguage },
    retentionDays: int(b.retentionDays, 0, 0, 3650),
    attachmentsEnabled: bool(b.attachmentsEnabled, true),
    share: { enabled: bool(sh.enabled, true),
      defaultDays: int(sh.defaultDays, 7, 1, 90),
      defaultMaxViews: int(sh.defaultMaxViews, 10, 1, 1000),
      requirePassword: bool(sh.requirePassword, false) },
    remoteImages: { blockByDefault: bool(ri.blockByDefault, true) },
    adminSessionMinutes: int(b.adminSessionMinutes, 0, 0, 10080),
  };
}
export const publicDistributionSettings = (s: DistributionSettings) => ({
  translation: s.translation, attachmentsEnabled: s.attachmentsEnabled,
  share: { enabled: s.share.enabled, defaultDays: s.share.defaultDays,
    defaultMaxViews: s.share.defaultMaxViews,
    requirePassword: s.share.requirePassword },
  remoteImages: s.remoteImages, adminSessionMinutes: s.adminSessionMinutes,
});
