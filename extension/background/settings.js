/** 扩展设置：只剩「连哪个桥」和「怎么显示」 */

const KEY = 'navi.settings';

export const DEFAULTS = {
  bridgePort: 47821,
  autoConnect: true,
  maxSnapshotElements: 120
};

export async function getSettings() {
  let stored = {};
  try {
    const got = await chrome.storage.local.get(KEY);
    stored = got && got[KEY] ? got[KEY] : {};
  } catch (_) { /* 首次安装或存储不可用 */ }
  const merged = { ...DEFAULTS, ...stored };
  merged.bridgePort = Math.min(65535, Math.max(1024, Number(merged.bridgePort) || DEFAULTS.bridgePort));
  merged.maxSnapshotElements = Math.min(400, Math.max(20, Number(merged.maxSnapshotElements) || 120));
  merged.autoConnect = merged.autoConnect !== false;
  return merged;
}

export async function saveSettings(patch) {
  const cur = await getSettings();
  const next = { ...cur, ...(patch || {}) };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function publicSettings(s) {
  return {
    bridgePort: s.bridgePort,
    autoConnect: s.autoConnect,
    maxSnapshotElements: s.maxSnapshotElements
  };
}
