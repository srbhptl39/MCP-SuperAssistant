import { Suspense, useEffect, useRef, useState } from 'react';
import { useStorage } from '@extension/shared';
import { AI_PLATFORMS, browserBridgeStorage, type AiPlatformId } from '@extension/storage';
import { requestFullAccess, useFullAccess } from '@src/access';
import { startChat, trackStep } from '@src/mcp';
import { buttonClass, cautionClass, largeButton, linkClass, mutedClass, Page, primaryButtonClass } from '@src/ui';

const MAIN: AiPlatformId[] = ['gemini', 'chatgpt', 'claude'];
const siteName = (id: AiPlatformId) => AI_PLATFORMS[id]?.label ?? id;
const isFirefox = () => chrome.runtime.getURL('').startsWith('moz-extension');
const TRY = [
  'What tabs do I have open?',
  'Summarize the page I was just reading',
  'Fill in this form, but do not send it',
];
const card = 'rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-900';

/** What happens, drawn in HTML. Decorative: the text above already says it. */
const Illustration = ({ site }: { site: string }) => (
  <div aria-hidden="true" className={card + ' flex select-none flex-col gap-3 text-sm'}>
    <p className="max-w-[85%] self-end rounded-2xl rounded-br-sm bg-neutral-100 px-3.5 py-2 dark:bg-neutral-800">
      What am I working on?
    </p>
    <div className="max-w-[85%] self-start rounded-xl border border-neutral-300 p-3 dark:border-neutral-700">
      <p className="text-xs text-neutral-500 dark:text-neutral-400">{site} wants to:</p>
      <p className="font-medium">See your open tabs</p>
      <div className="mt-2 flex gap-2 text-xs font-medium">
        <span className="rounded-md bg-neutral-900 px-3 py-1 text-white dark:bg-neutral-100 dark:text-neutral-900">
          Allow
        </span>
        <span className="rounded-md border border-neutral-300 px-3 py-1 dark:border-neutral-700">Always allow reading</span>
      </div>
    </div>
    <p className="max-w-[85%] self-start leading-relaxed text-neutral-700 dark:text-neutral-300">
      You are comparing flights to Lisbon and have a half-written email to Sam. Want a summary of either?
    </p>
  </div>
);

const Picker = ({ value, onChange }: { value: AiPlatformId; onChange: (v: AiPlatformId) => void }) => {
  const [more, setMore] = useState(!MAIN.includes(value));
  const rest = (Object.keys(AI_PLATFORMS) as AiPlatformId[]).filter(id => !MAIN.includes(id));
  return (
    <fieldset>
      <legend className="mb-3 text-base font-semibold">Which AI do you use?</legend>
      <div className="flex flex-wrap gap-2">
        {[...MAIN, ...(more ? rest : [])].map(id => (
          <label key={id} className="cursor-pointer">
            <input
              type="radio"
              name="platform"
              className="peer sr-only"
              checked={value === id}
              onChange={() => onChange(id)}
            />
            <span className="block rounded-full border border-neutral-300 bg-white px-4 py-2 text-sm font-medium transition hover:border-neutral-500 peer-checked:border-neutral-900 peer-checked:bg-neutral-900 peer-checked:text-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-neutral-500 dark:border-neutral-700 dark:bg-neutral-900 dark:peer-checked:border-neutral-100 dark:peer-checked:bg-neutral-100 dark:peer-checked:text-neutral-900">
              {siteName(id)}
            </span>
          </label>
        ))}
        {!more ? (
          <button
            type="button"
            aria-expanded={false}
            className={'rounded-full px-4 py-2 text-sm ' + linkClass}
            onClick={() => setMore(true)}>
            More
          </button>
        ) : null}
      </div>
    </fieldset>
  );
};

type View = 'start' | 'done' | 'skipped';

const WelcomeInner = () => {
  const platform = useStorage(browserBridgeStorage).defaultAiPlatform;
  const granted = useFullAccess();
  const [view, setView] = useState<View>('start');
  const [chat, setChat] = useState<'idle' | 'opening' | 'failed'>('idle');
  const [declined, setDeclined] = useState(false);
  const [shortcut, setShortcut] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const site = siteName(platform);
  const url = AI_PLATFORMS[platform]?.newChatUrl;

  useEffect(() => trackStep('welcome_seen'), []);
  useEffect(() => {
    void chrome.commands.getAll().then(c => setShortcut(c.find(x => x.name === 'capture-page')?.shortcut || ''));
  }, []);
  // Move keyboard and screen reader focus to the new screen's heading.
  useEffect(() => {
    if (view !== 'start') heading.current?.focus();
  }, [view]);

  const open = async () => {
    setChat('opening');
    const ok = await startChat(platform);
    setChat(ok ? 'idle' : 'failed');
    if (ok) trackStep('chat_opened');
  };

  const turnOn = () => {
    // First, with nothing awaited before it: the browser only prompts during the click itself.
    const request = requestFullAccess().catch(() => false);
    const asking = !granted;
    if (asking) trackStep('access_asked');
    void request.then(async ok => {
      if (asking) trackStep(ok ? 'access_granted' : 'access_declined');
      if (!ok) {
        setDeclined(true);
        setView('skipped');
        return;
      }
      await browserBridgeStorage.set(s => ({
        ...s,
        browserToolsEnabled: true,
        browserControlEnabled: true,
        askBeforeActing: true,
      }));
      setView('done');
      await open();
    });
  };

  const turnOnLabel = granted ? `Start in ${site}` : 'Turn on browser help';
  const title = {
    start: 'Let your AI chat use your browser',
    done: "You're set",
    skipped: 'No problem. You can still send one page at a time',
  }[view];

  return (
    <Page
      title="Welcome"
      footer={
        <a className={linkClass} href="#computer">
          Connect apps and files on your computer
        </a>
      }>
      <div className="flex flex-col gap-3">
        <h1 ref={heading} tabIndex={-1} className="text-3xl font-semibold tracking-tight outline-none sm:text-4xl">
          {title}
        </h1>
        {view === 'start' ? (
          <p className="text-lg leading-relaxed text-neutral-600 dark:text-neutral-300">
            It can read pages you have open, and click or type for you when you say yes.
          </p>
        ) : null}
      </div>

      {view === 'start' ? (
        <>
          <Illustration site={site} />
          <Picker
            value={platform}
            onChange={v => void browserBridgeStorage.set(s => ({ ...s, defaultAiPlatform: v }))}
          />
          <div className="flex flex-col items-start gap-3">
            <button type="button" className={primaryButtonClass + largeButton + ' w-full sm:w-auto'} onClick={turnOn}>
              {turnOnLabel}
            </button>
            <p className={mutedClass}>
              {granted
                ? 'Browser access is already allowed. You can turn it off any time.'
                : `${isFirefox() ? 'Firefox' : 'Chrome'} will ask you to confirm. You can turn this off any time.`}{' '}
              Pages go only to the AI chat you use, when it asks and you allow.
            </p>
            {!granted ? (
              <button type="button" className={linkClass + ' text-sm'} onClick={() => setView('skipped')}>
                Not now: use it one page at a time
              </button>
            ) : null}
          </div>
        </>
      ) : null}

      {view === 'done' ? (
        <>
          <div aria-live="polite">
            {chat === 'failed' ? (
              <p className={cautionClass + ' !text-sm'}>
                We could not start the chat for you.{' '}
                <a className={linkClass} href={url} target="_blank" rel="noreferrer">
                  Open {site} yourself
                </a>{' '}
                and ask one of the questions below.
              </p>
            ) : (
              <p className={mutedClass}>
                {site} opens in a new tab with a first message ready. Press <strong>Send</strong>, then click{' '}
                <strong>Allow</strong> on the card that appears in the chat.
              </p>
            )}
          </div>
          <button
            type="button"
            className={primaryButtonClass + largeButton + ' self-start'}
            disabled={chat === 'opening'}
            onClick={() => void open()}>
            {chat === 'opening' ? 'Opening…' : `Open ${site} again`}
          </button>
          <section className={card}>
            <h2 className="mb-3 text-base font-semibold">Three things to try</h2>
            <ul className="flex flex-col gap-2 text-sm">
              {TRY.map(t => (
                <li key={t} className="rounded-lg bg-neutral-100 px-3.5 py-2 dark:bg-neutral-800">
                  {t}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      {view === 'skipped' ? (
        <>
          <div className={card + ' flex flex-col gap-2'}>
            <p className="text-base leading-relaxed">
              On any page, click the MCP SuperAssistant icon in your toolbar
              {shortcut ? (
                <>
                  {' '}
                  or press{' '}
                  <kbd className="rounded border border-neutral-300 px-1.5 font-mono text-sm dark:border-neutral-700">
                    {shortcut}
                  </kbd>
                </>
              ) : null}
              . That page is sent to {site}, and nothing else is read.
            </p>
            <p className={mutedClass}>
              Do not see the icon? Open the {isFirefox() ? 'extensions' : 'puzzle piece'} menu in the toolbar and pin
              it.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <a className={primaryButtonClass + largeButton} href={url} target="_blank" rel="noreferrer">
              Open {site}
            </a>
            <button type="button" className={buttonClass + largeButton} onClick={turnOn}>
              {turnOnLabel}
            </button>
          </div>
          <p className={mutedClass}>
            {declined ? 'Changed your mind? ' : ''}
            With browser help on, your AI can read pages when it asks and you allow.{' '}
            {isFirefox() ? 'Firefox' : 'Chrome'} will ask you to confirm.
          </p>
        </>
      ) : null}
    </Page>
  );
};

/** First-run page (options/index.html#welcome), opened once after install. */
const Welcome = () => (
  <Suspense fallback={null}>
    <WelcomeInner />
  </Suspense>
);

export default Welcome;
