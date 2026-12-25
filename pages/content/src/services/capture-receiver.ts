/**
 * Receives captures pushed from the background (capture shortcut) and inserts
 * them into the active AI adapter's chat input. If no adapter is active yet the
 * payload is buffered and flushed when one activates.
 */
import { eventBus } from '../events/event-bus';
import type { AdapterPlugin } from '../plugins/plugin-types';
import { useAdapterStore } from '../stores/adapter.store';
import { useBrowserStore, watchBrowser } from '../stores/browser.store';
import { instructionsState } from '../components/sidebar/Instructions/InstructionManager';
import {
  holdAutoInsert,
  insertedSinceLoad,
  isNewChatPath,
  markInserted,
  starterState,
} from '../core/auto-instructions';
import { fitsBeside } from '../core/status';
import { useUIStore } from '../stores/ui.store';
import { inputChips } from './input-chips';
import { telemetry } from '../utils/telemetry';
import { createLogger } from '@extension/shared/lib/logger';

const logger = createLogger('CaptureReceiver');

export interface CapturePayload {
  text: string;
  autoSubmit: boolean;
  /** 'starter' is the first message of a new chat from the welcome page; absent means a page capture. */
  kind?: 'capture' | 'starter';
}

const AUTO_SUBMIT_DELAY = 1500;

let buffered: CapturePayload | null = null;
let flushListenerAttached = false;

/** Handle an incoming capture (from a targeted message or the pending queue). */
export function receiveCapture(payload: CapturePayload): void {
  if (payload.kind === 'starter') {
    void insertStarter(payload.text);
    return;
  }
  const plugin = useAdapterStore.getState().getActiveAdapter()?.plugin;
  if (!plugin?.insertText) {
    buffered = payload;
    attachFlushListener();
    logger.debug('[CaptureReceiver] No active adapter yet, buffering capture');
    return;
  }
  void insertCapture(payload);
}

function attachFlushListener(): void {
  if (flushListenerAttached) return;
  flushListenerAttached = true;
  eventBus.on('adapter:activated', () => {
    if (!buffered) return;
    const plugin = useAdapterStore.getState().getActiveAdapter()?.plugin;
    if (!plugin?.insertText) return;
    const payload = buffered;
    buffered = null;
    void insertCapture(payload);
  });
}

const INSERT_RETRIES = 15;
const INSERT_RETRY_DELAY = 1000;

type InsertOptions = Parameters<NonNullable<AdapterPlugin['insertText']>>[1];

/** On a freshly opened AI tab the site may not have rendered its chat box yet: retry briefly. */
async function insertWithRetry(text: string, options: InsertOptions): Promise<boolean> {
  for (let attempt = 0; attempt < INSERT_RETRIES; attempt++) {
    const plugin = useAdapterStore.getState().getActiveAdapter()?.plugin;
    try {
      if (plugin?.insertText && (await plugin.insertText(text, options)) !== false) return true;
    } catch (err) {
      logger.debug(`[CaptureReceiver] Insert attempt ${attempt + 1} failed:`, err);
    }
    await new Promise(r => setTimeout(r, INSERT_RETRY_DELAY));
  }
  logger.error('[CaptureReceiver] Failed to insert after retries (chat input never appeared?)');
  return false;
}

/**
 * The instructions (unless already in), then the prompt as the user's own visible text, also on
 * sites that show inserts as chips. Never sends.
 */
export async function insertPrompt(prompt: string, instructionsAlreadyIn: boolean): Promise<boolean> {
  const { instructions, hasTools } = instructionsState;
  if (!instructionsAlreadyIn && hasTools && instructions) {
    markInserted(location.pathname); // before the await, so auto-insert cannot add a second copy
    if (await insertWithRetry(instructions, { source: 'instructions' })) telemetry('instructions', { auto: true });
  }
  return insertWithRetry(prompt, { raw: true });
}

const STARTER_WAIT = 15_000;
const STABLE_BOX = 500;
/** How long after the insert a wiped message box is filled again, and how often at most. */
const WIPE_WATCH = 10_000;
const MAX_REINSERTS = 2;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const activePlugin = () => useAdapterStore.getState().getActiveAdapter()?.plugin;
const messageBox = () => activePlugin()?.getChipAnchors?.()?.input ?? null;
// Editors reflow line breaks, so compare without whitespace.
const squash = (text: string) => text.replace(/\s+/g, '');
const boxText = (box: HTMLElement) => squash(box instanceof HTMLTextAreaElement ? box.value : (box.textContent ?? ''));

/** Real clicks in the message area and real key presses: from then on the box is the user's. */
function watchUser(): { acted: () => boolean; stop: () => void } {
  let acted = false;
  const onEvent = (e: Event) => {
    if (!e.isTrusted) return;
    if (e.type !== 'keydown') {
      const anchors = activePlugin()?.getChipAnchors?.();
      const path = e.composedPath();
      const inComposer =
        !anchors ||
        path.includes(anchors.container) ||
        path.some(n => n instanceof Element && n.matches(anchors.submitButtonSelector));
      if (!inComposer) return;
    }
    acted = true;
  };
  // On window, so it runs before the chip listeners on document stop Enter and Send clicks.
  const types = ['pointerdown', 'keydown', 'drop'];
  types.forEach(t => window.addEventListener(t, onEvent, true));
  return { acted: () => acted, stop: () => types.forEach(t => window.removeEventListener(t, onEvent, true)) };
}

/** Sites still building their page swap the message box: wait until the same one has stayed a moment. */
async function waitForStableBox(deadline: number, ready: () => boolean): Promise<void> {
  let box: HTMLElement | null = null;
  let since = 0;
  while (Date.now() < deadline) {
    const current = messageBox();
    if (current !== box) [box, since] = [current, Date.now()];
    const stable = activePlugin()?.getChipAnchors ? !!box && Date.now() - since >= STABLE_BOX : true;
    if (ready() && stable) return;
    await sleep(100);
  }
}

async function insertStarter(prompt: string): Promise<void> {
  watchBrowser();
  holdAutoInsert(60_000);
  const user = watchUser();
  await waitForStableBox(
    Date.now() + STARTER_WAIT,
    () => !!activePlugin()?.insertText && (instructionsState.hasTools || insertedSinceLoad()),
  );
  // Auto-insert may have gone first and been wiped since: look, do not trust the flag alone.
  const box = messageBox();
  const alreadyIn =
    insertedSinceLoad() &&
    (inputChips.has('instructions') || !box || boxText(box).includes(instructionsHead()));
  const inserted = await insertPrompt(prompt, alreadyIn);
  if (!insertedSinceLoad()) holdAutoInsert(0); // went without instructions: let auto-insert add them
  if (!inserted) return user.stop();
  // Where the sidebar has to lie over the page, it would cover Send: get out of the way.
  const ui = useUIStore.getState();
  if (ui.preferences.isPushMode && !ui.sidebar.isMinimized && !fitsBeside(window.innerWidth, ui.sidebar.width)) {
    ui.toggleMinimize('starter');
  }
  useBrowserStore.setState({ starterTip: true });
  await watchStarter(prompt, user.acted);
  user.stop();
}

const instructionsHead = () => squash(instructionsState.instructions).slice(0, 60);

/**
 * Put the starter back if the site wipes it, and drop the "Press Send" tip once the message is sent
 * or the user removed it. Never sends.
 */
async function watchStarter(prompt: string, userActed: () => boolean): Promise<void> {
  const head = squash(prompt).slice(0, 30);
  const expectInstructions = insertedSinceLoad();
  const watchUntil = Date.now() + WIPE_WATCH;
  let reinserts = 0;
  let wipedBefore = false;

  const read = () => {
    const box = messageBox();
    const text = box ? boxText(box) : '';
    const state = {
      newChatPath: isNewChatPath(location.pathname),
      userActed: userActed(),
      box: box && {
        empty: !text,
        hasPrompt: text.includes(head),
        hasInstructions: !!instructionsState.hasTools && text.includes(instructionsHead()),
      },
      instructionsChip: inputChips.has('instructions'),
      expectInstructions,
    };
    return { ...state, verdict: starterState(state) };
  };

  while (useBrowserStore.getState().starterTip || Date.now() < watchUntil) {
    await sleep(500);
    const now = read();
    // The tip goes with the send, or when the user took the prompt out.
    if (now.verdict === 'sent' || (now.verdict === 'user' && now.box && !now.box.hasPrompt)) break;
    // Twice in a row, so a redraw or an insert still in progress is not filled a second time.
    if (now.verdict !== 'wiped' || !wipedBefore) {
      wipedBefore = now.verdict === 'wiped';
      continue;
    }
    wipedBefore = false;
    // Out of time or tries: stop asking the user to send something that is not there.
    if (Date.now() >= watchUntil || reinserts >= MAX_REINSERTS) break;
    await waitForStableBox(watchUntil, () => true);
    const fresh = read();
    if (fresh.verdict !== 'wiped' || !fresh.box) continue;
    reinserts++;
    logger.debug('[CaptureReceiver] The message box was wiped, inserting again');
    const { instructions, hasTools } = instructionsState;
    if (expectInstructions && hasTools && !fresh.instructionsChip && !fresh.box.hasInstructions) {
      await insertWithRetry(instructions, { source: 'instructions' });
    }
    if (!fresh.box.hasPrompt && !userActed()) await insertWithRetry(prompt, { raw: true });
  }
  useBrowserStore.setState({ starterTip: false });
}

async function insertCapture(payload: CapturePayload): Promise<void> {
  if (!(await insertWithRetry(payload.text, { source: 'capture' }))) return;
  logger.debug('[CaptureReceiver] Capture inserted');
  const submit = () => useAdapterStore.getState().getActiveAdapter()?.plugin.submitForm?.();
  if (payload.autoSubmit) {
    setTimeout(() => {
      submit()?.catch(err => logger.error('[CaptureReceiver] Auto-submit failed:', err));
    }, AUTO_SUBMIT_DELAY);
  }
}
