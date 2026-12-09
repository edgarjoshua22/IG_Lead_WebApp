// The lead card shows only notes a person typed in the app: Tickets `notes` entries written as
// "yyyy-MM-dd HH:mm <Name> (note): <text>" (Dublin), joined with " | ", newest first. Sweep and button logs are left out.
export interface TypedNote { who: string; at: string; text: string }

const TYPED = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}) (.+?) \(note\): ([\s\S]*)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function typedNotes(notes: string): TypedNote[] {
  const out: TypedNote[] = [];
  for (const part of String(notes || '').split(' | ')) {
    const m = TYPED.exec(part.trim());
    if (m && m[3].trim()) out.push({ who: m[2], at: m[1], text: m[3].trim() });
  }
  return out;
}

// "Coach · 4 Dec, 14:32"
export function noteLabel(n: TypedNote): string {
  const [, mo, d] = n.at.slice(0, 10).split('-').map(Number);
  return `${n.who} · ${d} ${MONTHS[mo - 1]}, ${n.at.slice(11, 16)}`;
}
