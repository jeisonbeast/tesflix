// Who may sign in besides the owner, as the owner sets it on the admin page (Access).
//
//   mode 'plex'    the people the owner shares the Plex server with (how TesFlix has always worked)
//        'invite'  private: only the people the owner invited, or switched on by hand in Settings → People
//        'open'    anyone with a Plex account
//   autoApprove    a person who may sign in is let in at once, with no wait for the owner to switch them on
//
// An invite is the owner's own yes for one person, in any mode: it lets them in whether or not the Plex server is
// shared with them, and they never wait. It is a link sent by email (lib/smtp.js) or copied by hand. The person opens
// it and accepts with their Plex account, which ties the invite to that account; from then on that account signs
// vehicles in. The address an invite was mailed to plays no part after that: holding the link is what counts.
//
// config.access  = {mode, autoApprove}
// config.invites = [{id, email, name, hash, createdAt, sentAt, sendError, acceptedAt, uid, account, revokedAt}]
//   hash   SHA-256 of the link's token: the token itself is never kept, so a copy of the config opens no invite
//   uid    the Plex account that accepted (identity.id), account: its name, for the owner to see
import crypto from 'node:crypto';
import * as config from './config.js';
import { isAddress } from './smtp.js';

export const MODES = ['plex', 'invite', 'open'];
const LINK_DAYS = 14;         // an invite's link works this long; sending it again makes a new one
const MAX_INVITES = 500;
const norm = (s) => String(s || '').trim().toLowerCase();
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const bad = (message, status = 400, code) => Object.assign(new Error(message), { status, code });

// ---- settings ---------------------------------------------------------------------------------------------------

export function settings() {
  const a = config.get().access || {};
  return { mode: MODES.includes(a.mode) ? a.mode : 'plex', autoApprove: !!a.autoApprove };
}
let onChanged = () => {};
/** fn(): the settings or an invite changed in a way that can end someone's access (lib/friends.js forgets what it had checked). */
export function setOnChanged(fn) { onChanged = fn; }
export function setSettings(patch = {}) {
  const now = settings();
  if (patch.mode !== undefined) { if (!MODES.includes(patch.mode)) throw bad('That isn’t one of the sign-in modes.'); now.mode = patch.mode; }
  if (patch.autoApprove !== undefined) now.autoApprove = !!patch.autoApprove;
  config.update({ access: now });
  onChanged();
  return now;
}

// ---- invites ----------------------------------------------------------------------------------------------------

const all = () => config.get().invites || [];
const saveAll = (list) => config.update({ invites: list });
const live = (i) => !i.revokedAt;
const linkGood = (i, now = Date.now()) => live(i) && !!i.hash && now - (i.linkAt || i.createdAt) < LINK_DAYS * 864e5;
/** 'accepted' | 'revoked' | 'expired' (its link is too old, and nobody accepted) | 'failed' (the email didn't go) | 'sent' | 'ready' (made, not emailed) */
export const stateOf = (i, now = Date.now()) => i.revokedAt ? 'revoked' : i.acceptedAt ? 'accepted' : !linkGood(i, now) ? 'expired' : i.sendError ? 'failed' : i.sentAt ? 'sent' : 'ready';
/** What the admin page shows: never the hash. */
export const publicInvite = (i) => ({ id: i.id, email: i.email, name: i.name || '', state: stateOf(i), createdAt: i.createdAt, sentAt: i.sentAt || null, sendError: i.sendError || '', acceptedAt: i.acceptedAt || null,
  account: i.account || '', uid: i.uid || '', expiresAt: i.acceptedAt || i.revokedAt ? null : (i.linkAt || i.createdAt) + LINK_DAYS * 864e5 });
export const list = () => all().map(publicInvite).sort((a, b) => b.createdAt - a.createdAt);
export const get = (id) => all().find(i => i.id === String(id)) || null;

function patch(id, fields) {
  const now = all().map(i => (i.id === id ? { ...i, ...fields } : i));
  saveAll(now);
  return now.find(i => i.id === id);
}
const newToken = () => crypto.randomBytes(24).toString('base64url');

/** Make an invite for an email address. Returns {invite, token}: the token goes into the link and is not kept. */
export function create({ email, name }) {
  email = norm(email);
  if (!isAddress(email)) throw bad('That isn’t a full email address.');
  const was = all().find(i => live(i) && i.email === email);
  if (was) throw bad(was.acceptedAt ? 'That person already accepted an invite.' : 'That address already has an invite. Send it again from the list.', 409, 'INVITED');
  if (all().length >= MAX_INVITES) throw bad(`There are ${MAX_INVITES} invites. Remove some old ones first.`);
  const token = newToken(), at = Date.now();
  const invite = { id: crypto.randomBytes(6).toString('hex'), email, name: String(name || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60), hash: sha(token), createdAt: at, linkAt: at };
  saveAll([...all(), invite]);
  return { invite, token };
}
/** A new link for an invite nobody accepted yet (the old one stops working). */
export function renew(id) {
  const i = get(id);
  if (!i || !live(i)) throw bad('That invite isn’t there any more.', 404);
  if (i.acceptedAt) throw bad('That invite was already accepted.', 409);
  const token = newToken();
  return { invite: patch(i.id, { hash: sha(token), linkAt: Date.now(), sendError: '' }), token };
}
export const sent = (id, error = '') => patch(String(id), error ? { sendError: String(error).slice(0, 300) } : { sentAt: Date.now(), sendError: '' });
/** Take an invite back. Returns the Plex account it was tied to (for the server to sign out), or ''. */
export function revoke(id) {
  const i = get(id);
  if (!i) throw bad('That invite isn’t there any more.', 404);
  if (live(i)) patch(i.id, { revokedAt: Date.now(), hash: '' });
  onChanged();
  return i.uid || '';
}
/** Take a revoked or expired invite off the list. */
export function remove(id) {
  const i = get(id);
  if (!i) return;
  if (live(i) && i.acceptedAt) throw bad('Revoke it first: that person is using it.', 409);
  saveAll(all().filter(x => x.id !== i.id));
}

/** The invite a link's token opens, or null (wrong, revoked, accepted by someone else, or too old). */
export function byToken(token) {
  token = String(token || '');
  if (token.length < 20 || token.length > 80) return null;
  const h = sha(token);
  const i = all().find(x => x.hash && x.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(h)));
  return i && live(i) && (i.acceptedAt || linkGood(i)) ? i : null;
}
/** Tie an invite to the Plex account that accepted it. An invite already tied to another account is refused. */
export function accept(invite, identity) {
  const i = get(invite.id);
  if (!i || !live(i)) throw bad('That invite isn’t there any more.', 410, 'INVITE_GONE');
  const uid = String(identity.id);
  if (i.uid && i.uid !== uid) throw bad('That invite was already accepted with another Plex account.', 409, 'INVITE_USED');
  if (i.uid === uid) return i;
  // (One account, one invite: a second one for the same person is tied to nobody new.)
  return patch(i.id, { uid, account: identity.label || identity.username || identity.email || '', acceptedAt: Date.now(), sendError: '' });
}
/**
 * The invite that lets this Plex account in: the one it accepted. null: none.
 * (An invite is never matched by the account's email address: Plex doesn't promise an address is its holder's, so
 * anyone could make an account under an invited address. The link is what a person must hold.)
 */
export function invitedAs(identity) {
  const uid = String(identity.id);
  return all().find(i => live(i) && i.uid === uid) || null;
}
/** Is this Plex account (by its id alone) one that accepted an invite still standing? */
export const invited = (uid) => all().some(i => live(i) && i.uid === String(uid));

/** May a person the Plex server isn't shared with be here at all, as things are set now? */
export const openToAll = () => settings().mode === 'open';
/** Does sharing the Plex server with someone let them in by itself? Not on a private server. */
export const sharingCounts = () => settings().mode !== 'invite';
