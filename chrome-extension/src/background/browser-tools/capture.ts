/**
 * Capture shortcut flow: `capture-page` command → extract the active tab's
 * readable content → route it to the user's default AI platform tab (focus an
 * existing one or open a new one) → deliver via targeted message or a pending
 * queue that the content script drains once it's ready.
 */
import { AI_PLATFORMS, browserBridgeStorage, platformForUrl, type AiPlatformId } from '@extension/storage';
import { createLogger } from '@extension/shared/lib/logger';
import { extractReadableContent } from './extractor';
import { telemetry } from '../../../utils/telemetry';
import { isSignInPath, originPattern, OPTIONAL_CHAT_ORIGINS, syncGithubScript } from '../../../utils/site-access';

const logger = createLogger('CaptureFlow');

const CAPTURE_MAX_CHARS = 20000;
// Long enough to get through a sign-in on the way to the chat.
const PENDING_TTL = 5 * 60_000;

export interface ChatPayload {
  text: string;
  autoSubmit: boolean;
  /** 'capture' = a page sent by the user, 'starter' = the first message from the welcome page. */
  kind: 'capture' | 'starter';
}

// In session storage: the worker can be stopped while the chat tab is still loading.
const pendingKey = (tabId: number) => `pending:${tabId}`;
type Pending = ChatPayload & { ts: number; platform: AiPlatformId };
export const queueForTab = (tabId: number, platform: AiPlatformId, payload: ChatPayload) =>
  chrome.storage.session.set({ [pendingKey(tabId)]: { ...payload, platform, ts: Date.now() } });

/** The chat itself, not a sign-in page or another host on the way to it. */
function isChatPage(url: string | undefined, platform: AiPlatformId): boolean {
  const def = AI_PLATFORMS[platform];
  try {
    const { hostname, pathname } = new URL(url ?? '');
    // newChatUrl too: Copilot lives on github.com, which is not in its hostPatterns.
    const own = [...def.hostPatterns, new URL(def.newChatUrl).hostname];
    return own.some(h => hostname === h || hostname.endsWith(`.${h}`)) && !isSignInPath(pathname);
  } catch {
    return false;
  }
}

/** Register the command and toolbar icon listeners. Call once at background startup. */
export function initCaptureFlow(): void {
  chrome.commands.onCommand.addListener(command => {
    if (command !== 'capture-page') return;
    handleCapture().catch(err => logger.error('[CaptureFlow] capture failed:', err));
  });
  chrome.action.onClicked.addListener(tab => {
    handleIconClick(tab).catch(err => logger.error('[CaptureFlow] icon click failed:', err));
  });
}

/**
 * Handle a `browser-bridge:content-ready` message from a content script.
 * Delivers any queued payload for that tab, then drops it.
 */
export function handleContentReady(
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: { pending?: ChatPayload }) => void,
): void {
  const tabId = sender.tab?.id;
  (async () => {
    if (tabId == null) return sendResponse({});
    const key = pendingKey(tabId);
    const stored = (await chrome.storage.session.get<Record<string, Pending>>(key))[key];
    if (!stored) return sendResponse({});
    const { ts, platform, ...payload } = stored;
    const expired = Date.now() - ts >= PENDING_TTL;
    // Not the chat yet: keep it for the next page load in this tab.
    if (!expired && !isChatPage(sender.url, platform)) return sendResponse({});
    await chrome.storage.session.remove(key);
    sendResponse(expired ? {} : { pending: payload });
  })().catch(err => {
    logger.error('[CaptureFlow] content-ready failed:', err);
    sendResponse({});
  });
}

/** A chat page the sidebar runs on (capturing it into itself makes no sense). */
export function isAiSite(url: string): boolean {
  if (platformForUrl(url)) return true;
  try {
    const { hostname, pathname } = new URL(url);
    const host = hostname.replace(/^www\./, '');
    if (host === 'github.com') return pathname.startsWith('/copilot');
    if (host === 'x.com' || host === 'twitter.com') return pathname.startsWith('/i/grok');
    return host === 'kagi.com' && pathname.startsWith('/assistant');
  } catch {
    return false;
  }
}

/** Toolbar icon: show the sidebar on a chat site, send any other web page, explain on browser pages. */
async function handleIconClick(tab: chrome.tabs.Tab): Promise<void> {
  const welcome = () => chrome.tabs.create({ url: chrome.runtime.getURL('options/index.html#welcome') });
  if (!originPattern(tab.url)) return void (await welcome());
  if (!isAiSite(tab.url!)) return handleCapture(tab);
  if (new URL(tab.url!).hostname === 'github.com') return openCopilot(tab.id!);
  try {
    await chrome.tabs.sendMessage(tab.id!, { type: 'sidebar:show' });
  } catch {
    await welcome(); // no content script in this tab (it was open before the install)
  }
}

/** GitHub access is asked for on the first click on Copilot. */
async function openCopilot(tabId: number): Promise<void> {
  // Must run before any await, or the browser no longer counts it as the user's click.
  // Already granted: resolves true with no prompt.
  if (!(await chrome.permissions.request({ origins: OPTIONAL_CHAT_ORIGINS }))) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'sidebar:show' });
  } catch {
    await syncGithubScript();
    await chrome.tabs.reload(tabId); // loads the sidebar into this tab
  }
}

async function handleCapture(clicked?: chrome.tabs.Tab): Promise<void> {
  const settings = await browserBridgeStorage.get();
  const tab = clicked ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !originPattern(tab.url)) return;
  // Don't capture an AI chat tab into itself.
  if (isAiSite(tab.url!)) return;

  let data;
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractReadableContent,
      args: [settings.captureMode, CAPTURE_MAX_CHARS, true],
    });
    data = injection?.result;
  } catch (err) {
    logger.error('[CaptureFlow] extraction failed:', err);
    return;
  }
  if (!data) return;

  // Function replacers avoid `$`-sequence interpretation in the page content.
  const text = settings.captureTemplate
    .replace(/{title}/g, () => data.title)
    .replace(/{url}/g, () => data.url)
    .replace(/{content}/g, () => data.content);

  await routeToTarget(text, settings.autoSubmitCapture, settings.defaultAiPlatform, settings.openBehavior);
  void telemetry.record('capture', settings.defaultAiPlatform);
}

async function routeToTarget(
  text: string,
  autoSubmit: boolean,
  platformId: keyof typeof AI_PLATFORMS,
  openBehavior: 'focus-existing' | 'always-new-tab',
): Promise<void> {
  const platform = AI_PLATFORMS[platformId];
  const payload: ChatPayload = { text, autoSubmit, kind: 'capture' };
  const matchesPlatform = (url?: string): boolean => {
    if (!url) return false;
    try {
      const host = new URL(url).hostname.toLowerCase();
      return platform.hostPatterns.some(p => host === p || host.endsWith(`.${p}`));
    } catch {
      return false;
    }
  };

  if (openBehavior === 'focus-existing') {
    const all = await chrome.tabs.query({});
    const matches = all.filter(t => matchesPlatform(t.url));
    if (matches.length) {
      const target = matches.slice().sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
      if (target.id != null) {
        await chrome.tabs.update(target.id, { active: true });
        if (target.windowId != null) await chrome.windows.update(target.windowId, { focused: true });
        try {
          await chrome.tabs.sendMessage(target.id, {
            type: 'browser-bridge:insert-capture',
            payload,
          });
        } catch {
          // Content script not ready yet — queue for its content-ready ping.
          await queueForTab(target.id, platformId, payload);
        }
        return;
      }
    }
  }

  const created = await chrome.tabs.create({ url: platform.newChatUrl });
  if (created.id != null) await queueForTab(created.id, platformId, payload);
}
