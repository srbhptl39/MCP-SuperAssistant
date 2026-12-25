import { useEffect, useState } from 'react';
import { requestFullAccess, requestSite, useFullAccess } from '@src/access';
import { parseSite } from '@src/lib';
import { buttonClass, cautionClass, Dialog, linkClass, mutedClass, primaryButtonClass } from '@src/ui';

/**
 * Compact permission prompt, opened by the background as a small popup window over the
 * current tab (options/index.html#grant or #grant?site=https://example.com).
 */
const Grant = () => {
  const site = parseSite(new URLSearchParams(location.hash.split('?')[1]).get('site'));
  const all = useFullAccess();
  const one = useFullAccess(site?.pattern);
  const granted = all || (!!site && one);
  const [declined, setDeclined] = useState(false);

  useEffect(() => {
    if (!granted) return undefined;
    const t = setTimeout(() => window.close(), 900);
    return () => clearTimeout(t);
  }, [granted]);

  // The request must be the first thing in the click: Chrome only prompts during a user gesture.
  const ask = (request: Promise<boolean>) => {
    setDeclined(false);
    void request.then(ok => setDeclined(!ok)).catch(() => setDeclined(true));
  };

  return (
    <Dialog title="Let your AI read pages?">
      {granted ? (
        <p role="status" className="text-sm text-green-700 dark:text-green-400">
          Access allowed. You can close this window.
        </p>
      ) : (
        <>
          <p className={mutedClass}>
            Your AI chat can then read pages when it asks and you allow. This does not let it click or type. Your
            browser will ask you to confirm.
          </p>
          {declined ? (
            <p role="alert" className={cautionClass}>
              Access was not allowed. You can try again.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryButtonClass} onClick={() => ask(requestFullAccess())}>
              All sites
            </button>
            {site ? (
              <button
                type="button"
                className={buttonClass + ' max-w-full'}
                title={site.host}
                onClick={() => ask(requestSite(site.pattern))}>
                <span className="truncate">Only {site.host}</span>
              </button>
            ) : null}
          </div>
          <button type="button" className={linkClass + ' self-start text-sm'} onClick={() => window.close()}>
            Not now
          </button>
        </>
      )}
    </Dialog>
  );
};

export default Grant;
