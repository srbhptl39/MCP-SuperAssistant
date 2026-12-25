import { serial } from './telemetry-core';

// Which sites the user let the extension into. Without the `tabs` permission this also decides which tabs have a url.

/** The permission pattern for one page's own origin (ports are not part of match patterns), or null if not a web page. */
export function originPattern(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? '');
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.protocol}//${u.hostname}/*` : null;
  } catch {
    return null;
  }
}

export const isSignInPath = (pathname: string) =>
  /\/(log[-_]?in|sign[-_]?in|sign[-_]?up|auth|oauth2?|sso)(?![a-z])/i.test(pathname);

/** `protocol//hostname` if the value is a bare http(s) origin, else null. */
export function siteOrigin(value: unknown): string | null {
  try {
    const u = new URL(String(value));
    const bare = (u.protocol === 'http:' || u.protocol === 'https:') && u.href === `${u.origin}/`;
    return bare ? `${u.protocol}//${u.hostname}` : null;
  } catch {
    return null;
  }
}

const parse = (pattern: string) => /^(\*|https?):\/\/([^/]+)\//.exec(pattern);

/**
 * Granted origins the manifest does not already give us. Wildcard-host entries in the manifest (a dev build's
 * reload script) are ignored, so a real grant is never hidden by them.
 */
export function userOrigins(granted: string[], manifest: string[]): string[] {
  const own = manifest.map(parse).filter(m => m !== null && m[2] !== '*');
  return granted.filter(origin => {
    const g = parse(origin);
    if (!g) return true; // <all_urls>
    return !own.some(m => {
      const [, scheme, host] = m!;
      if (scheme !== '*' && scheme !== g[1]) return false;
      if (!host.startsWith('*.')) return g[2] === host;
      const base = host.slice(2);
      return g[2] === base || g[2].endsWith(`.${base}`);
    });
  });
}

/** Chat sites that are asked for only when wanted. Granting one is for the chat, not for browser help. */
export const OPTIONAL_CHAT_ORIGINS = ['*://*.github.com/*'];

const manifestOrigins = () => {
  const m = chrome.runtime.getManifest();
  return [
    ...(m.host_permissions ?? []),
    ...(m.content_scripts ?? []).flatMap(c => c.matches ?? []),
    ...OPTIONAL_CHAT_ORIGINS,
  ];
};

export const userGranted = (origins: string[] = []) => userOrigins(origins, manifestOrigins());

/** all = every site; sites = single sites the user added; some = either of those. */
export async function getAccess(): Promise<{ all: boolean; sites: string[]; some: boolean }> {
  const [all, perms] = await Promise.all([
    chrome.permissions.contains({ origins: ['<all_urls>'] }),
    chrome.permissions.getAll(),
  ]);
  const extra = userGranted(perms.origins);
  return { all, sites: extra.filter(o => o !== '<all_urls>' && parse(o)?.[2] !== '*'), some: all || extra.length > 0 };
}

/** Whether the user opened this page's site to browser help. Chat sites we run on count only with "all sites". */
export async function canAccess(url: string | undefined): Promise<boolean> {
  const pattern = originPattern(url);
  if (!pattern || !(await chrome.permissions.contains({ origins: [pattern] }))) return false;
  return userGranted([pattern]).length > 0 || chrome.permissions.contains({ origins: ['<all_urls>'] });
}

export const hasGithub = () => chrome.permissions.contains({ origins: ['https://github.com/*'] });

const locked = serial();
/** Registers the GitHub content script while github.com is granted, and removes it otherwise. */
export const syncGithubScript = () =>
  locked(async () => {
    const id = 'github';
    const [granted, registered] = await Promise.all([
      hasGithub(),
      chrome.scripting.getRegisteredContentScripts({ ids: [id] }),
    ]);
    if (granted && !registered.length) {
      await chrome.scripting.registerContentScripts([
        {
          id,
          matches: OPTIONAL_CHAT_ORIGINS,
          js: ['content/index.iife.js'],
          runAt: 'document_idle',
          persistAcrossSessions: true,
        },
      ]);
    } else if (!granted && registered.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    }
  });
