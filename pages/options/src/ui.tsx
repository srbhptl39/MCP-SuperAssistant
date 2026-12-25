import { useEffect, useState, type ReactNode } from 'react';

export const inputClass =
  'w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 outline-none transition ' +
  'focus:border-neutral-500 focus:ring-2 focus:ring-neutral-200 ' +
  'dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100 dark:focus:border-neutral-500 dark:focus:ring-neutral-700';

export const buttonClass =
  'inline-flex items-center justify-center rounded-md border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium ' +
  'text-neutral-800 transition hover:bg-neutral-50 ' +
  'disabled:cursor-not-allowed disabled:opacity-50 ' +
  'dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700';

export const Card = ({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) => (
  <section className="rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
    <div className="border-b border-neutral-100 px-5 py-3.5 dark:border-neutral-800">
      <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">{title}</h2>
      {description ? <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">{description}</p> : null}
    </div>
    <div className="flex flex-col gap-6 p-5">{children}</div>
  </section>
);

export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children?: ReactNode }) => (
  <div className="flex flex-1 flex-col gap-2">
    <div className="flex flex-col gap-0.5">
      <span className="text-sm font-medium text-neutral-800 dark:text-neutral-200">{label}</span>
      {hint ? <span className="text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">{hint}</span> : null}
    </div>
    {children}
  </div>
);

export const Toggle = ({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={
      'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:cursor-not-allowed disabled:opacity-50 ' +
      (checked ? 'bg-neutral-900 dark:bg-neutral-100' : 'bg-neutral-300 dark:bg-neutral-700')
    }>
    <span
      className={
        'inline-block h-5 w-5 transform rounded-full bg-white shadow transition dark:bg-neutral-900 ' +
        (checked ? 'translate-x-5' : 'translate-x-0.5')
      }
    />
  </button>
);

export interface RadioOption<T extends string> {
  value: T;
  label: string;
}

export const RadioGroup = <T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: RadioOption<T>[];
  onChange: (v: T) => void;
}) => (
  <div className="flex flex-col gap-2">
    {options.map(opt => (
      <label
        key={opt.value}
        className="flex cursor-pointer items-center gap-2.5 text-sm text-neutral-800 dark:text-neutral-200">
        <input
          type="radio"
          name={name}
          checked={value === opt.value}
          onChange={() => onChange(opt.value)}
          className="h-4 w-4 accent-neutral-900 dark:accent-neutral-100"
        />
        {opt.label}
      </label>
    ))}
  </div>
);

export const SavedTag = ({ show }: { show: boolean }) => (
  <span
    aria-live="polite"
    className={
      'text-xs font-medium text-green-600 transition-opacity duration-300 dark:text-green-400 ' +
      (show ? 'opacity-100' : 'opacity-0')
    }>
    Saved
  </span>
);

export const primaryButtonClass =
  'inline-flex items-center justify-center rounded-md border border-neutral-900 bg-neutral-900 px-3 py-1.5 text-sm font-medium ' +
  'text-white transition hover:bg-neutral-700 ' +
  'disabled:cursor-not-allowed disabled:opacity-50 ' +
  'dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300';

export const mutedClass = 'text-sm leading-relaxed text-neutral-600 dark:text-neutral-300';
export const cautionClass = 'text-xs leading-relaxed text-amber-700 dark:text-amber-500';
export const linkClass = 'underline underline-offset-2 hover:text-neutral-900 dark:hover:text-neutral-100';
export const largeButton = ' !px-6 !py-3 !text-base';

const screen = 'min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100';
const Logo = () => <img src="/icon-34.png" alt="" className="h-8 w-8" />;

const useTitle = (title: string) =>
  useEffect(() => {
    document.title = title;
  }, [title]);

/** Full-page shell shared by Settings, Welcome and the computer setup. */
export const Page = ({
  title,
  aside,
  footer,
  children,
}: {
  title: string;
  aside?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) => {
  useTitle(`${title} - MCP SuperAssistant`);
  return (
    <div className={screen}>
      <div className="mx-auto flex max-w-2xl flex-col gap-8 px-5 py-8 sm:py-12">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Logo />
            <span className="text-sm font-semibold">MCP SuperAssistant</span>
          </div>
          {aside}
        </header>
        <main className="flex flex-col gap-8">{children}</main>
        <footer className="flex flex-col items-center gap-3 border-t border-neutral-200 pt-6 text-center text-sm text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
          {footer}
          <p className="text-xs">
            Stuck? See the{' '}
            <a className={linkClass} href="https://mcpsuperassistant.ai" target="_blank" rel="noreferrer">
              guide and videos
            </a>{' '}
            or{' '}
            <a
              className={linkClass}
              href="https://github.com/srbhptl39/MCP-SuperAssistant/issues"
              target="_blank"
              rel="noreferrer">
              ask on GitHub
            </a>
            .
          </p>
        </footer>
      </div>
    </div>
  );
};

/** Shell for the small popup windows (#grant, #consent). */
export const Dialog = ({ title, children }: { title: string; children: ReactNode }) => {
  useTitle(title);
  return (
    <div className={screen + ' flex items-center justify-center p-5'}>
      <main className="flex w-full max-w-sm flex-col gap-3">
        <div className="flex items-center gap-3">
          <Logo />
          <h1 className="text-base font-semibold">{title}</h1>
        </div>
        {children}
      </main>
    </div>
  );
};

export const CopyBox = ({ text }: { text: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col items-end gap-2 rounded-lg bg-neutral-100 p-3 dark:bg-neutral-800">
      <pre className="w-full whitespace-pre-wrap break-words font-mono text-xs leading-relaxed">{text}</pre>
      <button
        type="button"
        className={buttonClass + ' !px-3 !py-1 text-xs'}
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }>
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
};
