/** Rules for private messages in the attendee app. Pure, shared by the server and the page. */

export const MESSAGE_MAX = 1000;
export const MESSAGES_A_PAGE = 50;
export const MESSAGES_SHOWN_MAX = 1000;
export const MESSAGES_PER_HOUR = 60;
/** People someone may write to for the first time in an hour. */
export const NEW_PEOPLE_PER_HOUR = 10;
/** Messages to someone who has not written back. */
export const MESSAGES_BEFORE_REPLY = 3;

export type AppConversation = {
  /** The same id the people list uses. */
  id: string;
  name: string;
  last: string;
  lastMine: boolean;
  at: string;
  unread: number;
  blocked: boolean;
};
export type AppMessage = { id: string; mine: boolean; body: string; at: string };

export type WriteState = {
  me: { listed: boolean; stopped: boolean };
  them: { open: boolean; listed: boolean; active: boolean };
  iBlocked: boolean;
  theyBlocked: boolean;
  /** They have written to me. */
  theyWrote: boolean;
  /** Messages from me so far. */
  sent: number;
};

/**
 * Why I cannot write to this person now, or null when I can.
 * Being blocked reads the same as the person being away, so that a block is not announced.
 */
export function writeProblem(state: WriteState): string | null {
  if (state.me.stopped) return "The conference staff stopped your messages. Please contact the chapter.";
  if (state.iBlocked) return "You blocked this person. Unblock them to write.";
  if (!state.them.active || !state.them.open || state.theyBlocked || (!state.theyWrote && !state.them.listed)) {
    return "This person is not taking messages right now.";
  }
  if (!state.theyWrote && !state.me.listed) return "Join the people list first, so this person can see who you are.";
  if (!state.theyWrote && state.sent >= MESSAGES_BEFORE_REPLY) return "You can write more once this person answers.";
  return null;
}

/** The message to show, or null when it can be sent. */
export function messageProblem(
  body: string,
  used: { lastHour: number; newPeople: number; firstToThem: boolean },
): string | null {
  if (!body) return "Write something first.";
  if (body.length > MESSAGE_MAX) return `Keep a message under ${MESSAGE_MAX} letters.`;
  if (used.lastHour >= MESSAGES_PER_HOUR || (used.firstToThem && used.newPeople >= NEW_PEOPLE_PER_HOUR)) {
    return "You have sent a lot in the last hour. Please wait a little.";
  }
  return null;
}
