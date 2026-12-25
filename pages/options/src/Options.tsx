import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useStorage } from '@extension/shared';
import {
  AI_PLATFORMS,
  BROWSER_BRIDGE_DEFAULTS,
  browserBridgeStorage,
  normalizeHostname,
  telemetryStorage,
  type BrowserBridgeSettings,
} from '@extension/storage';
import {
  buttonClass,
  Card,
  cautionClass as caution,
  Field,
  inputClass,
  linkClass,
  Page,
  primaryButtonClass,
  RadioGroup,
  SavedTag,
  Toggle,
} from '@src/ui';
import { removeAccess, requestDataConsent, requestFullAccess, useAccess, useDataConsent } from '@src/access';
import { originPattern } from '@src/lib';
import { getConnectionStatus, getServerConfig, updateServerConfig, type ConnectionType } from '@src/mcp';

const SUGGESTED = ['mail.google.com', 'outlook.live.com', 'paypal.com'];
const chipClass =
  'flex items-center gap-1.5 rounded-full bg-neutral-200 py-1 pl-3 pr-1.5 text-xs text-neutral-700 dark:bg-neutral-800 dark:text-neutral-200';
const removeClass =
  'flex h-5 w-5 items-center justify-center rounded-full hover:bg-neutral-300 dark:hover:bg-neutral-700';

const useSavedFlash = () => {
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flash = useCallback(() => {
    setSaved(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaved(false), 1500);
  }, []);
  return { saved, flash };
};

const ToggleRow = ({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) => (
  <div className="flex items-start justify-between gap-4">
    <Field label={label} hint={hint} />
    <Toggle label={label} checked={checked} disabled={disabled} onChange={onChange} />
  </div>
);

const StatusDot = ({ state }: { state: boolean | null }) => (
  <span
    className={
      'inline-block h-2 w-2 shrink-0 rounded-full ' +
      (state === null ? 'bg-neutral-400' : state ? 'bg-green-500' : 'bg-amber-500')
    }
  />
);

const OptionsInner = ({ advanced }: { advanced: boolean }) => {
  const settings = useStorage(browserBridgeStorage);
  const telemetrySettings = useStorage(telemetryStorage);
  const { saved, flash } = useSavedFlash();

  const update = useCallback(
    (patch: Partial<BrowserBridgeSettings>) => {
      void browserBridgeStorage.set(s => ({ ...s, ...patch }));
      flash();
    },
    [flash],
  );

  const version = chrome.runtime.getManifest().version;
  const isFirefox = chrome.runtime.getURL('').startsWith('moz-extension');

  /* --- Browser access: all sites, or single sites --- */
  const access = useAccess();
  const dataConsent = useDataConsent();
  const [accessNote, setAccessNote] = useState('');
  const hasAccess = !!access && (access.all || access.sites.length > 0);
  // Never show "the AI can read" without access, whatever is stored.
  const canRead = hasAccess && settings.browserToolsEnabled;

  // Call straight from a click. Granting access turns on reading only.
  const allowAccess = async () => {
    const request = requestFullAccess().catch(() => false);
    setAccessNote('');
    if (await request) update({ browserToolsEnabled: true });
    else setAccessNote('Access was not allowed. You can try again.');
  };

  const revoke = async (origins: string[], nothingLeft: boolean) => {
    setAccessNote('');
    try {
      await removeAccess(origins);
    } catch (e) {
      setAccessNote(`Could not remove access: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (nothingLeft) update({ browserToolsEnabled: false, browserControlEnabled: false });
  };

  const toggleRead = (next: boolean) => {
    if (next && !hasAccess) void allowAccess();
    else update({ browserToolsEnabled: next });
  };

  /* --- Capture shortcut --- */
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => {
    chrome.commands.getAll().then(cmds => setShortcut(cmds.find(c => c.name === 'capture-page')?.shortcut || ''));
  }, []);

  /* --- Denylist --- */
  const [denyInput, setDenyInput] = useState('');
  const block = (host: string) => {
    if (host && !settings.domainDenylist.includes(host)) update({ domainDenylist: [...settings.domainDenylist, host] });
  };
  const addDeny = () => {
    // Accept a pasted address as well as a bare host name.
    const value = denyInput.trim().replace(/^[a-z]+:\/\//i, '');
    block(normalizeHostname(value.split(/[/?#]/)[0]));
    setDenyInput('');
  };

  /* --- Advanced: server --- */
  const advancedRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!advanced || !advancedRef.current) return;
    advancedRef.current.open = true;
    advancedRef.current.scrollIntoView();
  }, [advanced]);
  const [uri, setUri] = useState('');
  const [ctype, setCtype] = useState<ConnectionType>('sse');
  const [connected, setConnected] = useState<boolean | null>(null);
  const [mcpErr, setMcpErr] = useState('');
  const { saved: mcpSaved, flash: mcpFlash } = useSavedFlash();

  useEffect(() => {
    getServerConfig()
      .then(cfg => {
        setUri(cfg.uri);
        setCtype(cfg.connectionType);
      })
      .catch(e => setMcpErr(String(e)));
  }, []);

  useEffect(() => {
    let active = true;
    const poll = () =>
      getConnectionStatus()
        .then(s => active && setConnected(s.isConnected))
        .catch(() => active && setConnected(null));
    poll();
    const iv = setInterval(poll, 5000);
    return () => {
      active = false;
      clearInterval(iv);
    };
  }, []);

  const saveServer = async () => {
    setMcpErr('');
    try {
      await updateServerConfig({ uri: uri.trim(), connectionType: ctype });
      mcpFlash();
    } catch (e) {
      setMcpErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Page title="Settings" aside={<SavedTag show={saved} />}>
      <div className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        <nav className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-neutral-600 dark:text-neutral-300">
          <a className={linkClass} href="#welcome">
            Getting started
          </a>
          <a className={linkClass} href="#computer">
            Connect apps and files on your computer
          </a>
        </nav>
      </div>

      <div className="flex flex-col gap-6">
        {/* 1. Browser help: the browser permission first, then what the AI may do with it */}
        <Card title="Browser help" description="What your AI chat may do in this browser.">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-neutral-200 px-4 py-3 dark:border-neutral-800">
            <div className="flex items-center gap-2.5" role="status">
              <StatusDot state={access === null ? null : hasAccess} />
              <p className="text-sm font-medium">
                {access === null
                  ? 'Checking…'
                  : access.all
                    ? 'Allowed on all sites'
                    : hasAccess
                      ? 'Allowed on some sites'
                      : 'Off. No pages can be read.'}
              </p>
            </div>
            {access?.all ? (
              <button
                type="button"
                className={buttonClass}
                onClick={() => void revoke(['<all_urls>', ...access.sites.map(originPattern)], true)}>
                Remove access
              </button>
            ) : (
              <button type="button" className={primaryButtonClass} onClick={() => void allowAccess()}>
                Allow all sites
              </button>
            )}
          </div>
          {accessNote ? (
            <p role="alert" className={caution}>
              {accessNote}
            </p>
          ) : null}

          {access?.sites.length ? (
            <Field label="Sites you allowed">
              <ul className="flex flex-wrap gap-2">
                {access.sites.map(origin => {
                  const name = origin.replace(/^[^/]*\/\//, '').replace(/\/\*?$/, '');
                  return (
                    <li key={origin} className={chipClass}>
                      {name}
                      <button
                        type="button"
                        aria-label={`Remove access to ${name}`}
                        className={removeClass}
                        onClick={() => void revoke([originPattern(origin)], !access.all && access.sites.length === 1)}>
                        ×
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Field>
          ) : null}

          <ToggleRow label="Your AI can read tabs" checked={canRead} disabled={!access} onChange={toggleRead} />
          <ToggleRow
            label="Your AI can click, type, open and close tabs"
            checked={canRead && settings.browserControlEnabled}
            disabled={!canRead}
            onChange={v => update({ browserControlEnabled: v })}
          />
          <ToggleRow
            label="Ask me every time before it acts"
            hint={
              settings.askBeforeActing === false ? (
                <span className={caution}>
                  Off: your AI can act without you. A web page can contain text that tries to steer your AI.
                </span>
              ) : (
                'Nothing is clicked, typed or closed until you click Allow.'
              )
            }
            checked={settings.askBeforeActing !== false}
            onChange={v => update({ askBeforeActing: v })}
          />
          <ToggleRow
            label="Read without asking"
            hint="Your AI reads tabs and pages without waiting for a click."
            checked={settings.autoRunReads === true}
            onChange={v => update({ autoRunReads: v })}
          />

          <Field label="Blocked sites" hint="Your AI can never read or touch these. Add your bank here too.">
            <div className="flex gap-2">
              <input
                className={inputClass}
                aria-label="Site to block"
                placeholder="yourbank.com"
                value={denyInput}
                onChange={e => setDenyInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDeny();
                  }
                }}
              />
              <button type="button" className={buttonClass} onClick={addDeny}>
                Block
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {SUGGESTED.filter(h => !settings.domainDenylist.includes(h)).map(h => (
                <button key={h} type="button" className={buttonClass + ' !py-1 text-xs'} onClick={() => block(h)}>
                  + {h}
                </button>
              ))}
            </div>
            {settings.domainDenylist.length > 0 ? (
              <ul className="flex flex-wrap gap-2">
                {settings.domainDenylist.map(host => (
                  <li key={host} className={chipClass}>
                    {host}
                    <button
                      type="button"
                      aria-label={`Unblock ${host}`}
                      className={removeClass}
                      onClick={() => update({ domainDenylist: settings.domainDenylist.filter(h => h !== host) })}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </Field>
        </Card>

        {/* 2. Send a page */}
        <Card title="Send a page" description="Send the page you are on to an AI chat with a keyboard shortcut.">
          <Field label="Shortcut">
            <div className="flex items-center gap-3">
              <kbd className="rounded-md border border-neutral-300 bg-neutral-100 px-2.5 py-1 font-mono text-xs text-neutral-700 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200">
                {shortcut === null ? '…' : shortcut || 'Not set'}
              </kbd>
              {isFirefox ? (
                <span className="text-xs text-neutral-500 dark:text-neutral-400">
                  Change it in Add-ons, gear menu, Manage Extension Shortcuts.
                </span>
              ) : (
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}>
                  Change
                </button>
              )}
            </div>
          </Field>

          <Field label="Send to">
            <select
              className={inputClass}
              aria-label="Send to"
              value={settings.defaultAiPlatform}
              onChange={e =>
                update({ defaultAiPlatform: e.target.value as BrowserBridgeSettings['defaultAiPlatform'] })
              }>
              {Object.values(AI_PLATFORMS).map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <RadioGroup
              name="openBehavior"
              value={settings.openBehavior}
              onChange={v => update({ openBehavior: v })}
              options={[
                { value: 'focus-existing', label: 'Use an open tab if there is one' },
                { value: 'always-new-tab', label: 'Always open a new tab' },
              ]}
            />
          </Field>

          <Field label="What to capture">
            <RadioGroup
              name="captureMode"
              value={settings.captureMode}
              onChange={v => update({ captureMode: v })}
              options={[
                { value: 'article', label: 'Main article' },
                { value: 'full_text', label: 'All page text' },
              ]}
            />
          </Field>

          <ToggleRow
            label="Send right away"
            hint={<span className={caution}>Submits the message as soon as it is inserted.</span>}
            checked={settings.autoSubmitCapture}
            onChange={v => update({ autoSubmitCapture: v })}
          />

          <details className="group">
            <summary className="cursor-pointer select-none text-sm font-medium text-neutral-800 dark:text-neutral-200">
              Message template
            </summary>
            <div className="mt-3 flex flex-col gap-2">
              <span className="text-xs text-neutral-500 dark:text-neutral-400">
                Placeholders: <code>{'{title}'}</code> <code>{'{url}'}</code> <code>{'{content}'}</code>
              </span>
              <textarea
                aria-label="Message template"
                className={`${inputClass} min-h-[140px] resize-y font-mono text-xs`}
                value={settings.captureTemplate}
                onChange={e => update({ captureTemplate: e.target.value })}
                spellCheck={false}
              />
              <div>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => update({ captureTemplate: BROWSER_BRIDGE_DEFAULTS.captureTemplate })}>
                  Reset to default
                </button>
              </div>
            </div>
          </details>
        </Card>

        {/* 3. Usage statistics (opt-out) */}
        <Card title="Usage statistics" description="Anonymous counts that show which features and sites are used.">
          <ToggleRow
            label="Share anonymous usage statistics"
            hint="Sends a random install id, the extension version, your browser and OS, which supported AI sites you used and how many times each feature ran. Never sends chat content, page content, URLs, tool names or arguments."
            checked={telemetrySettings.enabled}
            onChange={v => {
              void telemetryStorage.set({ enabled: v });
              flash();
            }}
          />
          {dataConsent === false && telemetrySettings.enabled ? (
            <div className="mt-3 flex items-center justify-between gap-3 rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-800">
              <span className="text-neutral-600 dark:text-neutral-300">
                Firefox has not been given permission to share these statistics, so nothing is sent.
              </span>
              <button type="button" className={primaryButtonClass} onClick={() => void requestDataConsent()}>
                Allow
              </button>
            </div>
          ) : null}
        </Card>

        {/* 4. Advanced: technical words are allowed here */}
        <details
          id="advanced"
          ref={advancedRef}
          className="rounded-xl border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
          <summary className="cursor-pointer select-none rounded-xl px-5 py-3.5 text-sm font-semibold">
            Advanced
          </summary>
          <div className="flex flex-col gap-6 border-t border-neutral-100 p-5 dark:border-neutral-800">
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Where the extension finds your MCP server, usually the local proxy.
            </p>
            <Field label="Server URL">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  className={inputClass}
                  aria-label="Server URL"
                  placeholder="http://localhost:3006/sse"
                  value={uri}
                  onChange={e => setUri(e.target.value)}
                />
                <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-neutral-500 dark:text-neutral-400">
                  <StatusDot state={connected} />
                  {connected === null ? 'Unknown' : connected ? 'Connected' : 'Disconnected'}
                </span>
              </div>
            </Field>
            <Field label="Transport">
              <select
                className={inputClass}
                aria-label="Transport"
                value={ctype}
                onChange={e => setCtype(e.target.value as ConnectionType)}>
                <option value="sse">SSE</option>
                <option value="websocket">WebSocket</option>
                <option value="streamable-http">Streamable HTTP</option>
              </select>
            </Field>
            <div className="flex items-center gap-3">
              <button type="button" className={primaryButtonClass} onClick={saveServer}>
                Save
              </button>
              <SavedTag show={mcpSaved} />
              {mcpErr ? <span className={caution}>{mcpErr}</span> : null}
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">Version {version}</p>
          </div>
        </details>
      </div>
    </Page>
  );
};

const Options = ({ advanced }: { advanced: boolean }) => (
  <Suspense fallback={<div className="min-h-screen bg-neutral-50 dark:bg-neutral-950" />}>
    <OptionsInner advanced={advanced} />
  </Suspense>
);

export default Options;
