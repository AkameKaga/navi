/**
 * MCP tool definitions for the browser bridge.
 *
 * The model (DSH) calls these; each one becomes a single command sent to the
 * browser extension, which runs it against the live page.
 */

export const ACTIONS = ['click', 'type', 'select', 'press_key', 'hover', 'scroll'];

const refParam = {
  type: 'string',
  description: '元素编号，形如 "e12"，来自最近一次 browser_observe 的结果'
};

export const TOOLS = [
  {
    name: 'browser_status',
    description:
      '检查浏览器扩展是否已连接，以及当前标签页是什么。任何浏览器操作失败、或不确定页面状态时先调用它。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'browser_observe',
    description:
      '读取当前标签页，返回可交互元素列表（每个元素带 ref）、页面标题结构、滚动位置和弹窗。' +
      'ref 只在下一次页面变化前有效；操作失败提示 ref 失效时重新调用它。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['interactive', 'full'],
          description: 'interactive（默认）只列可交互元素，省 token；full 额外返回页面正文'
        },
        includeText: { type: 'boolean', description: '在 interactive 模式下也附带正文纯文本' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'browser_click',
    description: '点击页面元素（按钮、链接、复选框、菜单项）。点击支付、删除、发送、提交这类按钮前，先向用户确认。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: refParam,
        allowRisky: {
          type: 'boolean',
          description: '仅在用户于对话中明确同意后设为 true：允许点击会被判定为不可逆的元素（支付/删除/发送/提交）'
        }
      },
      required: ['ref'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_type',
    description: '在输入框、文本域或富文本编辑器里输入文字，默认替换原有内容。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '输入框的 ref' },
        text: { type: 'string', description: '要输入的文字' },
        submit: {
          type: 'boolean',
          description: '输入后尝试按回车提交；对只监听键盘事件的页面有效，表单会自动 requestSubmit。工具会明确告诉有没有提交成功'
        },
        clear: { type: 'boolean', description: '是否先清空原内容，默认 true' }
      },
      required: ['ref', 'text'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_select',
    description:
      '选择原生 <select> 下拉框的选项。用 div 做的自定义下拉框不能用这个：先 browser_click 展开，再 observe 后点选项。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'select 元素的 ref' },
        value: { type: 'string', description: '选项的 value 或显示文字' }
      },
      required: ['ref', 'value'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_key',
    description:
      '发送按键事件（Enter、Escape、Tab、ArrowDown、PageDown…）。这是合成事件：页面 JS 能收到，但不产生浏览器原生默认行为（不会真的移动焦点或提交表单）。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '键名，如 Enter / Escape / Tab / ArrowDown / PageDown' },
        ref: { type: 'string', description: '可选：按键目标元素，默认当前焦点元素' }
      },
      required: ['key'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_scroll',
    description: '滚动页面或内部可滚动容器，用于加载懒加载内容、查看下方内容、触发无限列表。',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom', 'left', 'right'] },
        amount: { type: 'number', description: '滚动像素，默认约一屏' },
        ref: { type: 'string', description: '可选：把该元素滚动到视野中央' }
      },
      required: ['direction'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_media',
    description:
      '控制页面里的视频：查状态、播放、暂停、静音/取消静音、改倍速、跳进度。' +
      '课程网站、视频号、在线课堂用它；页面没有 <video> 时会明确告诉你。默认操作页面上面积最大的视频。',
    inputSchema: {
      type: 'object',
      properties: {
        op: {
          type: 'string',
          enum: ['state', 'play', 'pause', 'mute', 'unmute', 'rate', 'seek'],
          description: 'state=只查状态；play/pause 播控；mute/unmute 静音开关；rate/seek 需要 value'
        },
        ref: { type: 'string', description: '可选：指定某个视频元素（一般是包含视频的容器 ref）' },
        value: { type: 'number', description: 'op=rate 时是倍速（0.25–16）；op=seek 时是秒数' }
      },
      required: ['op'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_read',
    description:
      '提取页面内容用于阅读或总结：正文、全部链接、表格数据、页面元信息。读长内容优先用它，不要用 observe 拉全文。',
    inputSchema: {
      type: 'object',
      properties: {
        format: {
          type: 'string',
          enum: ['text', 'links', 'table', 'meta', 'html'],
          description: 'text=正文，links=链接列表，table=表格（保留行列），meta=标题/描述/各级标题，html=原始 HTML'
        },
        ref: { type: 'string', description: '可选：只提取该元素内部的内容' },
        maxChars: { type: 'number', description: 'text 模式的最大字符数，默认 6000' }
      },
      required: ['format'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_find',
    description: '在当前页面按文字搜索元素与正文，返回匹配的 ref 和上下文片段。不知道目标元素在哪时用它。',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '要搜索的文字' } },
      required: ['text'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_navigate',
    description: '当前标签页跳转、后退、前进或刷新。能点页面上的链接就优先点链接，不要靠猜网址。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'] },
        url: { type: 'string', description: 'action=goto 时的地址，可写相对路径' }
      },
      required: ['action'],
      additionalProperties: false
    }
  },
  {
    name: 'browser_tab',
    description: '管理标签页：列出、打开、切换、关闭。切换后所有操作都作用在新标签页上（旧 ref 全部失效）。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'open', 'switch', 'close'] },
        url: { type: 'string', description: 'open 时的网址；switch 时也可用网址匹配' },
        tabId: { type: 'number', description: 'switch / close 时的标签页 id' }
      },
      required: ['action'],
      additionalProperties: false
    }
  }
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** 把 MCP 工具调用翻译成扩展能执行的命令 */
export function toCommand(name, args = {}) {
  const tool = BY_NAME.get(name);
  if (!tool) throw new Error('未知工具：' + name);
  const a = args && typeof args === 'object' ? args : {};

  switch (name) {
    case 'browser_status':
      return { cmd: 'status' };
    case 'browser_observe':
      return { cmd: 'observe', args: { mode: a.mode, includeText: a.includeText } };
    case 'browser_click':
      if (!a.ref) throw new Error('browser_click 缺少 ref');
      return { cmd: 'click', args: { ref: a.ref, allowRisky: a.allowRisky === true } };
    case 'browser_type':
      if (!a.ref) throw new Error('browser_type 缺少 ref');
      return {
        cmd: 'type',
        args: { ref: a.ref, text: a.text == null ? '' : String(a.text), submit: a.submit === true, clear: a.clear !== false }
      };
    case 'browser_select':
      if (!a.ref) throw new Error('browser_select 缺少 ref');
      return { cmd: 'select', args: { ref: a.ref, value: String(a.value == null ? '' : a.value) } };
    case 'browser_key':
      if (!a.key) throw new Error('browser_key 缺少 key');
      return { cmd: 'press_key', args: { key: String(a.key), ref: a.ref } };
    case 'browser_scroll':
      if (!a.direction) throw new Error('browser_scroll 缺少 direction');
      return { cmd: 'scroll', args: { direction: String(a.direction), amount: a.amount, ref: a.ref } };
    case 'browser_media':
      return { cmd: 'media', args: { op: String(a.op || 'state'), ref: a.ref, value: a.value } };
    case 'browser_read':
      if (!a.format) throw new Error('browser_read 缺少 format');
      return { cmd: 'extract', args: { format: String(a.format), ref: a.ref, maxChars: a.maxChars } };
    case 'browser_find':
      if (!a.text) throw new Error('browser_find 缺少 text');
      return { cmd: 'find', args: { text: String(a.text) } };
    case 'browser_navigate': {
      const action = String(a.action || 'goto');
      if (action === 'goto' && !a.url) throw new Error('browser_navigate action=goto 需要 url');
      return { cmd: 'navigate', args: { action, url: a.url } };
    }
    case 'browser_tab':
      if (!a.action) throw new Error('browser_tab 缺少 action');
      return { cmd: 'tab', args: { action: String(a.action), url: a.url, tabId: a.tabId } };
    default:
      throw new Error('未知工具：' + name);
  }
}
