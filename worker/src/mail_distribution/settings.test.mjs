import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDistributionSettings, publicDistributionSettings }
  from "./settings.ts";
test("defaults follow ui, block remote, share 7d/10", () => {
  const s = normalizeDistributionSettings(null);
  assert.equal(s.translation.targetMode, "follow_ui");
  assert.equal(s.remoteImages.blockByDefault, true);
  assert.deepEqual([s.share.defaultDays, s.share.defaultMaxViews], [7, 10]);
});
test("clamps and rejects junk", () => {
  const s = normalizeDistributionSettings({ retentionDays: 99999,
    adminSessionMinutes: -5, translation: { targetLanguage: "xx",
      targetMode: "fixed", autoTranslate: true },
    share: { defaultDays: 0, defaultMaxViews: 99999 } });
  assert.equal(s.retentionDays, 3650);
  assert.equal(s.adminSessionMinutes, 0);
  assert.equal(s.translation.targetLanguage, "zh-CN");
  assert.equal(s.share.defaultDays, 1);
  assert.equal(s.share.defaultMaxViews, 1000);
  assert.equal("retentionDays" in publicDistributionSettings(s), false);
});
