/** 通用小工具 */

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms | 0)));
}

export function truncate(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function collapse(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/** 粗略 token 估算：中文约 1.6 字符/token，英文约 3.5 字符/token */
export function estimateTokens(messages) {
  let chars = 0;
  for (const m of messages) {
    chars += String(m.content || '').length;
    if (Array.isArray(m.tool_calls)) chars += JSON.stringify(m.tool_calls).length;
  }
  return Math.round(chars / 2.2);
}

export function withTimeout(promise, ms, label = '操作') {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label + '超时（' + ms + 'ms）')), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

/** 从模型返回的 arguments 字符串里尽力解析出 JSON */
export function parseToolArguments(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  const text = String(raw).trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (_) { /* 继续尝试修复 */ }
  // 常见问题：外层多了代码块、尾随逗号、被截断
  let s = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(s);
  } catch (_) { /* noop */ }
  s = s.replace(/,\s*([}\]])/g, '$1');
  try {
    return JSON.parse(s);
  } catch (_) { /* noop */ }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(s.slice(start, end + 1));
    } catch (_) { /* noop */ }
  }
  throw new Error('工具参数不是合法 JSON: ' + truncate(text, 200));
}

/** 一个简单的行内事件总线，用于 service worker 内部广播 */
export function createEmitter() {
  const listeners = new Set();
  return {
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    emit(evt) {
      for (const fn of listeners) {
        try { fn(evt); } catch (e) { console.warn('[navi] listener error', e); }
      }
    }
  };
}
