// Whose a new account is (0.7.26): asked once, as one quiet line on Home and under New in My
// accounts. Mine keeps it as its own account; A colleague's moves it to For colleagues (with their
// name, if given); Part of… joins it to any account, so two unrelated domains can share one. When
// its site's name matches an account (shop.fr, shop.com), that account comes first.
// Every answer can be undone.

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { accountOfHost, colleaguesOf, matchAccount, mergeAccounts, setOwner, type AccountView } from '../checks/accounts.ts';
import { hostOf } from '../shared/site.ts';
import { saveStore, undoSave, useAccounts, type Saved } from './accounts-data.ts';

export interface Answered {
  text: string;
  /** The account it now belongs to, when it joined one. */
  into?: string;
  saved: Saved;
}

function Icon({ d, size = 14 }: { d: ComponentChildren; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style={{ flex: 'none' }}>
      {d}
    </svg>
  );
}
export const BRIEFCASE_D = (
  <>
    <rect x="3" y="7" width="18" height="13" rx="2" />
    <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 12h18" />
  </>
);
const CHECK_D = <path d="M5 12.5l4.5 4.5L19 7.5" />;
const X_D = <path d="M6 6l12 12M18 6L6 18" />;
const SEARCH_D = (
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.2-4.2" />
  </>
);

async function answerMine(a: AccountView): Promise<Answered> {
  const saved = await saveStore((st) => setOwner(st, a.id, 'mine', null, Date.now()));
  return { text: 'Kept as your account', saved };
}
async function answerColleague(a: AccountView, name: string): Promise<Answered> {
  const saved = await saveStore((st) => setOwner(st, a.id, 'colleague', name, Date.now()));
  return { text: name.trim() ? `Logged for ${name.trim()} in For colleagues` : 'Logged in For colleagues', saved };
}
async function answerPartOf(a: AccountView, into: AccountView): Promise<Answered> {
  const saved = await saveStore((st) => mergeAccounts(st, a, into.id, Date.now()));
  return { text: `Added to ${into.name}`, into: into.id, saved };
}

/** Accounts a new one can join: answered ones first, mine first, then the most recently looked at. */
function targets(a: AccountView, all: AccountView[], q: string): AccountView[] {
  const query = q.trim().toLowerCase();
  const hosts = (o: AccountView) => o.sections.flatMap((s) => s.hosts.map((h) => h.host));
  return all
    .filter((o) => o.id !== a.id && (!query || o.name.toLowerCase().includes(query) || hosts(o).some((h) => h.includes(query))))
    .sort((x, y) => Number(x.isNew) - Number(y.isNew) || Number(y.owner === 'mine') - Number(x.owner === 'mine') || Number(y.pinned) - Number(x.pinned) || (y.lastLooked ?? 0) - (x.lastLooked ?? 0))
    .slice(0, 6);
}

function PartOf({ a, all, onPick, onBack }: { a: AccountView; all: AccountView[]; onPick: (o: AccountView) => void; onBack: () => void }) {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const list = targets(a, all, q);
  return (
    <div class="acct-ask-more">
      <label class="acct-search">
        <Icon d={SEARCH_D} size={13} />
        <input ref={ref} type="text" value={q} placeholder="Find an account" aria-label="Find an account" onInput={(e) => setQ(e.currentTarget.value)} />
      </label>
      {list.length ? (
        <ul class="acct-choose" aria-label="Accounts">
          {list.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => onPick(o)}>
                <span class="acct-choose-name">{o.name}</span>
                <span class="acct-host">{o.sections[0]?.hosts[0]?.host ?? ''}</span>
                {o.owner === 'colleague' && <span class="muted">for {o.colleague ?? 'a colleague'}</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="note">No account matches.</p>
      )}
      <span class="acct-ask-foot">
        <span class="note">Its section, runs and notes join that account.</span>
        <button type="button" class="btn btn--small btn--ghost" onClick={onBack}>
          Back
        </button>
      </span>
    </div>
  );
}

function Colleague({ all, onSave, onBack }: { all: AccountView[]; onSave: (name: string) => void; onBack: () => void }) {
  const [name, setName] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const names = colleaguesOf(all)
    .map((c) => c.name)
    .filter((n): n is string => !!n)
    .slice(0, 6);
  return (
    <form
      class="acct-ask-more"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(name);
      }}
    >
      <label class="acct-ask-label">
        Whose account? (optional)
        <input ref={ref} type="text" value={name} placeholder="A colleague’s name" onInput={(e) => setName(e.currentTarget.value)} />
      </label>
      {names.length > 0 && (
        <span class="acct-chips">
          {names.map((n) => (
            <button key={n} type="button" class="acct-chip" aria-pressed={name === n} onClick={() => setName(n)}>
              {n}
            </button>
          ))}
        </span>
      )}
      <span class="acct-ask-foot">
        <span class="note">Logged under For colleagues. It won’t count in Where your time goes.</span>
        <button type="submit" class="btn btn--small btn--primary">
          Save
        </button>
        <button type="button" class="btn btn--small btn--ghost" onClick={onBack}>
          Back
        </button>
      </span>
    </form>
  );
}

/**
 * The question and its answers. With a name match: Add to <account>, or its own account, a
 * colleague's or another account. Without: Mine, A colleague's, Part of….
 */
export function Ask(props: { a: AccountView; all: AccountView[]; onAnswered: (r: Answered) => void; start?: 'colleague' | 'part' }) {
  const { a, all } = props;
  const [mode, setMode] = useState<'buttons' | 'colleague' | 'part'>(props.start ?? 'buttons');
  const [busy, setBusy] = useState(false);
  const match = matchAccount(a, all);
  const run = (p: Promise<Answered>) => {
    setBusy(true);
    void p.then(props.onAnswered).finally(() => setBusy(false));
  };
  if (mode === 'colleague') return <Colleague all={all} onSave={(n) => run(answerColleague(a, n))} onBack={() => setMode('buttons')} />;
  if (mode === 'part') return <PartOf a={a} all={all} onPick={(o) => run(answerPartOf(a, o))} onBack={() => setMode('buttons')} />;
  return match ? (
    <div class="acct-ask-buttons">
      <span class="acct-ask-q">
        Looks like part of <b>{match.name}</b>.
      </span>
      <span class="acct-actions">
        <button type="button" class="btn btn--small btn--primary" disabled={busy} onClick={() => run(answerPartOf(a, match))}>
          Add to {match.name}
        </button>
      </span>
      <span class="acct-ask-or">
        <span class="muted">Or:</span>
        <button type="button" class="btn btn--small btn--ghost" disabled={busy} onClick={() => run(answerMine(a))}>
          Its own account
        </button>
        <button type="button" class="btn btn--small btn--ghost" disabled={busy} onClick={() => setMode('colleague')}>
          A colleague’s
        </button>
        <button type="button" class="btn btn--small btn--ghost" disabled={busy} onClick={() => setMode('part')}>
          Another…
        </button>
      </span>
    </div>
  ) : (
    <div class="acct-ask-buttons">
      <span class="acct-actions">
        <button type="button" class="btn btn--small btn--primary" disabled={busy} onClick={() => run(answerMine(a))}>
          Mine
        </button>
        <button type="button" class="btn btn--small" disabled={busy} onClick={() => setMode('colleague')}>
          A colleague’s
        </button>
        <button type="button" class="btn btn--small" disabled={busy} onClick={() => setMode('part')}>
          Part of…
        </button>
      </span>
    </div>
  );
}

/** "Added to Peak Nutrition · Undo": what an answer did, until the next page load. */
export function AnsweredLine({ r, onUndone }: { r: Answered; onUndone: () => void }) {
  return (
    <div class="acct-line acct-line--done" role="status">
      <span class="acct-line-ok">
        <Icon d={CHECK_D} size={15} />
      </span>
      <span class="acct-line-text">{r.text}</span>
      <button type="button" class="btn btn--small btn--ghost" onClick={() => void undoSave(r.saved).then(onUndone)}>
        Undo
      </button>
    </div>
  );
}

const LATER_KEY = 'ia:acct-later';
function laterIds(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LATER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Home's new-site line (0.7.26): on a page of an account nobody has answered for yet, one line with
 * the likeliest answer and More. × leaves it for later: it waits under New in My accounts.
 * A part the Home page places under its header.
 */
export function NewSiteLine({ url }: { url: string | null }) {
  const { accounts } = useAccounts();
  const host = url ? hostOf(url) : null;
  const [open, setOpen] = useState(false);
  const [answered, setAnswered] = useState<Answered | null>(null);
  const [later, setLater] = useState(laterIds);
  // A new page of another site starts over.
  const site = host;
  const shownFor = useRef(site);
  useEffect(() => {
    if (shownFor.current === site) return;
    shownFor.current = site;
    setOpen(false);
    setAnswered(null);
  }, [site]);
  if (answered) return <AnsweredLine r={answered} onUndone={() => setAnswered(null)} />;
  if (!accounts || !host) return null;
  const a = accountOfHost(accounts, host);
  if (!a || !a.isNew || later.includes(a.id)) return null;
  const match = matchAccount(a, accounts);
  const done = (r: Answered) => {
    setOpen(false);
    setAnswered(r);
  };
  const dismiss = () => {
    const next = [...laterIds().filter((x) => x !== a.id), a.id].slice(-200);
    localStorage.setItem(LATER_KEY, JSON.stringify(next));
    setLater(next);
  };
  const shownHost = a.sections[0]?.hosts[0]?.host ?? host;
  const section = a.sections.find((s) => s.id)?.id;
  const title = `New site ${shownHost}${section ? `, section ${section}` : ''}${match ? `. It looks like part of ${match.name}.` : ''}`;
  return (
    <section class={open ? 'acct-line acct-line--open' : 'acct-line'} aria-label="New account">
      <div class="acct-line-row">
        <span class="acct-line-icon">
          <Icon d={BRIEFCASE_D} size={14} />
        </span>
        <span class="acct-line-text" title={title}>
          {match ? (
            <>
              Part of <b>{match.name}</b>?
            </>
          ) : (
            <>
              New site <b>{shownHost}</b>
            </>
          )}
        </span>
        {!open && (
          <button
            type="button"
            class="btn btn--small btn--primary"
            onClick={() => {
              const p = match ? answerPartOf(a, match) : answerMine(a);
              void p.then(done);
            }}
            title={match ? `Add this site to ${match.name}` : 'Keep it as your own account'}
          >
            {match ? 'Add' : 'Mine'}
          </button>
        )}
        <button type="button" class="btn btn--small btn--ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Less' : 'More'}
        </button>
        <button type="button" class="icon-btn acct-line-x" aria-label="Not now" title="Not now: it waits under New in My accounts" onClick={dismiss}>
          <Icon d={X_D} size={13} />
        </button>
      </div>
      {open && (
        <div class="acct-line-more">
          <span class="acct-sub">
            <span class="acct-host">{shownHost}</span>
            {section ? ` · section ${section}` : ''} is new. Is it one of your accounts?
          </span>
          <Ask a={a} all={accounts} onAnswered={done} />
        </div>
      )}
    </section>
  );
}
