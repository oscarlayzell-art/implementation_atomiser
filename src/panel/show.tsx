// "Show on <Page>" (14 Dec 2026): a Go-live QA step, check row or fix opens the page that shows it,
// at the row it was judged on, under a bar that says where it came from and leads back. The page
// itself works as usual. Rows are found by what they already carry for "Spot something wrong"
// (data-report-id, -label and -t), and an event's row by data-show.

import { useEffect } from 'preact/hooks';
import type { QaShow, QaStatus } from '../checks/qa.ts';
import type { PageId } from './parts.tsx';

export interface ShowFocus {
  show: QaShow;
  /** The step it was opened from, with its word: "Product step · Differs". */
  step: { id: string; title: string } | null;
  status: QaStatus | null;
  word: string | null;
  /** The fix it belongs to, by its number on the Fixes tab. */
  fix: { n: number; key: string } | null;
  /** Changes with each click, so the same row can be shown again. */
  n: number;
}

export const SHOW_PAGE_WORDS: Record<QaShow['page'], string> = { setup: 'Setup', context: 'Context', events: 'Events', api: 'API', identity: 'Identity', errors: 'Errors' };

function onScreen(selector: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => !el.closest('.tab-view--kept'));
}

function find(show: QaShow): HTMLElement | null {
  const key = show.key;
  if (!key) return null;
  if (key.startsWith('ev:')) return onScreen('main [data-show]').find((el) => el.dataset.show === key) ?? null;
  const cut = key.indexOf('|');
  const id = cut < 0 ? key : key.slice(0, cut);
  const label = cut < 0 ? null : key.slice(cut + 1);
  const all = onScreen('main [data-report-id]').filter((el) => el.dataset.reportId === id && (label === null || el.dataset.reportLabel === label));
  // The row on the page load the step judged; a page that shows one load at a time has only its own.
  return (show.load !== null ? all.find((el) => Number(el.dataset.reportT) === show.load) : null) ?? all[0] ?? null;
}

/** Outline the row a step or fix was judged on once its page is on screen, opened and in view. */
export function useShowMark(focus: ShowFocus | null, page: PageId): void {
  useEffect(() => {
    document.querySelectorAll('.show-focus').forEach((x) => x.classList.remove('show-focus'));
    if (!focus || focus.show.page !== page) return;
    let tries = 0;
    let timer = 0;
    const mark = () => {
      const el = find(focus.show);
      if (!el) {
        if (tries++ < 12) timer = window.setTimeout(mark, 150);
        return;
      }
      el.classList.add('show-focus');
      const details = el.querySelector('details');
      if (details) details.open = true;
      // An event's row unfolds to its properties.
      if (el.dataset.show) el.querySelector<HTMLElement>(':scope > [aria-expanded="false"]')?.click();
      el.scrollIntoView({ block: 'center' });
    };
    timer = window.setTimeout(mark, 60);
    return () => window.clearTimeout(timer);
  }, [focus?.n, page]);
}

const MARK: Record<QaStatus, string> = { ok: '✓', differs: '≠', missed: '!', todo: '○', na: '–' };

/** "← Go-live QA · Product step · Differs · [Fix 2]", above the page a step opened. */
export function ShowBar({ focus, onBack, onFix }: { focus: ShowFocus; onBack: () => void; onFix: (key: string) => void }) {
  return (
    <div class="show-bar" role="navigation" aria-label="Opened from Go-live QA">
      <button type="button" class="show-back" onClick={onBack}>
        <span aria-hidden="true">←</span> Go-live QA
      </button>
      {focus.step && (
        <span class={`show-step show-step--${focus.status ?? 'todo'}`}>
          {focus.status && (
            <span class="show-mark" aria-hidden="true">
              {MARK[focus.status]}
            </span>
          )}
          {focus.step.title} step{focus.word ? ` · ${focus.word}` : ''}
        </span>
      )}
      {focus.fix && (
        <button type="button" class="chip chip--fix" onClick={() => onFix(focus.fix!.key)}>
          Fix {focus.fix.n}
        </button>
      )}
    </div>
  );
}
