/** 扩展设置：多客户端桥配置与显示偏好 */

const KEY = 'navi.settings';

export const DEFAULT_PROFILES = [
  { id: 'dsh', label: 'DSH', port: 47821 },
  { id: 'antigravity', label: '反重力', port: 47822 },
  { id: 'codex', label: 'Codex', port: 47823 }
];

export const DEFAULTS = {
  bridgePort: 47821,
  activeProfile: 'dsh',
  profiles: DEFAULT_PROFILES,
  autoConnect: true,
  maxSnapshotElements: 120
};

function clampPort(p, fallback) {
  const n = Number(p);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(65535, Math.max(1024, Math.round(n)));
}

function normalizeProfiles(raw, legacyPort) {
  const list = Array.isArray(raw) && raw.length ? raw : DEFAULT_PROFILES;
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const baseId = String(item.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '') || ('custom-' + (i + 1));
    let id = baseId;
    let n = 2;
    while (seen.has(id)) id = baseId + '-' + (n++);
    seen.add(id);
    const label = String(item.label || '').trim().slice(0, 20) || id;
    const fallback = DEFAULT_PROFILES.find((d) => d.id === id)?.port ?? 47824;
    out.push({ id, label, port: clampPort(item.port, fallback) });
  }
  if (!out.length) {
    return DEFAULT_PROFILES.map((p) => ({ ...p }));
  }
  // 兼容旧版：首次升级且只保存了 bridgePort 时保留原端口
  if (!Array.isArray(raw) && legacyPort != null) {
    const dsh = out.find((p) => p.id === 'dsh') || out[0];
    if (dsh) dsh.port = clampPort(legacyPort, dsh.port);
  }
  return out;
}

function normalizeSettings(stored) {
  const raw = stored && typeof stored === 'object' ? stored : {};
  const profiles = normalizeProfiles(raw.profiles, raw.bridgePort);
  let activeProfile = String(raw.activeProfile || DEFAULTS.activeProfile);
  if (!profiles.some((p) => p.id === activeProfile)) {
    activeProfile = profiles[0].id;
  }
  const active = profiles.find((p) => p.id === activeProfile) || profiles[0];
  return {
    bridgePort: active ? active.port : clampPort(raw.bridgePort, DEFAULTS.bridgePort),
    activeProfile,
    profiles,
    autoConnect: raw.autoConnect !== false,
    maxSnapshotElements: Math.min(400, Math.max(20, Number(raw.maxSnapshotElements) || 120))
  };
}

export async function getSettings() {
  let stored = {};
  try {
    const got = await chrome.storage.local.get(KEY);
    stored = got && got[KEY] ? got[KEY] : {};
  } catch (_) { /* 首次安装或存储不可用 */ }
  return normalizeSettings(stored);
}

export async function saveSettings(patch) {
  const cur = await getSettings();
  const merged = { ...cur, ...(patch || {}) };
  // 如果只改了 bridgePort，同步到当前激活的客户端
  if (patch && patch.bridgePort != null && !patch.profiles) {
    const targetId = patch.activeProfile || cur.activeProfile;
    merged.profiles = cur.profiles.map((p) =>
      p.id === targetId ? { ...p, port: clampPort(patch.bridgePort, p.port) } : p
    );
  }
  const next = normalizeSettings(merged);
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function publicSettings(s) {
  return {
    bridgePort: s.bridgePort,
    activeProfile: s.activeProfile,
    profiles: Array.isArray(s.profiles) ? s.profiles.map((p) => ({ id: p.id, label: p.label, port: p.port })) : DEFAULT_PROFILES.map((p) => ({ ...p })),
    autoConnect: s.autoConnect,
    maxSnapshotElements: s.maxSnapshotElements
  };
}
