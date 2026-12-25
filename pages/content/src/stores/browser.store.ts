/** Browser access, browser-bridge settings and the few facts the Home view needs. Call watchBrowser() once before reading. */
import { create } from 'zustand';
import { browserBridgeStorage } from '@extension/storage';
import type { BrowserBridgeSettings } from '@extension/storage';
import { runnableTools } from '../core/status';
import { eventBus } from '../events/event-bus';
import { useConnectionStore } from './connection.store';

interface BrowserState {
  /** null until the background has answered */
  access: { all: boolean; sites: string[] } | null;
  settings: BrowserBridgeSettings | null;
  computerEverConnected: boolean | null;
  /** A fresh 0.8.0+ install (the background records installedVersion only then). */
  freshInstall: boolean;
  /** Something to tell the user about a working connection (old helper, no tools). */
  notice: string;
  /** Shown after the starter message is put in, until the first tool run. */
  starterTip: boolean;
}

export const useBrowserStore = create<BrowserState>(() => ({
  access: null,
  settings: null,
  computerEverConnected: null,
  freshInstall: false,
  notice: '',
  starterTip: false,
}));

export const hasBrowserAccess = (access: BrowserState['access']): boolean =>
  !!access && (access.all || access.sites.length > 0);

/** The tools that can run right now: see runnableTools. */
export const runnableNow = <T extends { name: string }>(tools: T[]): T[] =>
  runnableTools(tools, {
    browserAccess: hasBrowserAccess(useBrowserStore.getState().access),
    connected: useConnectionStore.getState().status === 'connected',
  });

// Adapters report their own page actions on the tool-execution event too.
const ADAPTER_ACTIONS = new Set(['insertText', 'submitForm', 'attachFile']);

const ACCESS_TIMEOUT = 3000;
const ACCESS_RETRY_GAPS = [0, 500, 1000, 2000, 4000];

let watching = false;

export function watchBrowser(): void {
  if (watching) return;
  watching = true;
  const set = useBrowserStore.setState;

  // The background may be asleep or not answer: time out each try and ask again a few times.
  const askAccess = async (): Promise<boolean> => {
    const r = await Promise.race([
      chrome.runtime.sendMessage({ type: 'browser-bridge:access-state' }).catch(() => undefined),
      new Promise<undefined>(resolve => setTimeout(resolve, ACCESS_TIMEOUT)),
    ]);
    if (r?.success) set({ access: { all: !!r.all, sites: r.sites ?? [] } });
    return !!r?.success;
  };
  let asking = false;
  const readAccess = async () => {
    if (asking) return;
    asking = true;
    for (const gap of ACCESS_RETRY_GAPS) {
      await new Promise(r => setTimeout(r, gap));
      if (await askAccess().catch(() => false)) break;
    }
    asking = false;
  };
  void readAccess();
  window.addEventListener('focus', () => void readAccess());
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === 'browser-bridge:access-changed') {
      set({ access: { all: !!message.all, sites: message.sites ?? [] } });
    }
  });

  const readSettings = () => browserBridgeStorage.get().then(settings => set({ settings }));
  void readSettings();
  browserBridgeStorage.subscribe(() => {
    const settings = browserBridgeStorage.getSnapshot();
    if (settings) set({ settings });
  });

  const sawConnected = () => {
    if (useBrowserStore.getState().computerEverConnected === true) return;
    set({ computerEverConnected: true });
    void chrome.storage.local.set({ computerEverConnected: true });
  };
  void chrome.storage.local.get(['computerEverConnected', 'installedVersion']).then(r => {
    set({
      computerEverConnected: useBrowserStore.getState().computerEverConnected || !!r.computerEverConnected,
      freshInstall: !!r.installedVersion,
    });
  });
  if (useConnectionStore.getState().status === 'connected') sawConnected();
  useConnectionStore.subscribe(s => {
    if (s.status === 'connected') sawConnected();
    else if (useBrowserStore.getState().notice) set({ notice: '' });
  });

  eventBus.on('connection:status-changed', data => {
    // Only the background's own "connected" report carries a notice; the store's echo has none.
    if (data.status === 'connected' && 'notice' in data) set({ notice: data.notice ?? '' });
  });
  eventBus.on('tool:execution-completed', ({ execution }) => {
    if (!ADAPTER_ACTIONS.has(execution?.toolName)) set({ starterTip: false });
  });
}
