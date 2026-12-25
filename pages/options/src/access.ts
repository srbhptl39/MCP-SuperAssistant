import { useEffect, useState } from 'react';

const ALL_URLS: chrome.permissions.Permissions = { origins: ['<all_urls>'] };

const onPermissionChange = (sync: () => void) => {
  sync();
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  return () => {
    chrome.permissions.onAdded.removeListener(sync);
    chrome.permissions.onRemoved.removeListener(sync);
  };
};

/** Live grant state for one origin pattern (default all sites); null until the first check returns. */
export const useFullAccess = (pattern = '<all_urls>') => {
  const [granted, setGranted] = useState<boolean | null>(null);
  useEffect(
    () => onPermissionChange(() => void chrome.permissions.contains({ origins: [pattern] }).then(setGranted)),
    [pattern],
  );
  return granted;
};

/** Live "any access at all": all sites, or single sites the user allowed. null until known. */
export const useAccess = () => {
  const [access, setAccess] = useState<{ all: boolean; sites: string[] } | null>(null);
  useEffect(
    () =>
      onPermissionChange(() => {
        // Only the background knows which origins the user added beyond the manifest's own.
        const sites = chrome.runtime
          .sendMessage({ type: 'browser-bridge:access-state' })
          .then((r?: { sites?: string[] }) => r?.sites ?? [])
          .catch((): string[] => []);
        void Promise.all([chrome.permissions.contains(ALL_URLS), sites]).then(([all, list]) =>
          setAccess({ all, sites: list }),
        );
      }),
    [],
  );
  return access;
};

// Must run inside a click handler: Chrome only shows its prompt during a user gesture.
export const requestFullAccess = () => chrome.permissions.request(ALL_URLS);
export const requestSite = (pattern: string) => chrome.permissions.request({ origins: [pattern] });
export const removeAccess = (origins: string[]) => chrome.permissions.remove({ origins });

// Firefox 140+ asks for data collection consent separately from the Settings toggle, and does not
// ask people who updated from an older version. null = this browser has no such consent.
type DataPerms = chrome.permissions.Permissions & { data_collection?: string[] };
const DATA: DataPerms = { data_collection: ['technicalAndInteraction'] };

export const useDataConsent = () => {
  const [granted, setGranted] = useState<boolean | null>(null);
  useEffect(
    () =>
      onPermissionChange(
        () =>
          void chrome.permissions
            .getAll()
            .then(p => {
              const dc = (p as DataPerms).data_collection;
              setGranted(dc ? dc.includes('technicalAndInteraction') : null);
            })
            .catch(() => setGranted(null)),
      ),
    [],
  );
  return granted;
};

// Must run inside a click handler.
export const requestDataConsent = () => chrome.permissions.request(DATA as chrome.permissions.Permissions);
