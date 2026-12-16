/**
 * AI 적중 문항 (pipeline/hits.py 가 만든 data/hits/)
 * - 실제 기출 문항: 그 시험 '전에' 만든 AI 문항 중 비슷한 것을 선택적으로 펼쳐 본다 (채점 후·연습 모드 정답 확인 후에만)
 * - AI 문항: 만든 뒤 실제 시험에 비슷한 문제가 나왔으면 '예측 적중' 배지
 * - #/hits: 적중 기록 페이지
 */
import { useEffect, useState } from "react";
import { QuestionImage } from "./QuestionView";
import { loadIndex, loadPaper } from "./data";
import { getExam, groupNameOf } from "./exams";
import { navigate } from "./router";
import type { PaperMeta } from "./types";

export interface Hit {
  p: string; // AI 문제지
  n: number; // AI 문항 번호
  s: number; // 유사도 0~1
  c: string; // AI 문항 만든 날
}
interface HitsIndex {
  updated: string;
  min: number;
  papers: Record<string, { pub: string; held: string; n: number; best: number }>;
  top: (Hit & { real: string; no: string; pub: string; held: string })[];
  history: { paper: string; pub: string; held: string; fam: string; n: number; hit: number; near: number; avg: number }[];
}

let ixP: Promise<HitsIndex | null> | null = null;
export function loadHits(): Promise<HitsIndex | null> {
  ixP ??= fetch("./data/hits/index.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return ixP;
}
const paperHits = new Map<string, Promise<Record<string, Hit[]>>>();
function loadPaperHits(id: string) {
  if (!paperHits.has(id))
    paperHits.set(
      id,
      fetch(`./data/hits/${encodeURIComponent(id)}.json`)
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({})),
    );
  return paperHits.get(id)!;
}

export const pct = (s: number) => `${Math.round(s * 100)}%`;
export function level(s: number) {
  return s >= 0.85 ? "거의 같은 문제" : s >= 0.7 ? "같은 쟁점" : s >= 0.6 ? "비슷한 내용" : "비슷한 주제";
}
function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

/** 실제 기출 문항 아래: 시험 전에 만든 비슷한 AI 문항 (누르면 펼침) */
export function AiHitsFor({ paperId, no }: { paperId: string; no: number }) {
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [held, setHeld] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (paperId.startsWith("ai-")) return;
    loadHits().then((ix) => {
      const meta = ix?.papers[paperId];
      if (!meta) return;
      setHeld(meta.held);
      loadPaperHits(paperId).then((h) => setHits(h[String(no)] ?? null));
    });
  }, [paperId, no]);
  if (!hits?.length) return null;
  return (
    <div className="ai-hits">
      <button type="button" className="ai-hits-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        🎯 이 문제, AI가 시험 전에 비슷하게 냈어요 · 유사도 {pct(hits[0].s)}
        <span className="muted"> {open ? "접기" : "보기"}</span>
      </button>
      {open && (
        <ul>
          {hits.map((h) => (
            <li key={`${h.p}#${h.n}`}>
              <p className="ai-hits-meta">
                <b>유사도 {pct(h.s)}</b> · {level(h.s)} · AI가 {h.c}에 만든 문항
                {held && h.c < held ? ` (시험 ${daysBetween(h.c, held)}일 전)` : ""}
              </p>
              <QuestionImage item={{ paperId: h.p, no: h.n }} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** AI 문항: 만든 뒤 실제 시험에 비슷한 문제가 나왔으면 배지 */
export function AiHitBadge({ hit }: { hit?: { s: number; real: string; held: string } }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    if (!hit) return;
    const [pid, no] = hit.real.split("#");
    loadPaper(pid)
      .then((p) => setLabel(`${p.year} ${getExam(p.exam ?? "psat")?.name ?? ""} ${p.subject} ${no}번`))
      .catch(() => setLabel(hit.real));
  }, [hit]);
  if (!hit) return null;
  return (
    <p className="ai-hit-badge">
      🎯 예측 적중 · 이 AI 문항을 만든 뒤 치러진 <b>{label || "실제 시험"}</b>에 비슷한 문제가 나왔어요 (유사도 {pct(hit.s)})
    </p>
  );
}

/** #/hits — AI 적중 기록 */
export function HitsPage() {
  const [ix, setIx] = useState<HitsIndex | null | undefined>(undefined);
  const [meta, setMeta] = useState<Map<string, PaperMeta>>(new Map());
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    loadHits().then(setIx);
    loadIndex().then((ps) => setMeta(new Map(ps.map((p) => [p.id, p]))));
  }, []);
  const name = (id: string) => {
    const p = meta.get(id);
    return p ? `${p.year} ${getExam(p.exam ?? "psat")?.name ?? ""} ${groupNameOf(p)} ${p.subject}` : id;
  };
  const hist = ix?.history ?? [];
  const top = (ix?.top ?? []).filter((t) => t.s >= 0.6);
  return (
    <div className="home-wrap">
      <div className="home hits-page">
        <header className="hub-hero">
          <p className="eyebrow">AI 모의고사 · 적중 기록</p>
          <h1>
            AI가 <em>시험 전에</em> 낸 문제, 실제로 나왔을까?
          </h1>
          <p className="lede">
            AI 모의고사 문항은 만든 날짜가 모두 기록돼 있어요. 새 기출이 공개되면, 그 시험일보다 먼저 만든 AI 문항과 실제 문제를
            비교해 유사도를 매깁니다. 시험 뒤에 만든 문항은 비교에 넣지 않아요.
          </p>
        </header>
        {ix === undefined ? (
          <p className="muted">불러오는 중…</p>
        ) : !hist.length ? (
          <p className="hits-empty">
            아직 비교할 새 시험이 없어요. AI 문항을 만든 뒤 치러진 시험의 기출이 공개되면 여기에 자동으로 적중 기록이 쌓여요.
          </p>
        ) : (
          <>
            <section>
              <h2>시험별 적중률</h2>
              <table className="hits-table">
                <thead>
                  <tr>
                    <th>시험</th>
                    <th>시험일</th>
                    <th>적중 (유사도 60%↑)</th>
                    <th>비슷한 문항 (50%↑)</th>
                  </tr>
                </thead>
                <tbody>
                  {[...hist].reverse().map((h) => (
                    <tr key={h.paper}>
                      <td>{name(h.paper)}</td>
                      <td>{h.held}</td>
                      <td>
                        {Math.round(h.hit * h.n)} / {h.n}문항 ({pct(h.hit)})
                      </td>
                      <td>{pct(h.near)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            {top.length > 0 && (
              <section>
                <h2>유사도 높은 적중 문항</h2>
                <ul className="hits-list">
                  {top.slice(0, 30).map((t) => {
                    const k = `${t.real}#${t.no}`;
                    return (
                      <li key={k}>
                        <button type="button" className="ai-hits-btn" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
                          <b>{pct(t.s)}</b> {level(t.s)} · {name(t.real)} {t.no}번 ← AI가 {t.c}에 만든 문항
                        </button>
                        {open === k && (
                          <div className="hits-pair">
                            <div>
                              <p className="ai-hits-meta">실제 기출 (시험일 {t.held})</p>
                              <QuestionImage item={{ paperId: t.real, no: Number(t.no) }} />
                            </div>
                            <div>
                              <p className="ai-hits-meta">AI 문항 ({t.c} 생성)</p>
                              <QuestionImage item={{ paperId: t.p, no: t.n }} />
                            </div>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </>
        )}
        <p>
          <button type="button" className="btn" onClick={() => navigate("/")}>
            ← 처음으로
          </button>
        </p>
      </div>
    </div>
  );
}
