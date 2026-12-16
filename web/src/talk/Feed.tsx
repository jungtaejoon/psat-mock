/**
 * 수험생 이야기 모아 보기 (#/talk, #/talk/<시험>): 시험·연도·문항에 달린 댓글을 한곳에서 최신순으로,
 * 그리고 최근 30일 반응이 많은 문항. 시험 화면(#/exam)에는 어떤 링크·알림도 넣지 않는다.
 * TalkPreview 는 첫 화면·시험 홈에 최근 이야기 몇 개를 보여 준다(화면에 보일 때만 불러옴).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { loadIndex } from "../data";
import { EXAMS, examOf, getExam, groupNameOf } from "../exams";
import { navigate } from "../router";
import { QuestionImage } from "../QuestionView";
import type { PaperMeta } from "../types";
import Talk, { ago, useTalkVisible } from "./Talk";
import { MOODS, deleteComment, friendlyError, hotTargets, recentComments, reportComment, type FeedComment, type HotTarget } from "./api";

interface Place {
  exam: string;
  label: string;
  /** 문항이면 문제지·번호 (펼쳐서 문제와 이야기를 본다) */
  q?: { paperId: string; no: number; orig?: number };
}

function usePapers(): Map<string, PaperMeta> | null {
  const [m, setM] = useState<Map<string, PaperMeta> | null>(null);
  useEffect(() => {
    loadIndex().then((ps) => setM(new Map(ps.map((p) => [p.id, p])))).catch(() => setM(new Map()));
  }, []);
  return m;
}

function placeOf(target: string, papers: Map<string, PaperMeta> | null): Place | null {
  const [k, a, b, c] = target.split(":");
  if (k === "x") return getExam(a) ? { exam: a, label: `${getExam(a)!.name} 전체` } : null;
  if (k === "y") {
    const ex = getExam(a);
    if (!ex) return null;
    const g = decodeURIComponent(b || "-");
    return { exam: a, label: `${ex.name} ${c}년${g && g !== "-" ? ` ${ex.groupLabels?.[g] ?? g}` : ""}` };
  }
  if (k === "q") {
    const p = papers?.get(a);
    if (!p) return null;
    return {
      exam: examOf(p).id,
      label: `${examOf(p).name} ${p.year} ${groupNameOf(p)} ${p.subject} ${b}번`,
      q: { paperId: a, no: Number(b) },
    };
  }
  return null;
}

/** 한 문항: 펼치면 문제와 그 문항 이야기 (반응·댓글 달기) */
function QuestionPeek({ q, label }: { q: NonNullable<Place["q"]>; label: string }) {
  return (
    <div className="peek">
      <QuestionImage item={{ paperId: q.paperId, no: q.no }} />
      <Talk key={`${q.paperId}:${q.no}`} target={`q:${q.paperId}:${q.no}`} title={`${label} 이야기`} />
    </div>
  );
}

function PlaceLink({ place, open, onToggle }: { place: Place; open: boolean; onToggle: () => void }) {
  if (place.q)
    return (
      <button className="place" onClick={onToggle} aria-expanded={open}>
        📄 {place.label} <span className="muted">{open ? "접기" : "문제 보기"}</span>
      </button>
    );
  return (
    <a className="place" href={`#/x/${place.exam}`} onClick={(e) => (e.preventDefault(), navigate(`/x/${place.exam}`))}>
      📚 {place.label}
    </a>
  );
}

export function FeedList({ examId, limit = 20, compact = false }: { examId?: string; limit?: number; compact?: boolean }) {
  const papers = usePapers();
  const examPapers = useMemo(
    () => (examId && papers ? [...papers.values()].filter((p) => examOf(p).id === examId).map((p) => p.id) : undefined),
    [examId, papers],
  );
  const [items, setItems] = useState<FeedComment[] | null>(null);
  const [more, setMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (examId && !examPapers) return;
    setItems(null);
    recentComments({ examId, papers: examPapers, limit })
      .then((cs) => {
        setItems(cs);
        setMore(cs.length === limit);
      })
      .catch(() => setItems([]));
  }, [examId, examPapers, limit]);

  const loadMore = () => {
    const last = items?.[items.length - 1];
    if (!last) return;
    recentComments({ examId, papers: examPapers, limit, before: last.created_at })
      .then((cs) => {
        setItems((xs) => [...(xs ?? []), ...cs]);
        setMore(cs.length === limit);
      })
      .catch((e) => setMsg(friendlyError(e)));
  };

  if (items === null) return <div className="skeleton" style={{ height: compact ? 60 : 120 }} />;
  if (!items.length)
    return <p className="muted talk-empty">아직 남긴 이야기가 없어요. 문제를 풀고 정답을 확인한 뒤나 시험 홈의 "수험생 이야기"에서 첫 의견을 남겨 보세요.</p>;

  return (
    <>
      {msg && <p className="talk-msg">{msg}</p>}
      <ul className={`comments feed ${compact ? "compact" : ""}`}>
        {items.map((c) => {
          const place = placeOf(c.target, papers);
          const m = MOODS.find((x) => x.k === c.mood);
          return (
            <li key={c.id}>
              {place && !compact && <PlaceLink place={place} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} />}
              {place && compact && (
                <a className="place" href={place.q ? `#/talk/${place.exam}` : `#/x/${place.exam}`}>
                  {place.q ? "📄" : "📚"} {place.label}
                </a>
              )}
              <div className="c-meta">
                <b>{c.author_name}</b>
                {m && (
                  <span className="c-mood" title={m.label}>
                    {m.e} {m.label}
                  </span>
                )}
                <span className="muted">{ago(c.created_at)}</span>
                {!compact && (
                  <span className="c-act">
                    {c.mine ? (
                      <button
                        className="link-btn"
                        onClick={async () => {
                          await deleteComment(c.id).catch((e) => setMsg(friendlyError(e)));
                          setItems((xs) => xs?.filter((x) => x.id !== c.id) ?? null);
                        }}
                      >
                        삭제
                      </button>
                    ) : (
                      <button
                        className="link-btn"
                        onClick={async () => {
                          await reportComment(c.id).catch(() => undefined);
                          setMsg("신고했어요. 여러 명이 신고하면 자동으로 가려져요.");
                        }}
                      >
                        신고
                      </button>
                    )}
                  </span>
                )}
              </div>
              <p className={`c-body ${compact ? "clamp" : ""}`}>{c.body}</p>
              {open === c.id && place?.q && <QuestionPeek q={place.q} label={place.label} />}
            </li>
          );
        })}
      </ul>
      {more && !compact && (
        <button className="btn ghost sm more" onClick={loadMore}>
          이전 이야기 더 보기
        </button>
      )}
    </>
  );
}

/** 최근 30일 반응·댓글이 많은 문항 (시험 전체·연도 대상은 빼고 문항만) */
export function HotQuestions({ examId, papers: only, limit = 8, title, footer, className = "hot" }: { examId?: string; papers?: string[]; limit?: number; title?: string; footer?: ReactNode; className?: string }) {
  const papers = usePapers();
  const [hot, setHot] = useState<HotTarget[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    hotTargets().then(setHot).catch(() => setHot([]));
  }, []);
  const onlySet = useMemo(() => (only ? new Set(only) : null), [only]);
  const rows = useMemo(() => {
    if (!hot || !papers) return null;
    return hot
      .filter((h) => h.target.startsWith("q:"))
      .map((h) => ({ h, place: placeOf(h.target, papers) }))
      .filter((r) => r.place && (!examId || r.place.exam === examId) && (!onlySet || onlySet.has(r.place.q!.paperId)))
      .slice(0, limit);
  }, [hot, papers, examId, onlySet, limit]);
  if (!rows) return only ? null : <div className="skeleton" style={{ height: 60 }} />;
  if (!rows.length) return only ? null : <p className="muted talk-empty">최근 30일 동안 반응이 모인 문항이 아직 없어요.</p>;
  return (
    <div className={className}>
      {title && <h3>{title}</h3>}
      <ul>
        {rows.map(({ h, place }) => (
          <li key={h.target}>
            <button className="hot-row" onClick={() => setOpen(open === h.target ? null : h.target)} aria-expanded={open === h.target}>
              <span className="hot-label">{place!.label}</span>
              <span className="hot-counts">
                {MOODS.filter((m) => h.counts[m.k]).map((m) => (
                  <span key={m.k} title={m.label}>
                    {m.e}
                    <b>{h.counts[m.k]}</b>
                  </span>
                ))}
                {h.counts.comment ? (
                  <span title="댓글">
                    💬<b>{h.counts.comment}</b>
                  </span>
                ) : null}
              </span>
            </button>
            {open === h.target && <QuestionPeek q={place!.q!} label={place!.label} />}
          </li>
        ))}
      </ul>
      {footer}
    </div>
  );
}

/** 첫 화면·시험 홈용 미리 보기: 화면에 들어올 때 불러온다. 이야기를 숨긴 사람에게는 링크만 */
export function TalkPreview({ examId, limit = 3 }: { examId?: string; limit?: number }) {
  const [visible] = useTalkVisible();
  const box = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!box.current || seen) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "200px" });
    io.observe(box.current);
    return () => io.disconnect();
  }, [seen]);
  const href = examId ? `/talk/${examId}` : "/talk";
  return (
    <section className="talk-preview" ref={box}>
      <div className="talk-head">
        <h3>💬 {examId ? "이 시험 최근 이야기" : "수험생 이야기"}</h3>
        <a className="link-btn" href={`#${href}`} onClick={(e) => (e.preventDefault(), navigate(href))}>
          모두 보기 →
        </a>
      </div>
      {visible && seen && <FeedList examId={examId} limit={limit} compact />}
    </section>
  );
}

export default function TalkPage({ examId }: { examId?: string }) {
  const [tab, setTab] = useState<"new" | "hot">("new");
  const exam = examId ? getExam(examId) : undefined;
  const live = EXAMS.filter((e) => e.status === "live");
  const go = (id?: string) => navigate(id ? `/talk/${id}` : "/talk");
  useEffect(() => {
    document.title = `${exam ? exam.name + " " : ""}수험생 이야기 - 올테스트`;
  }, [exam]);
  return (
    <div className="home-wrap">
      <div className="home talk-page">
        <nav className="crumb">
          <a href="#/" onClick={(e) => (e.preventDefault(), navigate(exam ? `/x/${exam.id}` : "/"))}>
            ← {exam ? `${exam.name} 시험 홈` : "전체 시험"}
          </a>
        </nav>
        <header className="hero">
          <h1>{exam ? `${exam.name} ` : ""}수험생 이야기</h1>
          <p>
            다른 수험생들이 문제와 시험에 남긴 이야기와 반응이에요. 문항 이야기는 눌러서 문제와 함께 볼 수 있어요.
            <br />
            <span className="muted">시험을 푸는 동안에는 보이지 않아요. 연습 모드에서 정답을 확인한 뒤나 채점 결과에서 이야기를 남길 수 있어요.</span>
          </p>
        </header>
        <div className="chips-row" role="group" aria-label="시험 고르기">
          <button className={!examId ? "chip on" : "chip"} onClick={() => go()}>
            전체
          </button>
          {live.map((e) => (
            <button key={e.id} className={examId === e.id ? "chip on" : "chip"} onClick={() => go(e.id)}>
              {e.name}
            </button>
          ))}
        </div>
        <nav className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === "new"} className={tab === "new" ? "on" : ""} onClick={() => setTab("new")}>
            최신 이야기
          </button>
          <button role="tab" aria-selected={tab === "hot"} className={tab === "hot" ? "on" : ""} onClick={() => setTab("hot")}>
            반응 많은 문항
          </button>
        </nav>
        <section className="panel">
          {tab === "new" ? <FeedList key={examId ?? "all"} examId={examId} /> : <HotQuestions key={examId ?? "all"} examId={examId} limit={20} />}
        </section>
        {exam && (
          <section className="panel">
            <Talk key={exam.id} target={`x:${exam.id}`} title={`${exam.name} 전체에 이야기 남기기`} big />
          </section>
        )}
      </div>
    </div>
  );
}
