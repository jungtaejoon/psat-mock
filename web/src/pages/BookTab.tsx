import { useEffect, useMemo, useState } from "react";
import type { ExamDef } from "../exams";

/** 시험 화면의 "교재" 탭: 과목마다 단원별로 쓴 교재의 차례. 장을 누르면 읽기 페이지(/book/<과목>/<장>/)로 간다.
 *  데이터는 배포 때 build-seo.mjs 가 만든 data/book/*.json (출제 비중은 그때의 기출로 다시 계산한 값) */
type FamRef = { fam: string; subjects: string[]; written: number; total: number };
type Chapter = { no: number; title: string; lead: string; n: number; share: number; star: number; up: boolean; down: boolean; url: string | null };
type Book = { fam: string; n: number; minY: number; maxY: number; total: number; written: number; recent: boolean; chapters: Chapter[] };

let indexP: Promise<Record<string, FamRef[]>> | null = null;
const loadIndex = () =>
  (indexP ??= fetch("./data/book/index.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})) as Promise<Record<string, FamRef[]>>);
const cache = new Map<string, Promise<Book | null>>();
const loadBook = (fam: string) => {
  if (!cache.has(fam))
    cache.set(fam, fetch(`./data/book/${encodeURIComponent(fam)}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return cache.get(fam)!;
};

const CHIPS = 8;
const nameOf = (f: FamRef) => (f.subjects.length === 1 && f.subjects[0] !== f.fam ? f.subjects[0] : f.fam);

export default function BookTab({ exam }: { exam: ExamDef }) {
  const [fams, setFams] = useState<FamRef[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [book, setBook] = useState<Book | null | undefined>(undefined);
  const [order, setOrder] = useState<"toc" | "share">("toc");

  useEffect(() => {
    loadIndex().then((ix) => {
      const list = ix[exam.id] ?? [];
      setFams(list);
      setSel(list[0]?.fam ?? null);
    });
  }, [exam.id]);
  useEffect(() => {
    if (!sel) return;
    setBook(undefined);
    loadBook(sel).then(setBook);
  }, [sel]);

  const rows = useMemo(() => {
    if (!book) return [];
    return order === "toc" ? book.chapters : [...book.chapters].sort((a, b) => b.share - a.share || a.no - b.no);
  }, [book, order]);

  if (!fams) return <div className="skeleton tall" />;
  if (!fams.length) return <p className="muted empty">이 시험의 교재는 준비 중이에요.</p>;
  const max = book ? Math.max(...book.chapters.map((c) => c.share), 1) : 1;

  return (
    <div className="book">
      <p className="trend-lead">
        시험 범위를 단원별로 한 장씩 정리한 교재예요. 장마다 <strong>개념 설명 · 시험에 나오는 포인트 · 자주 틀리는 함정 · 확인 문제</strong>가
        있어요. 과목을 고르세요.
      </p>
      <div className="chips trend-fams" role="tablist">
        {fams.slice(0, CHIPS).map((f) => (
          <button key={f.fam} role="tab" aria-selected={sel === f.fam} className={`chip${sel === f.fam ? " on" : ""}`} onClick={() => setSel(f.fam)}>
            {nameOf(f)}
          </button>
        ))}
      </div>
      {fams.length > CHIPS && (
        <label className="subj-pick trend-pick">
          다른 과목{" "}
          <select value={sel ?? ""} onChange={(e) => setSel(e.target.value)}>
            {fams.map((f) => (
              <option key={f.fam} value={f.fam}>
                {nameOf(f)}
              </option>
            ))}
          </select>
        </label>
      )}

      {book === undefined ? (
        <div className="skeleton tall" />
      ) : book === null ? (
        <p className="muted empty">교재를 불러오지 못했어요.</p>
      ) : (
        <>
          <div className="book-head">
            <div>
              <strong>{book.fam} 교재</strong>{" "}
              <span className="muted">
                {book.total}장{book.written < book.total && ` 중 ${book.written}장 공개`}
                {book.n > 0 && ` · 기출 ${book.n.toLocaleString()}문항(${book.minY}~${book.maxY}) 기준`}
              </span>
            </div>
            {book.n > 0 && (
              <div className="seg" role="group" aria-label="장 순서">
                <button className={order === "toc" ? "on" : ""} onClick={() => setOrder("toc")}>
                  차례순
                </button>
                <button className={order === "share" ? "on" : ""} onClick={() => setOrder("share")}>
                  많이 나온 순
                </button>
              </div>
            )}
          </div>
          <ol className="book-list">
            {rows.map((c) => {
              const inner = (
                <>
                  <span className="no">{c.no}장</span>
                  <span className="main">
                    <strong>{c.title}</strong>
                    <small>{c.url ? c.lead : "준비 중"}</small>
                  </span>
                  {book.n > 0 && (
                    <span className="share">
                      <span className="bar" style={{ width: `${Math.max(4, (100 * c.share) / max)}%` }} />
                      <span>
                        {c.share}%{c.up && <em className="up"> ▲</em>}
                        {c.down && <em className="down"> ▼</em>}
                      </span>
                    </span>
                  )}
                </>
              );
              return (
                <li key={c.no}>
                  {c.url ? (
                    <a href={c.url}>{inner}</a>
                  ) : (
                    <div className="soon" aria-disabled="true">
                      {inner}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          <p className="muted trend-note">
            %는 이 과목 기출에서 그 단원이 차지한 비중{book.recent && ", ▲▼는 최근 3년 비중이 전체보다 1.5%p 이상 늘거나 줄어든 단원"}이에요. 교재는
            AI(Claude)가 기출의 출제 내용을 바탕으로 쓰고 다른 AI 검수자가 기출·시행 법령과 대조해 고쳤어요. 공식 교재가 아니며 오류가 있을 수
            있어요.
          </p>
          <p className="trend-more">
            <a href={`/book/${encodeURIComponent(book.fam)}/`}>{book.fam} 교재 차례 페이지로 →</a>
          </p>
        </>
      )}
    </div>
  );
}
