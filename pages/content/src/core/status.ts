/** Pure logic behind the sidebar Home view: overall status, which tools can run now, which tabs can be read. */

export interface StatusInput {
  /** Read tools are on and some site access is granted. */
  browserUsable: boolean;
  computerConnected: boolean;
  /** The computer connection has worked at least once on this install. */
  computerEverConnected: boolean;
  reconnecting: boolean;
  /** Site access or settings not known yet. */
  checking?: boolean;
}

export interface OverallStatus {
  tone: 'green' | 'amber' | 'red' | 'neutral';
  label: string;
}

/** Red only when a computer connection that used to work is down and nothing else works. */
export function overallStatus(s: StatusInput): OverallStatus {
  if (s.browserUsable || s.computerConnected) return { tone: 'green', label: 'Ready' };
  if (s.checking) return { tone: 'neutral', label: 'Checking…' };
  if (s.computerEverConnected) {
    return s.reconnecting
      ? { tone: 'amber', label: 'Reconnecting' }
      : { tone: 'red', label: 'Computer disconnected' };
  }
  return { tone: 'neutral', label: 'Turn on browser help to start' };
}

/** Below this much width left for the chat, the sidebar lies over the page instead of pushing it. */
const MIN_CHAT_WIDTH = 580;
export const fitsBeside = (windowWidth: number, sidebarWidth: number): boolean =>
  // The minimized rail is small enough to always make room for.
  sidebarWidth <= 56 || windowWidth - sidebarWidth >= MIN_CHAT_WIDTH;

export const STATUS_DOT: Record<OverallStatus['tone'], string> = {
  green: 'bg-emerald-500',
  amber: 'bg-amber-500',
  red: 'bg-rose-500',
  neutral: 'bg-slate-400',
};

export function browserSubtitle(s: {
  browserToolsEnabled: boolean;
  browserControlEnabled: boolean;
  askBeforeActing?: boolean;
}): string {
  if (!s.browserToolsEnabled) return 'Off';
  if (!s.browserControlEnabled) return 'Reads tabs only';
  return s.askBeforeActing === false ? 'Reads tabs, acts without asking' : 'Reads tabs, asks to act';
}

/** Browser tools need site access; every other tool needs the computer connection. */
export function runnableTools<T extends { name: string }>(
  tools: T[],
  s: { browserAccess: boolean; connected: boolean },
): T[] {
  return tools.filter(t => (t.name.startsWith('browser_') ? s.browserAccess : s.connected));
}

/** Whether a tab's URL is covered by <all_urls> or one of these Chrome match patterns. */
export function canReadUrl(url: string, all: boolean, patterns: string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (all) return true;
  return patterns.some(p => {
    if (p === '<all_urls>') return true;
    const m = /^(\*|https?):\/\/([^/]+)\//.exec(p);
    if (!m) return false;
    const [, scheme, host] = m;
    if (scheme !== '*' && `${scheme}:` !== u.protocol) return false;
    if (host === '*') return true;
    if (host.startsWith('*.')) return u.hostname === host.slice(2) || u.hostname.endsWith(host.slice(1));
    // URL.hostname has no port, and neither may a match pattern.
    return u.hostname === host;
  });
}
