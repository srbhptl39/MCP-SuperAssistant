/**
 * When to put the instructions into the chat box on their own: in a brand-new chat, into an empty
 * box, while some tool can run, at most once per visit to that new-chat page.
 */

// An id-like path segment (a uuid, a long slug with digits) means an existing conversation.
const ID_SEGMENT = /^(?=.*\d)[A-Za-z0-9_-]{8,}$/;

/** True for a site's "new chat" page ("/", "/app", "/new", "/prompts/new_chat"), false for an open conversation. */
export function isNewChatPath(pathname: string): boolean {
  // ponytail: URL heuristic; add a per-adapter isNewChat() if a site keeps the same URL for open chats
  return !pathname.split('/').some(seg => ID_SEGMENT.test(seg) && !/^new/i.test(seg));
}

export function shouldAutoInsert(s: {
  enabled: boolean; // the user's setting
  ready: boolean; // toggle on and at least one enabled tool that can run now
  pathname: string;
  inputEmpty: boolean;
  insertedThisVisit: boolean; // reset when the path changes
}): boolean {
  return s.enabled && s.ready && s.inputEmpty && !s.insertedThisVisit && isNewChatPath(s.pathname);
}

/** This page visit: shared by auto-insert, the Try chips and the starter so the instructions go in only once. */
const visit = { path: '', done: false };
let everInserted = false;
let holdUntil = 0;

/** Whether the instructions were already put in on this visit to `pathname`. */
export function insertedThisVisit(pathname: string): boolean {
  if (visit.path !== pathname) Object.assign(visit, { path: pathname, done: false });
  if (Date.now() < holdUntil) {
    if (isNewChatPath(pathname)) return true;
    holdUntil = 0; // the chat has started; the next new chat is a fresh visit
  }
  return visit.done;
}

export function markInserted(pathname: string): void {
  everInserted = true;
  Object.assign(visit, { path: pathname, done: true });
}

/** Whether the instructions went in at all since this page loaded. */
export const insertedSinceLoad = (): boolean => everInserted;

/** The starter owns the next insert, also across a new-chat redirect. */
export function holdAutoInsert(ms: number): void {
  holdUntil = Date.now() + ms;
}

export type StarterState = 'sent' | 'user' | 'wiped' | 'ok' | 'wait';

/**
 * What became of the starter message put into a new chat. Sites still building their page can wipe
 * the message box; that must not be mistaken for a send or for the user deleting the text.
 */
export function starterState(s: {
  newChatPath: boolean;
  /** A real click in the message area or a real key press since the starter arrived. */
  userActed: boolean;
  /** null while there is no message box on the page. */
  box: { empty: boolean; hasPrompt: boolean; hasInstructions: boolean } | null;
  instructionsChip: boolean;
  expectInstructions: boolean;
}): StarterState {
  if (!s.newChatPath) return 'sent';
  if (s.userActed) return 'user'; // sent, edited or cleared: theirs now, never insert again
  if (!s.box) return 'wait';
  if (s.box.empty) return 'wiped';
  const instructionsLost = s.expectInstructions && !s.instructionsChip && !s.box.hasInstructions;
  if (s.box.hasPrompt) return instructionsLost ? 'wiped' : 'ok';
  return s.box.hasInstructions ? 'wiped' : 'ok'; // other text in the box: leave it alone
}
