/**
 * Navi content agent
 * ---------------------------------------------------------------
 * 运行在每个页面的主 frame 中（content_scripts, all_frames:false）。
 * 职责：
 *   1. 把页面"翻译"成模型可读的结构化快照（ref + 角色 + 名称 + 关键属性）
 *   2. 执行模型下发的原子操作（点击 / 输入 / 选择 / 滚动 / 按键 / 提取）
 *
 * 设计要点：
 *   - ref 一旦分配给某个元素就长期稳定（不随快照重置），失效元素的 ref 会被回收
 *   - 快照只描述"看得见"的元素，避免把隐藏的 SEO / 模板节点喂给模型
 *   - 所有交互都尽量走原生事件路径，保证 React / Vue 等框架能收到
 *   - 这个文件同时被 jsdom 单测加载，所以不依赖 chrome.* 即可工作
 */
(() => {
  'use strict';

  if (globalThis.__NAVI_CONTENT__) return;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'META', 'LINK', 'HEAD', 'TITLE',
    'BR', 'WBR', 'PATH', 'G', 'DEFS', 'CLIPPATH', 'LINEARGROUP', 'USE', 'SYMBOL',
    'CANVAS-EXTRA', 'PARAM', 'SOURCE', 'TRACK', 'MAP', 'AREA'
  ]);

  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem',
    'menuitemcheckbox', 'menuitemradio', 'option', 'combobox', 'listbox',
    'searchbox', 'slider', 'spinbutton', 'textbox', 'treeitem', 'gridcell',
    'row', 'file', 'clickable'
  ]);

  const MAX_VISITS = 24000;
  const MAX_ELEMENTS = 400;

  // ---------------------------------------------------------------- utils

  function ownWindow(el) {
    const d = el && el.ownerDocument;
    return (d && d.defaultView) || globalThis;
  }

  function collapse(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function truncate(s, n) {
    s = String(s == null ? '' : s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  function clipName(s, n = 140) {
    return truncate(collapse(s), n);
  }

  function sleep(win, ms) {
    return new Promise((r) => (win || globalThis).setTimeout(r, Math.max(0, ms | 0)));
  }

  function cssEscape(v) {
    try {
      if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(v);
    } catch (_) { /* noop */ }
    return String(v).replace(/["\\]/g, '\\$&');
  }

  function textOf(el) {
    if (!el) return '';
    // jsdom 没有 innerText
    const t = typeof el.innerText === 'string' ? el.innerText : el.textContent;
    return t || '';
  }

  // ---------------------------------------------------------------- visibility

  function computed(el) {
    const w = ownWindow(el);
    try {
      return w.getComputedStyle(el);
    } catch (_) {
      return null;
    }
  }

  /** 自身或祖先是否让整棵子树不可见（用于剪枝） */
  function hiddenSubtree(el) {
    if (!el || !el.isConnected) return true;
    const cs = computed(el);
    if (!cs) return false;
    if (cs.display === 'none') return true;
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
    if (parseFloat(cs.opacity || '1') === 0) return true;
    if (el.tagName === 'INPUT' && el.type === 'hidden') return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true' && !isInteractive(el)) return true;
    if (el.tagName === 'DIALOG' && !el.hasAttribute('open')) return true;
    return false;
  }

  /** 元素自身是否有可点击/可见的盒子 */
  function hasBox(el) {
    let r;
    try {
      r = el.getBoundingClientRect();
    } catch (_) {
      return false;
    }
    if (!r) return false;
    if (r.width >= 2 && r.height >= 2) return true;
    // 有些控件（如图标按钮）尺寸极小但仍然可点
    return r.width > 0 && r.height > 0 && el.getClientRects().length > 0;
  }

  // ---------------------------------------------------------------- semantics

  function isInteractive(el) {
    const tag = el.tagName;
    if (tag === 'A') return el.hasAttribute('href') || el.hasAttribute('role') || el.hasAttribute('onclick');
    if (tag === 'BUTTON' || tag === 'SUMMARY') return true;
    if (tag === 'INPUT') return (el.type || 'text').toLowerCase() !== 'hidden';
    if (tag === 'SELECT' || tag === 'TEXTAREA') return true;
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    const role = (el.getAttribute('role') || '').toLowerCase().trim().split(/\s+/)[0];
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if (el.hasAttribute('onclick') || el.hasAttribute('jsaction') || el.hasAttribute('ng-click')) return true;
    const ti = el.getAttribute('tabindex');
    if (ti !== null && Number(ti) >= 0) return true;
    return false;
  }

  /**
   * 兜底识别：很多 H5 / Vue / React 页面用普通 div/li/span 绑定点击事件，
   * 没有语义标签也没有 onclick 属性，但通常会设置 cursor: pointer。
   * 因为 cursor 会继承，只在从非 pointer 变为 pointer 的最外层节点命中，避免噪音。
   */
  const POINTER_TAGS = new Set(['DIV', 'SPAN', 'LI', 'P', 'LABEL', 'ARTICLE', 'SECTION', 'IMG', 'FIGURE', 'TD', 'TH']);
  function isPointerClickable(el) {
    if (!POINTER_TAGS.has(el.tagName)) return false;
    const cs = computed(el);
    if (!cs || cs.cursor !== 'pointer') return false;
    const parent = el.parentElement;
    if (parent) {
      if (parent.closest && parent.closest('a[href],button,[role="button"],[role="link"],[role="option"],[role="menuitem"]')) return false;
      const pTag = parent.tagName;
      const pcs = computed(parent);
      const pLabel = collapse(textOf(parent));
      // 仅当父级本身也会被识别为短文本 pointer 可点元素时才跳过子节点，
      // 避免大容器设了 cursor:pointer 后导致内部选项全部被吞掉。
      if (pcs && pcs.cursor === 'pointer' && POINTER_TAGS.has(pTag) && pLabel.length > 0 && pLabel.length <= 160) {
        return false;
      }
    }
    const label = collapse(textOf(el));
    if (el.tagName === 'IMG') return !!(el.getAttribute('alt') || el.getAttribute('title'));
    return label.length > 0 && label.length <= 160;
  }

  function roleOf(el) {
    const explicit = (el.getAttribute('role') || '').toLowerCase().trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return el.multiple ? 'listbox' : 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset' || t === 'image') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'range') return 'slider';
      if (t === 'file') return 'file';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    const ce = el.getAttribute('contenteditable');
    if (ce === '' || ce === 'true' || ce === 'plaintext-only') return 'textbox';
    if (/^H[1-6]$/.test(tag)) return 'heading' + tag[1];
    return 'clickable';
  }

  function labelText(el) {
    const d = el.ownerDocument;
    const id = el.getAttribute('id');
    if (id) {
      const lbl = d.querySelector('label[for="' + cssEscape(id) + '"]');
      if (lbl && textOf(lbl).trim()) return clipName(textOf(lbl));
    }
    const anc = el.closest ? el.closest('label') : null;
    if (anc && textOf(anc).trim()) return clipName(textOf(anc));
    return '';
  }

  function accessibleName(el) {
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const d = el.ownerDocument;
      const t = lb.split(/\s+/)
        .map((id) => {
          const n = d.getElementById(id);
          return n ? textOf(n) : '';
        })
        .join(' ');
      if (t.trim()) return clipName(t);
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return clipName(aria);

    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      const fromLabel = labelText(el);
      if (fromLabel) return fromLabel;
      const ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) return clipName(ph);
      const title = el.getAttribute('title');
      if (title && title.trim()) return clipName(title);
      const val = el.type === 'password' ? '' : el.value;
      if (tag === 'INPUT' && /^(submit|button|reset)$/i.test(el.type) && val) return clipName(val);
      if (el.getAttribute('name')) return clipName(el.getAttribute('name'));
      return '';
    }

    const own = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' ? textOf(el) : '';
    if (own && own.trim()) return clipName(own);
    const title = el.getAttribute('title');
    if (title && title.trim()) return clipName(title);
    const alt = el.getAttribute('alt');
    if (alt && alt.trim()) return clipName(alt);
    const fallback = textOf(el);
    if (fallback && fallback.trim()) return clipName(fallback);
    return '';
  }

  function isSensitiveField(el) {
    if (!el.tagName) return false;
    const type = (el.type || '').toLowerCase();
    if (type === 'password') return true;
    const probe = [el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('autocomplete'), el.getAttribute('placeholder')]
      .filter(Boolean)
      .join(' ');
    return /pass(word|wd)?|passcode|otp|token|secret|creditcard|cc-number|cvv/i.test(probe);
  }

  function attrHash(el, ref, inFrame) {
    const out = { ref, role: roleOf(el), name: accessibleName(el), tag: el.tagName.toLowerCase() };
    if (inFrame) out.frame = true;
    const tag = el.tagName;
    const notes = [];

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      const type = (el.type || 'text').toLowerCase();
      if (type && type !== 'text') notes.push('type=' + type);
      const ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) notes.push('placeholder="' + clipName(ph, 60) + '"');
      const val = el.value;
      const noisyType = /^(checkbox|radio|file|button|submit|reset|image)$/i.test(type);
      if (val && !noisyType) notes.push('value="' + clipName(isSensitiveField(el) ? '••••••' : val, 80) + '"');
      if (el.getAttribute('autocomplete')) notes.push('autocomplete=' + el.getAttribute('autocomplete'));
    } else if (tag === 'SELECT') {
      const opts = Array.from(el.options || []).slice(0, 12);
      const chosen = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      if (chosen) notes.push('value="' + clipName(chosen.value || textOf(chosen), 40) + '"');
      if (opts.length) {
        notes.push('options: ' + opts.map((o) => clipName(textOf(o) || o.value, 24)).join(' | ') + (el.options.length > 12 ? ' …' : ''));
      }
    } else if (tag === 'A') {
      const href = el.getAttribute('href') || '';
      if (href) notes.push('href=' + truncate(href, 120));
      if (el.getAttribute('target') === '_blank') notes.push('newTab');
    }

    if (el.getAttribute('contenteditable') !== null) notes.push('contenteditable');
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.getAttribute('role') === 'checkbox') {
      if (el.checked !== undefined && el.checked) notes.push('checked');
    }
    if (el.disabled) notes.push('disabled');
    if (el.getAttribute('aria-disabled') === 'true') notes.push('aria-disabled');
    if (el.getAttribute('aria-expanded')) notes.push('expanded=' + el.getAttribute('aria-expanded'));
    if (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false') notes.push('current');
    if (el.required) notes.push('required');
    if (el.getAttribute('aria-haspopup')) notes.push('hasPopup');
    return { ...out, notes };
  }

  function formatElement(d) {
    const notes = d.notes && d.notes.length ? ' ' + d.notes.join(' ') : '';
    const frame = d.frame ? ' (iframe)' : '';
    const name = d.name ? ' "' + String(d.name).replace(/"/g, "'") + '"' : '';
    return '[' + d.ref + '] ' + d.role + name + frame + notes;
  }

  // ---------------------------------------------------------------- snapshot

  function createController(win) {
    const doc = win.document;
    const refs = new Map(); // ref -> Element
    let refOf = new WeakMap(); // Element -> ref
    let seq = 0;
    let lastSnapshotAt = 0;

    function pruneRefs() {
      for (const [ref, el] of refs) {
        if (!el || !el.isConnected) refs.delete(ref);
      }
      refOf = new WeakMap();
      for (const [ref, el] of refs) refOf.set(el, ref);
    }

    function assignRef(el) {
      let ref = refOf.get(el);
      if (ref && refs.get(ref) === el) return ref;
      ref = 'e' + ++seq;
      refs.set(ref, el);
      refOf.set(el, ref);
      return ref;
    }

    function requireRef(ref) {
      const el = refs.get(String(ref || ''));
      if (!el) {
        throw new Error('ref ' + ref + ' 不存在或已失效（页面可能已变化），请重新 observe 后再操作');
      }
      if (!el.isConnected) {
        refs.delete(String(ref));
        throw new Error('ref ' + ref + ' 对应的元素已从页面移除，请重新 observe');
      }
      return el;
    }

    function walkFrame(iframeEl, state) {
      let sub = null;
      try {
        sub = iframeEl.contentDocument;
      } catch (_) {
        sub = null;
      }
      if (!sub || !sub.body) {
        state.frames.push({ src: truncate(iframeEl.getAttribute('src') || '', 160), accessible: false });
        return;
      }
      state.frames.push({ src: truncate(iframeEl.getAttribute('src') || '', 160), accessible: true });
      walkChildren(sub.body, 0, state, true);
    }

    function walkChildren(root, depth, state, inFrame) {
      if (state.stop) return;
      const kids = root.children;
      if (!kids || !kids.length) return;
      for (let i = 0; i < kids.length; i++) {
        if (state.stop || state.visits > MAX_VISITS) {
          state.stop = true;
          state.truncated = true;
          return;
        }
        visit(kids[i], depth, state, inFrame);
      }
    }

    /** 自定义样式的复选框常把 input 藏起来，这时点它的 label 才有效 */
    function controlOf(label) {
      if (label.control) return label.control;
      const id = label.getAttribute('for');
      if (id) {
        const n = label.ownerDocument.getElementById(id);
        if (n) return n;
      }
      return label.querySelector('input[type="checkbox"],input[type="radio"]');
    }

    function hiddenControlLabel(el) {
      if (el.tagName !== 'LABEL') return null;
      const c = controlOf(el);
      if (!c) return null;
      if (c.type !== 'checkbox' && c.type !== 'radio') return null;
      if (hasBox(c)) return null; // 控件自己可见，直接用控件
      return c;
    }

    function visit(el, depth, state, inFrame) {
      if (state.stop) return;
      if (!el || el.nodeType !== 1) return;
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return;
      if (tag === 'svg' || tag === 'SVG') return;
      if (hiddenSubtree(el)) {
        state.skipped++;
        return;
      }
      state.visits++;

      // 任意层级的 iframe 都要处理（真实页面里几乎不会直接挂在 body 下）
      if (tag === 'IFRAME' || tag === 'FRAME') {
        if (state.frameDepth < 1) {
          state.frameDepth += 1;
          walkFrame(el, state);
          state.frameDepth -= 1;
        }
        return;
      }

      const standIn = hiddenControlLabel(el);
      if (standIn) {
        if (state.elements.length < state.maxElements && hasBox(el)) {
          const ref = assignRef(el);
          const d = attrHash(el, ref, inFrame || el.ownerDocument !== doc);
          d.role = standIn.type;
          d.notes = d.notes || [];
          if (standIn.checked) d.notes.push('checked');
          if (standIn.disabled) d.notes.push('disabled');
          state.elements.push(d);
        } else {
          state.overflow++;
        }
      } else if ((isInteractive(el) || isPointerClickable(el)) && hasBox(el)) {
        if (state.elements.length < state.maxElements) {
          state.elements.push(attrHash(el, assignRef(el), inFrame || el.ownerDocument !== doc));
        } else {
          state.overflow++;
        }
      }

      const sr = el.shadowRoot;
      if (sr && sr.children && sr.children.length) {
        walkChildren(sr, depth + 1, state, inFrame);
        return;
      }
      if (tag === 'SELECT') return; // options 已折叠进 select 的描述
      walkChildren(el, depth + 1, state, inFrame);
    }

    function pageText(max = 6000) {
      const body = doc.body || doc.documentElement;
      if (!body) return '';
      let t = textOf(body);
      t = t.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      return truncate(t, max);
    }

    /** 页面标题结构：给模型一个"这页讲什么"的廉价线索 */
    function headings() {
      const out = [];
      let list;
      try {
        list = doc.querySelectorAll('h1,h2,h3');
      } catch (_) {
        return out;
      }
      for (const h of list) {
        if (out.length >= 10) break;
        if (hiddenSubtree(h)) continue;
        const t = collapse(textOf(h));
        if (!t) continue;
        out.push({ level: Number(h.tagName.charAt(1)) || 1, text: truncate(t, 60) });
      }
      return out;
    }

    function dialogs() {
      const out = [];
      const list = doc.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]');
      for (const d of list) {
        if (hiddenSubtree(d)) continue;
        const t = collapse(textOf(d));
        if (t) out.push(truncate(t, 500));
        if (out.length >= 3) break;
      }
      return out;
    }

    function activeElementInfo() {
      const a = doc.activeElement;
      if (!a || a === doc.body || a === doc.documentElement) return null;
      const ref = refOf.get(a);
      if (ref && refs.get(ref) === a) return ref;
      return null;
    }

    function snapshot(opts = {}) {
      pruneRefs();
      const mode = opts.mode === 'full' ? 'full' : 'interactive';
      const maxElements = Math.min(MAX_ELEMENTS, Number(opts.maxElements) || (mode === 'full' ? 250 : 120));
      const state = {
        visits: 0,
        skipped: 0,
        stop: false,
        truncated: false,
        frameDepth: 0,
        elements: [],
        frames: [],
        leafText: [],
        overflow: 0,
        maxElements,
        mode
      };
      const root = doc.body || doc.documentElement;
      if (root) walkChildren(root, 0, state, false);

      const viewport = { w: win.innerWidth || 0, h: win.innerHeight || 0 };
      const scroll = {
        x: Math.round(win.scrollX || 0),
        y: Math.round(win.scrollY || 0),
        pageHeight: Math.round((doc.documentElement && doc.documentElement.scrollHeight) || 0)
      };
      const snap = {
        url: String(win.location && win.location.href || ''),
        title: String(doc.title || ''),
        readyState: doc.readyState,
        viewport,
        scroll,
        elements: state.elements,
        overflow: state.overflow,
        truncated: state.truncated,
        headings: headings(),
        dialogs: dialogs(),
        activeRef: activeElementInfo(),
        frames: state.frames,
        text: mode === 'full' || opts.includeText ? pageText(Number(opts.maxText) || 6000) : null
      };
      snap.text = snap.text || null;
      snap.at = Date.now();
      lastSnapshotAt = snap.at;
      snap.text_rendered = renderSnapshot(snap);
      return snap;
    }

    function renderSnapshot(s) {
      const lines = [];
      lines.push('URL: ' + s.url);
      lines.push('Title: ' + (s.title || '(无)'));
      lines.push(
        'Viewport: ' + s.viewport.w + 'x' + s.viewport.h +
        ' | 滚动: ' + s.scroll.y + '/' + Math.max(0, s.scroll.pageHeight - s.viewport.h)
      );
      if (s.activeRef) lines.push('当前焦点: [' + s.activeRef + ']');
      lines.push('Ready: ' + s.readyState);
      if (s.headings && s.headings.length) {
        lines.push('页面结构: ' + s.headings.map((h) => 'H' + h.level + ' ' + h.text).join(' | '));
      }

      lines.push('');
      lines.push(
        '交互元素 (' + s.elements.length + (s.overflow ? ' +' + s.overflow + ' 未列出' : '') + '):'
      );
      if (s.truncated) {
        lines.push('  ! 页面节点太多，快照在 ' + MAX_VISITS + ' 个节点处被截断：下方列表可能不完整。');
        lines.push('  ! 需要更多内容时请先 scroll，或对局部区域用 extract（带 ref）。');
      }
      if (!s.elements.length) {
        lines.push('  (没有发现可交互元素，可用 extract 读取正文)');
      }
      for (const d of s.elements) lines.push('  ' + formatElement(d));

      if (s.dialogs.length) {
        lines.push('');
        lines.push('弹窗/对话框:');
        for (const d of s.dialogs) lines.push('  ! ' + d);
      }
      if (s.frames.length) {
        const bad = s.frames.filter((f) => !f.accessible);
        if (bad.length) {
          lines.push('');
          lines.push('跨域 iframe（内部不可访问，无法直接操作）:');
          for (const f of bad.slice(0, 5)) lines.push('  - ' + (f.src || '(无 src)'));
        }
      }
      if (s.text) {
        lines.push('');
        lines.push('页面正文:');
        lines.push(s.text);
      }
      return lines.join('\n');
    }

    // ------------------------------------------------------------ actions

    function scrollIntoView(el) {
      try {
        if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      } catch (_) {
        try { el.scrollIntoView(); } catch (_) { /* jsdom */ }
      }
    }

    function fire(el, win2, type) {
      const Ctor = type.startsWith('pointer') ? (win2.PointerEvent || win2.MouseEvent) : win2.Event;
      try {
        el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, composed: true }));
      } catch (_) {
        try { el.dispatchEvent(new win2.Event(type, { bubbles: true })); } catch (_) { /* noop */ }
      }
    }

    function clickElement(el) {
      const w = ownWindow(el);
      scrollIntoView(el);
      let rect = { left: 0, top: 0, width: 0, height: 0 };
      try { rect = el.getBoundingClientRect(); } catch (_) { /* noop */ }
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const base = {
        bubbles: true, cancelable: true, composed: true, view: w,
        clientX: x, clientY: y, button: 0, buttons: 1, detail: 1
      };
      const P = w.PointerEvent || w.MouseEvent;
      const mouse = (type, buttons) => {
        try { return new w.MouseEvent(type, { ...base, buttons }); } catch (_) { return null; }
      };
      const pointer = (type, buttons) => {
        try { return new P(type, { ...base, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true }); } catch (_) { return null; }
      };
      const send = (ev) => {
        if (ev) { try { el.dispatchEvent(ev); } catch (_) { /* noop */ } }
      };
      send(pointer('pointerover', 0));
      send(mouse('mouseover', 0));
      send(mouse('mousemove', 0));
      send(pointer('pointerdown', 1));
      send(mouse('mousedown', 1));
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) { /* noop */ } }
      send(pointer('pointerup', 0));
      send(mouse('mouseup', 0));
      // 原生 click：既能触发框架的 onClick，也能触发 <a> 跳转、checkbox 切换等默认行为
      let nativeOk = false;
      try {
        if (typeof el.click === 'function') {
          el.click();
          nativeOk = true;
        }
      } catch (_) {
        nativeOk = false;
      }
      if (!nativeOk) send(mouse('click', 0));
      return { x: Math.round(x), y: Math.round(y) };
    }

    function pressKey(target, key) {
      const w = ownWindow(target);
      const codes = {
        Enter: 13, Tab: 9, Escape: 27, ' ': 32, ArrowUp: 38, ArrowDown: 40,
        ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Delete: 46, PageUp: 33, PageDown: 34, Home: 36, End: 35
      };
      const code = codes[key] || 0;
      const mk = (type) => {
        try {
          return new w.KeyboardEvent(type, {
            key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key,
            keyCode: code, which: code, charCode: 0,
            bubbles: true, cancelable: true, composed: true, view: w
          });
        } catch (_) {
          return null;
        }
      };
      for (const type of ['keydown', 'keypress', 'keyup']) {
        if (type === 'keypress' && key !== 'Enter' && key !== ' ') continue;
        const ev = mk(type);
        if (ev) {
          try { target.dispatchEvent(ev); } catch (_) { /* noop */ }
        }
      }
    }

    function setNativeValue(el, value) {
      const w = ownWindow(el);
      const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype
        : el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype
          : w.HTMLInputElement.prototype;
      const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value');
      if (setter && setter.set) setter.set.call(el, value);
      else el.value = value;
    }

    function insertText(d, text) {
      try {
        if (d.execCommand) return d.execCommand('insertText', false, text);
      } catch (_) { /* noop */ }
      return false;
    }

    function isEditable(el) {
      const ce = el.getAttribute && el.getAttribute('contenteditable');
      return ce === '' || ce === 'true' || ce === 'plaintext-only';
    }

    async function typeInto(args) {
      const el = requireRef(args.ref);
      const text = String(args.text == null ? '' : args.text);
      const w = ownWindow(el);
      try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (_) { /* noop */ } }

      if (isEditable(el)) {
        const sel = w.getSelection && w.getSelection();
        if (sel && el.ownerDocument.createRange) {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        const ok = insertText(el.ownerDocument, text);
        if (!ok) {
          el.textContent = text;
          fire(el, w, 'input');
        }
      } else if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        if (args.clear !== false) setNativeValue(el, '');
        setNativeValue(el, text);
        fire(el, w, 'input');
        fire(el, w, 'change');
      } else {
        throw new Error('ref ' + args.ref + ' 不是输入框（role=' + roleOf(el) + '），无法输入文本');
      }

      let submitInfo = null;
      if (args.submit) submitInfo = await submitAfterType(el, w);
      return { typed: text.length, submit: submitInfo, value: isSensitiveField(el) ? '••••••' : truncate(el.value || el.textContent || '', 200) };
    }

    async function submitAfterType(el, w) {
      const d = el.ownerDocument;
      const urlBefore = String(w.location.href || '');
      let submitted = false;
      let mutated = false;
      const onSub = () => { submitted = true; };
      try { d.addEventListener('submit', onSub, true); } catch (_) { /* noop */ }

      let mo = null;
      if (w.MutationObserver && d.body) {
        try {
          mo = new w.MutationObserver(() => { mutated = true; });
          mo.observe(d.body, { childList: true, subtree: true, characterData: true });
        } catch (_) {
          mo = null;
        }
      }

      pressKey(el, 'Enter');
      await sleep(w, 220);

      try { d.removeEventListener('submit', onSub, true); } catch (_) { /* noop */ }
      if (mo) {
        try { mo.disconnect(); } catch (_) { /* noop */ }
      }

      if (submitted) return { via: 'enter' };
      // 合成回车不会触发浏览器默认提交；页面若自己处理了 keydown，通常在 200ms 内会有反应
      const changed = mutated || String(w.location.href || '') !== urlBefore;
      if (changed) return { via: 'enter' };

      const form = el.form || (el.closest && el.closest('form'));
      if (form && form.isConnected && typeof form.requestSubmit === 'function') {
        try {
          form.requestSubmit();
          await sleep(w, 80);
          return { via: 'form.requestSubmit' };
        } catch (_) {
          return { via: 'none' };
        }
      }
      return { via: 'none' };
    }

    function findScroller() {
      const root = doc.body || doc.documentElement;
      if (!root) return null;
      const all = root.querySelectorAll('*');
      let best = null;
      let bestScore = 0;
      const limit = Math.min(all.length, 4000);
      for (let i = 0; i < limit; i++) {
        const el = all[i];
        let cs;
        try { cs = win.getComputedStyle(el); } catch (_) { break; }
        if (!cs) continue;
        if (!/(auto|scroll|overlay)/.test(cs.overflowY)) continue;
        const dy = el.scrollHeight - el.clientHeight;
        if (dy > 80 && dy > bestScore) {
          best = el;
          bestScore = dy;
        }
      }
      return best;
    }

    async function doScroll(args) {
      const dir = String(args.direction || 'down');
      if (args.ref) {
        const el = requireRef(args.ref);
        scrollIntoView(el);
        return { moved: true, mode: 'intoView', ref: args.ref };
      }
      const amount = Math.max(80, Number(args.amount) || Math.round((win.innerHeight || 800) * 0.85));
      const delta = dir === 'up' ? -amount : dir === 'left' ? 0 : amount;
      const beforeY = win.scrollY || 0;
      const beforeX = win.scrollX || 0;

      if (dir === 'top' || dir === 'bottom') {
        const target = dir === 'top' ? 0 : (doc.documentElement.scrollHeight || 0);
        try { win.scrollTo({ top: target, behavior: 'instant' }); } catch (_) { win.scrollTo(0, target); }
      } else if (dir === 'left' || dir === 'right') {
        const horiz = dir === 'left' ? -amount : amount;
        try { win.scrollBy({ left: horiz, behavior: 'instant' }); } catch (_) { win.scrollBy(horiz, 0); }
      } else {
        try { win.scrollBy({ top: delta, behavior: 'instant' }); } catch (_) { win.scrollBy(0, delta); }
      }

      let movedY = Math.abs((win.scrollY || 0) - beforeY) > 2;
      let movedX = Math.abs((win.scrollX || 0) - beforeX) > 2;
      let mode = 'window';
      if (!movedY && !movedX) {
        const scroller = findScroller();
        if (scroller) {
          mode = 'container';
          const b = scroller.scrollTop;
          scroller.scrollTop = dir === 'up' ? b - amount : dir === 'top' ? 0 : dir === 'bottom' ? scroller.scrollHeight : b + amount;
          movedY = Math.abs(scroller.scrollTop - b) > 2;
        }
      }
      return {
        moved: movedY || movedX,
        mode,
        scrollY: Math.round(win.scrollY || 0),
        pageHeight: Math.round((doc.documentElement && doc.documentElement.scrollHeight) || 0)
      };
    }

    function extract(args = {}) {
      const format = String(args.format || 'text');
      const scope = args.ref ? requireRef(args.ref) : null;
      const root = scope || doc.body || doc.documentElement;
      if (format === 'links') {
        const seen = new Set();
        const out = [];
        for (const a of (root.querySelectorAll ? root.querySelectorAll('a[href]') : [])) {
          if (hiddenSubtree(a)) continue;
          const href = a.href || a.getAttribute('href');
          const t = clipName(textOf(a) || a.getAttribute('aria-label') || a.getAttribute('title') || '', 80);
          if (!href || !t) continue;
          const key = href + '|' + t;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push('- ' + t + ' → ' + href);
          if (out.length >= 200) break;
        }
        return { ok: true, content: out.length ? out.join('\n') : '(没有找到链接)' };
      }
      if (format === 'table') {
        const tables = root.querySelectorAll ? Array.from(root.querySelectorAll('table')) : [];
        if (!tables.length) return { ok: true, content: '(没有找到表格)' };
        const parts = [];
        for (const t of tables.slice(0, 3)) {
          const rows = Array.from(t.querySelectorAll('tr')).slice(0, 80);
          const lines = [];
          for (const tr of rows) {
            const cells = Array.from(tr.querySelectorAll('th,td')).slice(0, 20)
              .map((c) => clipName(textOf(c), 120));
            if (cells.some(Boolean)) lines.push(cells.join(' | '));
          }
          if (lines.length) parts.push(lines.join('\n'));
        }
        return { ok: true, content: truncate(parts.join('\n\n'), 8000) || '(表格为空)' };
      }
      if (format === 'meta') {
        const meta = (n) => {
          const el = doc.querySelector('meta[name="' + n + '"],meta[property="' + n + '"]');
          return el ? el.getAttribute('content') || '' : '';
        };
        const desc = [meta('description'), meta('og:description')].filter(Boolean).join(' / ');
        const canonicalEl = doc.querySelector('link[rel="canonical"]');
        const canonical = canonicalEl ? canonicalEl.getAttribute('href') || '' : '';
        const heads = Array.from(doc.querySelectorAll('h1,h2,h3')).slice(0, 30).map((h) => h.tagName + ': ' + clipName(textOf(h), 120));
        return {
          ok: true,
          content: [
            'title: ' + (doc.title || '(无)'),
            'description: ' + (desc || '(无)'),
            'canonical: ' + (canonical || '(无)'),
            '',
            '标题结构:',
            ...(heads.length ? heads : ['(没有 h1-h3)'])
          ].join('\n')
        };
      }
      if (format === 'html') {
        const html = scope ? scope.innerHTML : (doc.body ? doc.body.innerHTML : '');
        return { ok: true, content: truncate(html, 8000) };
      }
      // text
      let t = textOf(root);
      t = t.replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      return { ok: true, content: truncate(t, Number(args.maxChars) || 6000) || '(没有可读文本)' };
    }

    function findText(args = {}) {
      const q = collapse(args.text || '').toLowerCase();
      if (!q) throw new Error('find 需要 text 参数');
      const snap = snapshot({ mode: 'interactive', maxElements: 200 });
      const hits = snap.elements.filter((e) => (e.name || '').toLowerCase().includes(q));
      const textHits = [];
      if (!hits.length && doc.body) {
        const candidates = [];
        const walkNodes = (el) => {
          if (!el || el.nodeType !== 1 || candidates.length >= 60) return;
          if (SKIP_TAGS.has(el.tagName) || el.tagName === 'SVG') return;
          if (hiddenSubtree(el)) return;
          const raw = collapse(textOf(el));
          if (!raw || !raw.toLowerCase().includes(q)) return;
          let childMatched = false;
          for (const child of el.children || []) {
            if (!SKIP_TAGS.has(child.tagName) && !hiddenSubtree(child) && collapse(textOf(child)).toLowerCase().includes(q)) {
              childMatched = true;
              walkNodes(child);
            }
          }
          if (!childMatched && hasBox(el)) {
            let onTop = false;
            try {
              const r = el.getBoundingClientRect();
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              if (cx >= 0 && cy >= 0 && cx <= (win.innerWidth || 9999) && cy <= (win.innerHeight || 9999)) {
                const top = doc.elementFromPoint(cx, cy);
                onTop = !!(top && (el === top || el.contains(top) || top.contains(el)));
              }
            } catch (_) { /* noop */ }
            candidates.push({ el, label: clipName(raw, 120), onTop });
          }
        };
        walkNodes(doc.body);
        candidates.sort((a, b) => Number(b.onTop) - Number(a.onTop));
        for (const c of candidates.slice(0, 12)) {
          const ref = assignRef(c.el);
          textHits.push({ ref, label: c.label, onTop: c.onTop });
        }
      }
      const bodyText = pageText(20000).toLowerCase();
      const idx = bodyText.indexOf(q);
      let context = '';
      if (idx >= 0) {
        const raw = pageText(20000);
        context = raw.slice(Math.max(0, idx - 120), Math.min(raw.length, idx + q.length + 180));
      }
      return {
        ok: true,
        content: [
          hits.length
            ? '匹配的可交互元素:'
            : textHits.length
              ? '匹配的可点击文本节点（已分配 ref，可直接 browser_click）:'
              : '没有匹配的可交互元素',
          ...(hits.length
            ? hits.slice(0, 15).map((h) => '  ' + formatElement(h))
            : textHits.map((t) => '  [' + t.ref + '] text "' + t.label.replace(/"/g, "'") + '"' + (t.onTop ? ' (可见顶层)' : ' (可能被遮挡)'))),
          context ? '\n正文中的附近内容:\n  …' + collapse(context) + '…' : '\n正文中没有找到该文字'
        ].join('\n')
      };
    }

    async function waitFor(args = {}) {
      const timeout = Math.min(30000, Number(args.timeoutMs) || 5000);
      if (args.selector) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          let el = null;
          try { el = doc.querySelector(args.selector); } catch (e) { throw new Error('选择器无效: ' + e.message); }
          if (el && !hiddenSubtree(el)) return { ok: true, content: '元素已出现: ' + args.selector, found: true };
          await sleep(win, 150);
        }
        return { ok: true, content: '等待超时，未出现: ' + args.selector, found: false };
      }
      const ms = Math.min(10000, Number(args.ms) || 800);
      await sleep(win, ms);
      return { ok: true, content: '已等待 ' + ms + 'ms', found: true };
    }

    function describeTarget(el) {
      const ref = refOf.get(el);
      return formatElement(attrHash(el, ref || '?', el.ownerDocument !== doc));
    }

    // ---------------------------------------------------------- 视频控制

    function collectVideos(root, depth = 0) {
      const out = [];
      if (!root || !root.querySelectorAll) return out;
      try {
        for (const v of root.querySelectorAll('video')) out.push(v);
      } catch (_) { /* noop */ }
      if (depth < 1) {
        let frames = [];
        try { frames = root.querySelectorAll('iframe'); } catch (_) { frames = []; }
        for (const f of frames) {
          let sub = null;
          try { sub = f.contentDocument; } catch (_) { sub = null; }
          if (sub) out.push(...collectVideos(sub, depth + 1));
        }
      }
      return out;
    }

    function videoArea(v) {
      try {
        const r = v.getBoundingClientRect();
        return (r.width || 0) * (r.height || 0);
      } catch (_) {
        return 0;
      }
    }

    function pickVideo(args) {
      if (args.ref) {
        const el = requireRef(args.ref);
        if (el.tagName === 'VIDEO') return el;
        const inner = el.querySelector && el.querySelector('video');
        if (inner) return inner;
        throw new Error('ref ' + args.ref + ' 不是视频元素（role=' + roleOf(el) + '）');
      }
      const list = collectVideos(doc).filter((v) => videoArea(v) > 0 || v.readyState > 0);
      if (!list.length) {
        throw new Error('页面上没找到 <video>：视频可能在其他标签页、或跨域 iframe 里（浏览器不允许扩展进入）');
      }
      list.sort((a, b) => videoArea(b) - videoArea(a));
      return list[0];
    }

    function videoState(v) {
      const d = Number(v.duration);
      return {
        paused: !!v.paused,
        muted: !!v.muted,
        volume: Math.round((Number(v.volume) || 0) * 100) / 100,
        currentTime: Math.round((Number(v.currentTime) || 0) * 10) / 10,
        duration: Number.isFinite(d) && d > 0 ? Math.round(d * 10) / 10 : null,
        playbackRate: Number(v.playbackRate) || 1,
        ended: !!v.ended
      };
    }

    function clock(t) {
      const sec = Math.max(0, Math.floor(t));
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = sec % 60;
      const mm = String(m).padStart(h ? 2 : 1, '0');
      return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
    }

    function describeVideo(s) {
      return [
        s.paused ? '已暂停' : '播放中',
        s.muted ? '静音' : '有声（音量 ' + s.volume + '）',
        '进度 ' + clock(s.currentTime) + ' / ' + (s.duration ? clock(s.duration) : '未知'),
        '倍速 ' + s.playbackRate + 'x'
      ].join(' · ');
    }

    async function mediaControl(args = {}) {
      const op = String(args.op || 'state');
      const v = pickVideo(args);
      const w = ownWindow(v);

      if (op === 'play') {
        try {
          const p = v.play();
          if (p && typeof p.then === 'function') await p;
        } catch (e) {
          throw new Error('播放被拦住了：' + ((e && e.message) || e) + '（浏览器要求静音或用户手势）');
        }
      } else if (op === 'pause') {
        v.pause();
      } else if (op === 'mute') {
        v.muted = true;
      } else if (op === 'unmute') {
        v.muted = false;
      } else if (op === 'rate') {
        const r = Number(args.value);
        if (!(r >= 0.25 && r <= 16)) throw new Error('倍速要在 0.25–16 之间，收到：' + args.value);
        v.playbackRate = r;
        v.defaultPlaybackRate = r;
      } else if (op === 'seek') {
        const t = Number(args.value);
        if (!Number.isFinite(t) || t < 0) throw new Error('seek 需要秒数，收到：' + args.value);
        v.currentTime = v.duration && Number.isFinite(v.duration) ? Math.min(t, v.duration) : t;
      } else if (op !== 'state') {
        throw new Error('未知 media op：' + op + '（可用 state/play/pause/mute/unmute/rate/seek）');
      }

      await sleep(w, 80);
      const s = videoState(v);
      return { ok: true, content: describeVideo(s), ...s };
    }

    async function act(name, args = {}) {
      try {
        switch (name) {
          case 'click': {
            const el = requireRef(args.ref);
            const pos = clickElement(el);
            const target = describeTarget(el);
            await sleep(win, 60);
            return { ok: true, content: '已点击 ' + target, target, pos };
          }
          case 'type': {
            const r = await typeInto(args);
            let note = '';
            if (r.submit) {
              note = r.submit.via === 'none'
                ? '；但没检测到提交动作（页面对合成回车无响应），需要改用 click 点搜索/提交按钮'
                : '，并已提交（' + r.submit.via + '）';
            }
            return { ok: true, content: '已输入 ' + r.typed + ' 个字符' + note, ...r };
          }
          case 'select': {
            const el = requireRef(args.ref);
            if (el.tagName !== 'SELECT') {
              throw new Error('目标不是原生 <select>（role=' + roleOf(el) + '）。请改用 click 展开下拉框后，再 click 选项');
            }
            const want = String(args.value == null ? '' : args.value);
            const opts = Array.from(el.options || []);
            const pick = opts.find((o) => o.value === want)
              || opts.find((o) => collapse(textOf(o)) === want)
              || opts.find((o) => collapse(textOf(o)).toLowerCase() === want.toLowerCase())
              || opts.find((o) => collapse(textOf(o)).toLowerCase().includes(want.toLowerCase()));
            if (!pick) {
              throw new Error('没有匹配 "' + want + '" 的选项。可选：' + opts.slice(0, 20).map((o) => (o.value || '') + '=' + collapse(textOf(o))).join(' | '));
            }
            const w = ownWindow(el);
            try {
              pick.selected = true;
              setNativeValue(el, pick.value);
            } catch (_) { /* noop */ }
            fire(el, w, 'input');
            fire(el, w, 'change');
            return { ok: true, content: '已选择 "' + collapse(textOf(pick)) + '"', value: pick.value };
          }
          case 'scroll': {
            const r = await doScroll(args);
            return {
              ok: true,
              content: r.moved ? '已滚动（' + r.mode + '）' : '页面没有滚动（可能已经在' + (args.direction || 'down') + '边界，或内容在别的可滚动容器里）',
              ...r
            };
          }
          case 'press_key': {
            const el = args.ref ? requireRef(args.ref) : (doc.activeElement || doc.body);
            pressKey(el, String(args.key || 'Enter'));
            await sleep(win, 80);
            return { ok: true, content: '已按下 ' + (args.key || 'Enter') };
          }
          case 'hover': {
            const el = requireRef(args.ref);
            const w = ownWindow(el);
            const r = el.getBoundingClientRect();
            const init = { bubbles: true, cancelable: true, composed: true, view: w, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
            const P = w.PointerEvent || w.MouseEvent;
            try { el.dispatchEvent(new P('pointerover', { ...init, pointerType: 'mouse' })); } catch (_) { /* noop */ }
            try { el.dispatchEvent(new w.MouseEvent('mouseover', init)); } catch (_) { /* noop */ }
            try { el.dispatchEvent(new w.MouseEvent('mousemove', init)); } catch (_) { /* noop */ }
            return { ok: true, content: '已悬停 ' + describeTarget(el) };
          }
          case 'extract': {
            const r = extract(args);
            return r;
          }
          case 'find': {
            return findText(args);
          }
          case 'wait': {
            return waitFor(args);
          }
          case 'describe': {
            const el = requireRef(args.ref);
            const target = describeTarget(el);
            return { ok: true, content: target, target };
          }
          case 'media': {
            return await mediaControl(args);
          }
          case 'observe': {
            const snap = snapshot({ mode: args.mode || 'interactive', includeText: args.includeText });
            return { ok: true, content: snap.text_rendered, snapshot: snap };
          }
          default:
            throw new Error('未知操作: ' + name);
        }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e) };
      }
    }

    return {
      snapshot,
      act,
      refs,
      get url() { return String(win.location && win.location.href || ''); },
      get lastSnapshotAt() { return lastSnapshotAt; }
    };
  }

  // ---------------------------------------------------------------- wiring

  const api = { create: createController, version: 1 };
  try {
    Object.defineProperty(globalThis, '__NAVI_CONTENT__', { value: api, configurable: true });
  } catch (_) {
    globalThis.__NAVI_CONTENT__ = api;
  }

  // 仅在真实扩展环境挂监听（jsdom 测试里没有 chrome）
  const hasChrome = typeof chrome !== 'undefined' && chrome && chrome.runtime && chrome.runtime.id;
  if (!hasChrome) return;

  let controller = null;
  function getController() {
    if (!controller) controller = createController(window);
    return controller;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.__navi !== true) return undefined;
    if (msg.cmd === 'ping') {
      sendResponse({ ok: true, pong: true, url: location.href, ready: document.readyState });
      return undefined;
    }
    if (msg.cmd === 'snapshot') {
      try {
        sendResponse({ ok: true, data: getController().snapshot(msg.opts || {}) });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
      return undefined;
    }
    if (msg.cmd === 'act') {
      getController()
        .act(msg.name, msg.args || {})
        .then((r) => sendResponse({ ok: true, data: r }))
        .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
      return true; // async
    }
    return undefined;
  });
})();
