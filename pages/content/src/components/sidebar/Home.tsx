import type React from 'react';
import { browserBridgeStorage, browserToolLabel } from '@extension/storage';
import { useConnectionStatus } from '@src/hooks';
import { useCurrentAdapter } from '@src/hooks/useAdapter';
import { useToolStore } from '@src/stores';
import { useBrowserStore, hasBrowserAccess } from '@src/stores/browser.store';
import { browserSubtitle, overallStatus, STATUS_DOT } from '@src/core/status';
import type { OverallStatus } from '@src/core/status';
import { insertedThisVisit } from '@src/core/auto-instructions';
import { insertPrompt } from '@src/services/capture-receiver';
import { cn } from '@src/lib/utils';
import { ToggleWithoutLabel } from './ui';

/** The one status shown on Home and on the minimized rail. */
export function useOverallStatus(): OverallStatus {
  const access = useBrowserStore(s => s.access);
  const settings = useBrowserStore(s => s.settings);
  const computerEverConnected = useBrowserStore(s => s.computerEverConnected);
  const { isConnected, isReconnecting } = useConnectionStatus();
  return overallStatus({
    browserUsable: !!settings?.browserToolsEnabled && hasBrowserAccess(access),
    computerConnected: isConnected,
    computerEverConnected: !!computerEverConnected,
    reconnecting: isReconnecting,
    checking: !access || !settings,
  });
}

const send = (message: { type: string; hash?: string }) => void chrome.runtime.sendMessage(message).catch(() => {});

const BROWSER_PROMPTS = [
  ['Summarize a tab', 'Write the browser_list_tabs block from the notes below. I will run it and paste the result. Then ask me which tab to summarize.'],
  ['Compare my open tabs', 'Write the browser_list_tabs block from the notes below. I will run it and paste the result. Then compare the tabs about the same thing, and ask me if it is unclear which.'],
];
const FORM_PROMPT = [
  'Fill in a form for me',
  'Write the browser_list_tabs block from the notes below. I will run it and paste the result. Then help me fill in the form in one of those tabs: ask me for any details you need, and do not send it without asking.',
];
const COMPUTER_PROMPT = ['List my files', 'List my files and tell me what you see.'];

const buttonClass =
  'shrink-0 rounded-md px-2.5 py-1 text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50';
const chipClass =
  'rounded-full border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50';

const Row = ({ title, detail, children }: { title: string; detail: string; children?: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-3 py-2.5">
    <div className="min-w-0">
      <div className="text-sm font-medium text-slate-800 dark:text-slate-100">{title}</div>
      <div className="text-xs text-slate-500 dark:text-slate-400 break-words">{detail}</div>
    </div>
    {children}
  </div>
);

const Home = ({ onReconnect }: { onReconnect: () => void }) => {
  const status = useOverallStatus();
  const access = useBrowserStore(s => s.access);
  const settings = useBrowserStore(s => s.settings);
  const computerEverConnected = useBrowserStore(s => s.computerEverConnected);
  const freshInstall = useBrowserStore(s => s.freshInstall);
  const notice = useBrowserStore(s => s.notice);
  const { isConnected, isReconnecting, error } = useConnectionStatus();
  const computerToolCount = useToolStore(s => s.availableTools.filter(t => !browserToolLabel(t.name)).length);
  const { isReady } = useCurrentAdapter();

  const hasAccess = hasBrowserAccess(access);
  const browserUsable = hasAccess && !!settings?.browserToolsEnabled;
  const prompts = browserUsable
    ? [...BROWSER_PROMPTS, ...(settings?.browserControlEnabled ? [FORM_PROMPT] : [])]
    : isConnected
      ? [COMPUTER_PROMPT]
      : [];

  const computerDetail = isConnected
    ? `Connected, ${computerToolCount} ${computerToolCount === 1 ? 'tool' : 'tools'}`
    : !computerEverConnected
      ? 'Not connected'
      : isReconnecting
        ? 'Reconnecting…'
        : error || 'The connection to your computer stopped.';

  return (
    <div>
      <div className="flex items-center gap-2 py-1" role="status">
        <span className={cn('w-2.5 h-2.5 rounded-full shrink-0', STATUS_DOT[status.tone])} />
        <span className="text-base font-semibold text-slate-800 dark:text-slate-100">{status.label}</span>
      </div>

      <div className="divide-y divide-slate-200 dark:divide-slate-800">
        <Row
          title="Browser"
          detail={
            !access || !settings ? 'Checking…' : hasAccess ? browserSubtitle(settings) : 'Let your AI read your tabs'
          }>
          {access && settings && !hasAccess && (
            <button
              type="button"
              className={buttonClass}
              // A new install gets the guided page; everyone else the one-click access window.
              onClick={() =>
                send({
                  type: freshInstall && !computerEverConnected ? 'open-welcome' : 'browser-bridge:request-access',
                })
              }>
              Turn on
            </button>
          )}
          {settings && hasAccess && (
            <ToggleWithoutLabel
              label="Browser help"
              checked={settings.browserToolsEnabled}
              onChange={checked => void browserBridgeStorage.set(s => ({ ...s, browserToolsEnabled: checked }))}
            />
          )}
        </Row>

        <Row title="Computer" detail={computerDetail}>
          {!isConnected && !computerEverConnected && (
            <button type="button" className={buttonClass} onClick={() => send({ type: 'open-options', hash: '#computer' })}>
              Connect
            </button>
          )}
          {!isConnected && computerEverConnected && (
            <button type="button" className={buttonClass} disabled={isReconnecting} onClick={onReconnect}>
              Reconnect
            </button>
          )}
        </Row>
      </div>

      {isConnected && notice && (
        <p className="mt-2 rounded-md border border-slate-200 dark:border-slate-700 p-2.5 text-xs text-slate-600 dark:text-slate-300">
          {notice}
        </p>
      )}

      {prompts.length > 0 && (
        <div className="mt-3">
          <div className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">Try</div>
          <div className="flex flex-wrap gap-1.5">
            {prompts.map(([label, prompt]) => (
              <button
                key={label}
                type="button"
                className={chipClass}
                disabled={!isReady}
                onClick={() => void insertPrompt(prompt, insertedThisVisit(location.pathname))}>
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default Home;
