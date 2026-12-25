import { useEffect } from 'react';
import { requestDataConsent, useDataConsent } from '@src/access';
import { buttonClass, Dialog, mutedClass, primaryButtonClass } from '@src/ui';

/** Small window (options/index.html#consent) asking Firefox users to allow anonymous usage statistics. */
const Consent = () => {
  const granted = useDataConsent();

  useEffect(() => {
    if (!granted) return undefined;
    const t = setTimeout(() => window.close(), 900);
    return () => clearTimeout(t);
  }, [granted]);

  const notNow = () => {
    void chrome.storage.local.set({ consentPromptDismissed: true });
    window.close();
  };

  return (
    <Dialog title="Share anonymous usage statistics?">
      {granted ? (
        <p className="text-sm text-green-700 dark:text-green-400">Thanks! You can change this any time in Settings.</p>
      ) : (
        <>
          <p className={mutedClass}>
            Counts like how many people use each feature and site help us fix what breaks. We never collect chats, page
            content, URLs or tool details. Firefox will ask you to confirm.
          </p>
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass} onClick={notNow}>
              Not now
            </button>
            <button type="button" className={primaryButtonClass} onClick={() => void requestDataConsent()}>
              Allow
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
};

export default Consent;
