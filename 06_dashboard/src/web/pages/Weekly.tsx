// Weekly (Phase 7; Edgar only), reached from Health: the week's Loom script that /weekly wrote. Read-only. Week picker,
// Copy script, and the on-screen lines and figures folded away under the script.
import { useEffect, useState } from 'react';
import { get, type Weekly } from '../api.ts';
import { Banner, Collapsible, Group, Icon, Loading, NavBar, niceDate, useToast } from '../ui.tsx';
import { copyText } from './Templates.tsx';

const pre = 'px-4 py-3 text-[15px] leading-6 whitespace-pre-wrap break-words';

export function WeeklyPage() {
  const initial = new URLSearchParams(window.location.search).get('week') || '';
  const [week, setWeek] = useState(initial);
  const [d, setD] = useState<Weekly | null>(null);
  const [err, setErr] = useState('');
  const toast = useToast();
  useEffect(() => {
    setD(null);
    get<Weekly>('/api/admin/weekly' + (week ? '?week=' + encodeURIComponent(week) : '')).then(setD).catch((e) => setErr(String(e.message)));
  }, [week]);

  const i = d && d.week ? d.weeks.indexOf(d.week) : -1;
  const older = d && i >= 0 && i < d.weeks.length - 1 ? d.weeks[i + 1] : '';
  const newer = d && i > 0 ? d.weeks[i - 1] : '';
  const arrow = 'min-w-11 min-h-11 flex items-center justify-center rounded-full pressable disabled:opacity-30';
  return (
    <div className="pb-28">
      <NavBar back={{ to: '/admin/health', label: 'Health' }} title="Weekly" />
      <div className="px-safe pt-4 lg:max-w-[760px]">
        {err && <Banner tone="bad">{err}</Banner>}
        {!d && !err && <Loading />}
        {d && !d.week && <Group><p className="px-4 py-3 text-[15px] text-muted">No script yet. Type /weekly on the PC after Thursday is counted.</p></Group>}
        {d && d.week && d.sections && (
          <>
            <div className="flex items-center justify-between mb-3">
              <button type="button" aria-label="Older week" className={arrow} disabled={!older} onClick={() => setWeek(older)}><Icon name="chevron-left" /></button>
              <p className="text-[15px] font-semibold">Week ending {niceDate(d.week)}</p>
              <button type="button" aria-label="Newer week" className={arrow} disabled={!newer} onClick={() => setWeek(newer)}><Icon name="chevron-right" /></button>
            </div>
            <button type="button" className="w-full h-11 mb-4 rounded-[12px] bg-brand text-ink text-[15px] font-semibold flex items-center justify-center gap-2 pressable"
              onClick={async () => { if (await copyText(d.sections!.script)) toast('Script copied'); else toast('Could not copy', 'bad'); }}>
              <Icon name="copy" className="w-4 h-4" />Copy script
            </button>
            <Group header="Script"><p className={pre}>{d.sections.script || 'Empty.'}</p></Group>
            <Collapsible id="weekly-on-screen" title="On screen" count={d.sections.on_screen ? 1 : 0}><p className={pre}>{d.sections.on_screen || 'Empty.'}</p></Collapsible>
            <Collapsible id="weekly-figures" title="Figures" count={d.sections.figures ? 1 : 0}><p className={`${pre} font-mono text-[13px]`}>{d.sections.figures || 'Empty.'}</p></Collapsible>
          </>
        )}
      </div>
    </div>
  );
}
