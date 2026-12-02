/**
 * AI 모의고사: 과목 계열별 문제 은행(pipeline/bank.py)에서 시험지를 뽑는다.
 * 번호(칸)마다 기출로 만든 출제 설계도(단원 분포)대로 단원을 고르고, 같은 계열 은행(다른 시험에서 만든 문항 포함)에서
 * 그 단원 문항을 안 푼 것 먼저 고른다. 설계도·단원이 없으면 예전처럼 그 칸의 후보에서 고른다.
 */
import { useEffect, useMemo, useState } from "react";
import { loadPaper } from "../data";
import { newSession, seenKeys } from "../store";
import { navigate } from "../router";
import { timeLimitOf, type ExamDef } from "../exams";
import type { ItemRef, Mode, Paper } from "../types";

interface Track {
  exam: string;
  group: string;
  subject: string;
  paper: string;
  slots: number;
  choices: number;
  filled: number;
  active: number;
  /** 문제 은행 계열과 그 계열의 단원 표시된 문항 수 (설계도가 있을 때만) */
  fam?: string;
  pool?: number;
}
interface MockIndex {
  month: string;
  limitUsd: number;
  spentUsd: number;
  perQuestionUsd: number;
  total: number;
  tracks: Track[];
}

let mockIndexP: Promise<MockIndex | null> | null = null;
function loadMockIndex(): Promise<MockIndex | null> {
  mockIndexP ??= fetch("./data/mock/index.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return mockIndexP;
}

interface Blueprint {
  fam: string;
  slots: Record<string, number>[];
}
interface BankIndex {
  fams: Record<string, { units: Record<string, string>; papers: string[] }>;
}
const jsonCache = new Map<string, Promise<unknown>>();
function getJson<T>(url: string): Promise<T | null> {
  if (!jsonCache.has(url))
    jsonCache.set(url, fetch(url, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return jsonCache.get(url) as Promise<T | null>;
}

/** 가중치에 비례해 하나 고르기 */
function weighted<T>(xs: { x: T; w: number }[]): T | undefined {
  const tot = xs.reduce((n, c) => n + c.w, 0);
  let r = Math.random() * tot;
  for (const c of xs) if ((r -= c.w) <= 0) return c.x;
  return xs[xs.length - 1]?.x;
}

/** 문제 은행에서 설계도대로: 칸마다 단원 가중치 × (안 푼 문항 1, 푼 문항 0.1) × (같은 시험에서 만든 문항 1.5) */
async function pickFromBank(t: Track, seen: Set<string>): Promise<ItemRef[] | null> {
  const [bp, ix] = await Promise.all([getJson<Blueprint>(`./data/bank/${t.paper}.json`), getJson<BankIndex>("./data/bank/index.json")]);
  const fam = bp && ix?.fams[bp.fam];
  if (!bp || !fam?.papers.length) return null;
  const papers = await Promise.all(fam.papers.map((id) => loadPaper(id).catch(() => null)));
  const pool = papers.flatMap((p) =>
    // 선택지 수가 다른 시험의 문항(예: 4지선다 시험에 5지선다)은 섞지 않는다
    p && (p.choices ?? t.choices) === t.choices ? p.questions.filter((q) => !q.retired).map((q) => ({ ref: { paperId: p.id, no: q.no }, unit: q.unit, slot: q.slot, own: p.id === t.paper })) : [],
  );
  if (pool.filter((c) => c.unit).length < t.slots) return null;
  const used = new Set<string>();
  const key = (r: ItemRef) => `${r.paperId}#${r.no}`;
  const out: ItemRef[] = [];
  for (let s = 1; s <= t.slots; s++) {
    const w = bp.slots[s - 1] ?? {};
    const free = pool.filter((c) => !used.has(key(c.ref)));
    const score = (c: (typeof pool)[number], base: number) => base * (seen.has(key(c.ref)) ? 0.1 : 1) * (c.own ? 1.5 : 1);
    let pick = weighted(free.filter((c) => c.unit && w[c.unit]).map((c) => ({ x: c, w: score(c, w[c.unit!]) })));
    pick ??= weighted(free.filter((c) => c.own && c.slot === s).map((c) => ({ x: c, w: score(c, 1) })));
    pick ??= weighted(free.map((c) => ({ x: c, w: score(c, 1) })));
    if (!pick) break;
    used.add(key(pick.ref));
    out.push(pick.ref);
  }
  return out;
}

/** 칸마다 후보 하나: 안 푼 것 중 무작위, 다 풀었으면 전체에서 무작위 */
function pickSet(paper: Paper, seen: Set<string>): ItemRef[] {
  const bySlot = new Map<number, number[]>();
  for (const q of paper.questions) {
    if (q.retired || !q.slot) continue;
    bySlot.set(q.slot, [...(bySlot.get(q.slot) ?? []), q.no]);
  }
  const rnd = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
  return [...bySlot.keys()]
    .sort((a, b) => a - b)
    .map((s) => {
      const all = bySlot.get(s)!;
      const fresh = all.filter((no) => !seen.has(`${paper.id}#${no}`));
      return { paperId: paper.id, no: rnd(fresh.length ? fresh : all) };
    });
}

export default function AiMockTab({ exam, mode }: { exam: ExamDef; mode: Mode }) {
  const [ix, setIx] = useState<MockIndex | null | undefined>(undefined);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    loadMockIndex().then(setIx);
  }, []);
  const tracks = useMemo(() => ix?.tracks.filter((t) => t.exam === exam.id) ?? [], [ix, exam]);
  const groups = useMemo(() => [...new Set(tracks.map((t) => t.group))], [tracks]);

  if (ix === undefined) return <div className="skeleton tall" />;

  const left = ix ? Math.max(ix.limitUsd - ix.spentUsd, 0) : 0;
  const pct = ix ? Math.round((left / ix.limitUsd) * 100) : 0;

  const go = async (ts: Track[], title: string) => {
    setBusy(title);
    try {
      const seen = seenKeys();
      const sets = await Promise.all(
        ts.map(async (t) => (await pickFromBank(t, seen)) ?? pickSet(await loadPaper(t.paper), seen)),
      );
      const items = sets.flat();
      const s = newSession({
        exam: exam.id,
        title,
        mode,
        items,
        timeLimitSec: mode === "exam" ? timeLimitOf(exam, items.length) : 0,
      });
      navigate(`/exam/${s.id}`);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="ai-mock">
      <div className="ai-intro">
        <p>
          <b>AI가 기출을 분석해 새로 만든 모의고사</b>예요. 과목마다 문제 은행이 계속 쌓이고, 풀 때마다 실제 시험의 번호별 출제
          흐름(단원 분포)에 맞춰 은행에서 골라 시험지를 만들어요. 비슷한 과목(예: 9급·7급 행정법)은 은행을 함께 써요. 풀고 나서 문항마다 👍👎🚨로 평가해 주세요. 나쁜 평가가 쌓인 문항은 빠지고 새 문항으로 바뀌어요.
        </p>
        {ix && (
          <div className="ai-budget" title="새 문항을 만드는 데 쓰는 이번 달 공용 사용량 (매달 1일 초기화)">
            <span>이번 달 AI 출제 사용량</span>
            <div className="bar">
              <i style={{ width: `${pct}%` }} />
            </div>
            <span className="muted">
              {pct}% 남음 · 문제 은행 {ix.total.toLocaleString()}개
            </span>
          </div>
        )}
      </div>

      {tracks.length === 0 ? (
        <p className="muted empty">이 시험의 AI 문항을 만들고 있어요. 매일 조금씩 채워지니 곧 열려요.</p>
      ) : (
        groups.map((g) => {
          const ts = tracks.filter((t) => t.group === g);
          const okOf = (t: Track) => t.filled >= t.slots || (t.pool ?? 0) >= t.slots;
          const ready = ts.filter(okOf);
          return (
            <section key={g} className="ai-group">
              {groups.length > 1 && <h3>{g}</h3>}
              <div className="ai-subjects">
                {ts.map((t) => {
                  const ok = okOf(t);
                  return (
                    <button
                      key={t.paper}
                      className={`btn subj ${ok ? "" : "disabled"}`}
                      disabled={!ok || !!busy}
                      onClick={() => go([t], `${exam.name} AI 모의고사 ${t.subject}`)}
                    >
                      {t.subject}
                      <small>
                        {ok
                          ? t.pool
                            ? `${t.slots}문항 · 문제 은행 ${t.pool.toLocaleString()}개`
                            : `${t.slots}문항 · 후보 ${t.active}개`
                          : `준비 중 ${Math.round((t.filled / t.slots) * 100)}%`}
                      </small>
                    </button>
                  );
                })}
                {ready.length > 1 && (
                  <button
                    className="btn primary subj"
                    disabled={!!busy}
                    onClick={() => go(ready, `${exam.name} AI 모의고사 ${g} 전 과목`)}
                  >
                    전 과목
                    <small>{ready.reduce((n, t) => n + t.slots, 0)}문항</small>
                  </button>
                )}
              </div>
            </section>
          );
        })
      )}
      <p className="muted ai-note">
        AI가 만든 문항이라 오류가 있을 수 있어요. AI가 정답을 보지 않고 다시 풀어 답이 같을 때만 실어요.
      </p>
    </div>
  );
}
