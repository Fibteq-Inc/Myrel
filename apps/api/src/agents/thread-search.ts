/**
 * Finding earlier threads by their words, for the coordinator: the prompt lists only open and recently
 * finished threads, so a follow-up to an older one is matched here (candidates under each new message,
 * the search_threads tool, and start_thread's check for earlier threads doing the same work).
 *
 * Plain keyword matching on purpose: it runs inside the project's Durable Object on every coordinator
 * turn, with no index to keep and no model call. Words are cut to a short stem so Turkish suffixes
 * ("koordinatörün", "thread'i") and English plurals still meet, and rare words weigh more than common ones.
 */

/** A thread's searchable words: its title, the ask it started on and its brief. */
export type ThreadDoc = { id: string; title: string; text: string };

export type ThreadMatch = { id: string; score: number };

/** Letters kept of each word; long enough to tell words apart, short enough to drop most suffixes. */
const STEM = 6;

/** Words that say nothing about the work, in the languages people write here most. */
const STOP = new Set(
  [
    "the", "and", "for", "with", "that", "this", "from", "have", "what", "when", "into", "about", "should", "would", "could", "please", "also", "then", "them", "they", "their", "there", "make", "need", "want", "just", "like", "will", "can", "not", "but", "all", "any", "are", "was", "were", "been", "its", "our", "out", "now", "new", "let", "use",
    "bir", "bu", "şu", "ve", "ile", "için", "de", "da", "ki", "mi", "mı", "mu", "mü", "ne", "gibi", "daha", "çok", "olan", "olarak", "ama", "veya", "ya", "her", "hem", "şimdi", "sonra", "önce", "bunu", "şunu", "onu", "bize", "bana", "sana", "yap", "yapalım", "yapar", "yapın", "lütfen", "bak", "bakalım", "olsun", "var", "yok", "nasıl", "neden", "artık", "tekrar", "bunun", "şöyle", "böyle", "kadar", "gerek", "istiyorum", "edelim", "eder", "misin", "musun",
  ].map((w) => w.toLocaleLowerCase("tr")),
);

/** The distinct stems of a text. Ids and links count as words too, so "thr_…" in a message finds its thread. */
export function stems(text: string): Set<string> {
  const out = new Set<string>();
  const words = text.toLocaleLowerCase("tr").match(/[\p{L}\p{N}_]+/gu) ?? [];
  for (const word of words) {
    if (word.length < 3 || STOP.has(word)) continue;
    // Ids stay whole: a cut id would match every id of its kind.
    out.add(/^(thr|cmsg)_/.test(word) ? word : word.slice(0, STEM));
  }
  return out;
}

/** A searchable set of threads, built once per turn. */
export class ThreadIndex {
  private readonly docs: { id: string; stems: Set<string> }[];
  private readonly df = new Map<string, number>();

  constructor(docs: ThreadDoc[]) {
    this.docs = docs.map((d) => ({ id: d.id, stems: new Set([...stems(`${d.title} ${d.title} ${d.text}`), d.id.toLowerCase()]) }));
    for (const d of this.docs) for (const s of d.stems) this.df.set(s, (this.df.get(s) ?? 0) + 1);
  }

  /** How rare a stem is among the threads; a stem no thread has carries no weight. */
  private idf(stem: string): number {
    const n = this.df.get(stem);
    return n ? Math.log(1 + this.docs.length / n) : 0;
  }

  /**
   * Threads sharing the query's rarer words, best first. score is the share of the query's weight a
   * thread covers (0..1), so a short query naming one thread's distinctive words scores high.
   */
  search(
    query: string,
    /** minShared: words a thread must share with the query, so one common word in a short message is no match. */
    opts: { limit?: number; minScore?: number; minShared?: number; among?: ReadonlySet<string> } = {},
  ): ThreadMatch[] {
    const words = [...stems(query)].filter((s) => this.df.has(s));
    const total = words.reduce((sum, s) => sum + this.idf(s), 0);
    if (total === 0) return [];
    const matches: ThreadMatch[] = [];
    for (const d of this.docs) {
      if (opts.among && !opts.among.has(d.id)) continue;
      let shared = 0;
      let count = 0;
      for (const s of words) {
        if (!d.stems.has(s)) continue;
        shared += this.idf(s);
        count++;
      }
      const score = shared / total;
      // A thread's own id named in the query is a match by itself.
      const named = words.includes(d.id.toLowerCase());
      if (score > 0 && score >= (opts.minScore ?? 0) && (named || count >= (opts.minShared ?? 1))) matches.push({ id: d.id, score: named ? 1 : score });
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 10);
  }
}

/**
 * How alike two short texts are (0..1), by their shared stems over the larger set, so a short note is
 * not "the same" as a long one that merely contains it. For telling a note the coordinator already
 * relayed from the same note sent again.
 */
export function overlap(a: string, b: string): number {
  const x = stems(a);
  const y = stems(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const s of x) if (y.has(s)) shared++;
  return shared / Math.max(x.size, y.size);
}
