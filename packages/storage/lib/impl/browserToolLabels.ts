/** What the built-in browser_* tools do, in plain words, plus which of them act on the browser. */

export const ACT_TOOL_NAMES: ReadonlySet<string> = new Set([
  'browser_open_tab',
  'browser_navigate',
  'browser_focus_tab',
  'browser_close_tab',
  'browser_interact_tab',
]);

export const isBrowserToolName = (name: string): boolean => name.startsWith('browser_');
/** Unknown browser_* names count as acting, so a new tool asks until it is listed here. */
export const isActTool = (name: string): boolean =>
  ACT_TOOL_NAMES.has(name) || (isBrowserToolName(name) && !(name in READ_LABELS));

const READ_LABELS: Record<string, string> = {
  browser_list_tabs: 'See your open tabs',
  browser_read_tab: 'Read a tab',
  browser_snapshot_tab: 'Look at the buttons and fields in a tab',
  browser_get_selection: 'Read the text you selected',
  browser_wait: 'Wait for a page to load',
};
const ACT_LABELS: Record<string, string> = {
  browser_open_tab: 'Open a tab',
  browser_navigate: 'Go to a page',
  browser_focus_tab: 'Switch to a tab',
  browser_close_tab: 'Close a tab',
  browser_interact_tab: 'Click or type in a tab',
};

/** Plain label for a browser tool, or undefined for any other tool. */
export const browserToolLabel = (name: string): string | undefined => READ_LABELS[name] ?? ACT_LABELS[name];
