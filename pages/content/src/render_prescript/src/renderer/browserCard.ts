/** Plain-words browser tool cards: what they say, when they may run, and who may approve. */

import {
  browserBridgeStorage,
  browserToolLabel,
  isActTool,
  isBrowserToolName,
  platformForUrl,
} from '@extension/storage';

export interface TabInfo {
  title?: string;
  url?: string;
}

/* ---------- settings (ask until storage says otherwise) ---------- */

export const cardSettings = { askBeforeActing: true, autoRunReads: false };

const applySettings = (s?: { askBeforeActing?: boolean; autoRunReads?: boolean } | null): void => {
  if (!s) return;
  cardSettings.askBeforeActing = s.askBeforeActing !== false;
  cardSettings.autoRunReads = s.autoRunReads === true;
};
browserBridgeStorage.subscribe(() => applySettings(browserBridgeStorage.getSnapshot()));
browserBridgeStorage
  .get()
  .then(applySettings)
  .catch(() => {});

export const allowReadingAlways = async (): Promise<void> => {
  cardSettings.autoRunReads = true;
  await browserBridgeStorage.set(prev => ({ ...prev, autoRunReads: true }));
};

/* ---------- approval and auto-run ---------- */

export const shouldAutoRun = (o: {
  name: string;
  autoExecute: boolean;
  autoDiscovery: boolean;
  autoRunReads: boolean;
  askBeforeActing: boolean;
  inUserMessage: boolean;
}): boolean => {
  if (o.inUserMessage) return false;
  const auto = o.autoExecute === true;
  if (isActTool(o.name)) return auto && o.askBeforeActing === false;
  if (isBrowserToolName(o.name)) return auto || o.autoRunReads === true;
  if (o.name === 'get_tool_schema' || o.name === 'tool_lookup') return auto || o.autoDiscovery === true;
  return auto;
};

/** A click the page or auto-run made (isTrusted false) never approves an act tool while asking is on. */
export const mayRun = (name: string, trusted: boolean, askBeforeActing = cardSettings.askBeforeActing): boolean =>
  trusted || !isActTool(name) || askBeforeActing === false;

/* ---------- card text (all parameters are untrusted: render with textContent only) ---------- */

/** One line, no control or direction-override characters, at most `max` long. */
const clip = (value: unknown, max = 80): string => {
  const raw = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
  const s = raw.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\s]+/g, ' ');
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

const parseUrl = (value: unknown): URL | null => {
  try {
    return new URL(String(value ?? ''));
  } catch {
    return null;
  }
};

/** Host first, so a long or misleading address cannot hide where it really goes. */
const urlLines = (verb: string, value: unknown): string[] => {
  const url = parseUrl(value);
  if (!url?.host) return [`${verb}: ${clip(value)}`];
  return [`${verb}: ${clip(url.host)}`, `Address: ${clip(url.href, 120)}`];
};

export interface ElementLabel {
  label: string;
  type: string;
}
type LabelFor = (index: number) => ElementLabel | undefined;

/** Read like the background does; NaN when the step names no element. */
const stepIndex = (step: any): number => (step?.index == null ? NaN : Number(step.index));

const interactSteps = (params: Record<string, unknown>): any[] =>
  Array.isArray(params.actions) && params.actions.length ? params.actions : [params];

/** Mirrors doInteract: the tagged element wins, the selector is only used if the tag is gone. */
const describeStep = (step: any, labelFor?: LabelFor): string => {
  const action = String(step?.action ?? '');
  const index = stepIndex(step);
  const selector = step?.selector != null ? `"${clip(step.selector, 40)}"` : '';
  const known = Number.isFinite(index) ? labelFor?.(index) : undefined;
  const label = known ? clip(known.label, 60).replace(/"/g, "'").trim() : '';

  let target = selector;
  if (Number.isFinite(index)) {
    target = label ? `"${label}"` : `item ${index} on the page`;
    // Typing reads better without the kind: Type "hello" into "Search"
    const kind = label && action !== 'fill' ? clip(known!.type, 20).trim() : '';
    if (kind) target += ` (${kind})`;
    if (selector) target += ` (or ${selector} if that is gone)`;
  }

  const value = step?.value != null ? clip(step.value) : '';
  const on = (word: string) => (target ? ` ${word} ${target}` : '');
  switch (action) {
    case 'click':
      return `Click ${target || 'the page'}`;
    case 'fill':
      return `Type "${value}"${on('into')}`;
    case 'select':
      return `Choose "${value}"${on('in')}`;
    case 'hover':
      return `Point at ${target || 'the page'}`;
    case 'check':
      return `Tick ${target || 'a box'}`;
    case 'uncheck':
      return `Untick ${target || 'a box'}`;
    case 'press':
    case 'press_enter': {
      const mods = Array.isArray(step.modifiers) ? step.modifiers.map((m: unknown) => `${clip(m, 8)}+`).join('') : '';
      return `Press ${mods}${action === 'press_enter' ? 'Enter' : value || 'Enter'}${on('on')}`;
    }
    case 'scroll':
      return `Scroll the page${value ? ` (${value})` : ''}`;
    case 'get':
      return `Read ${target || 'the page'}`;
    case 'wait':
      return 'Wait for the page';
    default:
      return `Unknown step "${clip(action, 30)}"`;
  }
};

/* ---------- what the last snapshot of each tab called its elements (this page load only) ---------- */

const snapshots = new Map<number, Map<number, ElementLabel>>();
const summaryRefreshers = new Set<() => boolean>();
const refreshSummaries = (): void => summaryRefreshers.forEach(f => f() || summaryRefreshers.delete(f));

/** Call before a tool runs: a new snapshot or a page change makes the old labels wrong. */
export const forgetLabels = (name: string, params: Record<string, unknown>): void => {
  if (name !== 'browser_snapshot_tab' && name !== 'browser_navigate') return;
  if (snapshots.delete(Number(params.tabId))) refreshSummaries();
};

/** Call with a tool's result: keeps a snapshot's labels, drops them after a click that changed the address. */
export const rememberLabels = (name: string, params: Record<string, unknown>, result: any): void => {
  const tabId = Number(params.tabId);
  const text = resultText(result);
  if (name === 'browser_interact_tab' && text.includes('(url changed)')) {
    if (snapshots.delete(tabId)) refreshSummaries();
    return;
  }
  if (name !== 'browser_snapshot_tab' || !text.startsWith('Title: ')) return;
  try {
    // "Title: ..\nURL: ..\nInteractive elements: N\n\n[{index, tag, type, label}]"
    const rows: any[] = JSON.parse(text.slice(text.indexOf('\n\n') + 2));
    snapshots.set(tabId, new Map(rows.map(r => [Number(r.index), { label: String(r.label), type: String(r.type) }])));
    refreshSummaries();
  } catch {
    // unexpected shape: cards fall back to item numbers
  }
};

export const labelLookup =
  (tabId: unknown): LabelFor =>
  index =>
    snapshots.get(Number(tabId))?.get(index);

/** The raw labels behind the card's lines, by step position. The background stops if one no longer matches. */
export const expectedLabels = (params: Record<string, unknown>, labelFor: LabelFor): Record<string, string> => {
  const expected: Record<string, string> = {};
  interactSteps(params).forEach((step, i) => {
    const known = ['scroll', 'wait'].includes(String(step?.action)) ? undefined : labelFor(stepIndex(step));
    if (known) expected[String(i)] = known.label;
  });
  return expected;
};

export const siteName = (pageUrl: string): string => {
  const url = parseUrl(pageUrl);
  if (url?.hostname === 'github.com') return 'GitHub Copilot';
  return platformForUrl(pageUrl)?.label ?? 'Your AI';
};

/** Title and the plain lines under it. Mirrors how the background reads the same parameters. */
export const describeBrowserCall = (
  name: string,
  params: Record<string, unknown>,
  pageUrl: string,
  tab?: TabInfo,
  labelFor?: LabelFor,
): { title: string; lines: string[] } => {
  const title = `${siteName(pageUrl)} wants to: ${browserToolLabel(name) ?? 'Use your browser'}`;
  const lines: string[] = [];

  if (params.tabId != null) {
    const host = parseUrl(tab?.url)?.host;
    lines.push(
      tab
        ? `Tab: ${clip(tab.title || host, 60)}${host ? ` (${clip(host)})` : ''}`
        : `Tab number ${clip(params.tabId, 12)}`,
    );
  } else if (name === 'browser_get_selection') {
    lines.push('Tab: the one you are looking at');
  }

  if (name === 'browser_open_tab') {
    lines.push(...urlLines('Open', params.url));
  } else if (name === 'browser_navigate') {
    const action = String(params.action ?? '');
    if (action === 'back') lines.push('Go back one page');
    else if (action === 'forward') lines.push('Go forward one page');
    else if (action === 'reload') lines.push('Reload the page');
    else lines.push(...urlLines('Go to', params.url));
  } else if (name === 'browser_interact_tab') {
    lines.push(...interactSteps(params).map((s, i) => `${i + 1}. ${describeStep(s, labelFor)}`));
  }

  return { title, lines };
};

/* ---------- results and errors ---------- */

const ACCESS_ERROR = /browser access|allow access|cannot access contents|permission to access|host permission/i;
const FAILURE_PREFIX =
  /^(Error running |Unknown browser tool|Browser tools are off|Tab control is off|Refusing to |That tab |That destination |Only http|Browser store pages |Could not |No tab found)/;
// browser_interact_tab stops at the first bad step, so only the line before "Final URL" counts.
const FAILED_STEP =
  /(^|\n)step \d+[^\n]*(: stopped\.|No element matched|No matching option|not checkable|Interaction error|invalid action|page blocked|timeout waiting)[^\n]*\nFinal URL: [^\n]*$/;

const resultText = (result: any): string =>
  typeof result === 'string'
    ? result
    : String((Array.isArray(result?.content) && result.content.find((c: any) => c?.type === 'text')?.text) || '');

/** Short messages only: a page that merely mentions "Allow access" is not an access error. */
export const isAccessError = (text: string): boolean => text.length < 600 && ACCESS_ERROR.test(text);

/** The browser tools report most failures as ordinary text results. */
export const browserFailed = (name: string, result: any): boolean => {
  const text = resultText(result);
  if (FAILED_STEP.test(text)) return true;
  // Successful calls hand back page content or a "not allowed yet" note, which may say anything.
  if (result?.isError !== true && /^(Title: |Selection from |Navigated tab |step \d|\[|\{)/.test(text)) return false;
  return (
    result?.isError === true || FAILURE_PREFIX.test(text) || text.startsWith(`${name} requires`) || isAccessError(text)
  );
};

export const plainError = (name: string, message: string): string => {
  if (/mcpClient not found|client not (ready|initialized)/i.test(message)) {
    return 'Not ready yet. Reload the page and try again.';
  }
  if (/timeout|timed out/i.test(message)) return 'Request timed out. Please try again.';
  if (isBrowserToolName(name)) {
    return isAccessError(message) ? 'Your AI does not have access to that page yet.' : message;
  }
  if (/server.unavailable/i.test(message)) return 'Your computer connection is unavailable. Check that it is running.';
  if (/not connected|connection/i.test(message)) return 'Connection lost. Please check your computer connection.';
  return message;
};

/* ---------- setup steps (the background dedupes; once per page here) ---------- */

const sentSteps = new Set<string>();

export const onboardingStep = (step: 'first_allow' | 'first_result'): void => {
  if (sentSteps.has(step)) return;
  sentSteps.add(step);
  try {
    chrome.runtime.sendMessage({ type: 'telemetry:onboarding', step })?.catch(() => {});
  } catch {
    // extension context invalidated (reload/update)
  }
};

/** `site` adds the "Only this site" choice; the background checks it. */
export const requestAccess = (site?: string): void => {
  try {
    chrome.runtime.sendMessage({ type: 'browser-bridge:request-access', site })?.catch(() => {});
  } catch {
    // extension context invalidated (reload/update)
  }
};

/* ---------- DOM ---------- */

/** Friendly header for a browser_* card. Safe to call on every render pass. */
export const decorateBrowserCard = (card: HTMLElement, name: string): void => {
  if (!isBrowserToolName(name)) return;
  const header = card.querySelector('.function-name');
  if (!header) return;
  card.classList.add('browser-tool');

  let title = card.querySelector('.browser-title');
  if (!title) {
    title = document.createElement('span');
    title.className = 'browser-title';
    header.querySelector('.function-name-left')?.prepend(title);

    const details = document.createElement('span');
    details.textContent = 'Details';
    header.querySelector('.expand-button')?.prepend(details);

    const rawName = document.createElement('div');
    rawName.className = 'browser-raw-name';
    card.querySelector('.expandable-content')?.prepend(rawName);
  }
  const text = describeBrowserCall(name, {}, location.href).title;
  if (title.textContent !== text) title.textContent = text;
  const rawName = card.querySelector('.browser-raw-name');
  if (rawName) rawName.textContent = name;
};

/** The "what exactly will happen" lines, plus the tab's name once the background tells us. */
export const addBrowserSummary = (
  card: HTMLElement,
  name: string,
  params: Record<string, unknown>,
): { element: HTMLElement; shownLabels: () => Record<string, string> | undefined } => {
  const summary = document.createElement('div');
  summary.className = 'browser-summary';
  let tab: TabInfo | undefined;
  let shown: Record<string, string> | undefined;
  const fill = () => {
    if (name === 'browser_interact_tab') shown = expectedLabels(params, labelLookup(params.tabId));
    summary.replaceChildren(
      ...describeBrowserCall(name, params, location.href, tab, labelLookup(params.tabId)).lines.map(line => {
        const el = document.createElement('div');
        el.textContent = line;
        return el;
      }),
    );
  };
  fill();
  card.insertBefore(summary, card.querySelector('.expandable-content'));
  // A later snapshot renumbers the elements, so cards already on screen must be redrawn.
  if (name === 'browser_interact_tab') summaryRefreshers.add(() => summary.isConnected && (fill(), true));

  if (params.tabId != null) {
    try {
      chrome.runtime.sendMessage({ type: 'browser-bridge:list-tabs' }, resp => {
        if (chrome.runtime.lastError) return;
        tab = resp?.tabs?.find((t: any) => t.tabId === Number(params.tabId));
        if (tab) fill();
      });
    } catch {
      // extension context invalidated (reload/update)
    }
  }
  return { element: summary, shownLabels: () => shown };
};
