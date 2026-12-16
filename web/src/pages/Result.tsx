import { setTrackExam } from "../track";
import { useEffect, useMemo, useState } from "react";
import { CIRCLED, answerLabel, loadPaper } from "../data";
import { choicesOf, groupNameOf } from "../exams";
import { getSession, markedItems, newSession, toggleMark } from "../store";
import { navigate } from "../router";
import { ExplanationPanel, QuestionImage } from "../QuestionView";
import Talk, { useTalkVisible } from "../talk/Talk";
import AiFeedback, { isAiItem } from "../talk/AiFeedback";
import { AiHitBadge, AiHitsFor } from "../hits";
import { HotQuestions } from "../talk/Feed";
import { AdSlot, SupportCoffee } from "../monetization";
import SlopAd from "../SlopAd";
import type { Paper } from "../types";

/** 채점이 끝난 뒤: 이 시험지 문항 중 다른 수험생 반응이 모인 곳 (이야기를 숨겼으면 안 보임) */
function ResultTalk({ paperIds }: { paperIds: string[] }) {
  const [visible] = useTalkVisible();
  if (!visible || paperIds.every(isAiItem)) return null;
  return (
    <HotQuestions
      className="talk hot result-talk"
      papers={paperIds}
      limit={5}
      title="💬 이 시험지에서 다른 수험생들이 반응한 문항"
      footer={
        <a className="link-btn" href="#/talk">
          수험생 이야기 모두 보기 →
        </a>
      }
    />
  );
}

function fmtMin(sec: number) {
  const m = Math.floor(sec / 60);
  return `${m}분 ${Math.floor(sec % 60)}초`;
}

export default function Result({ id }: { id: string }) {
  const s = getSession(id);
  useEffect(() => setTrackExam(s?.exam), [s?.exam]);
  const [papers, setPapers] = useState<Map<string, Paper> | null>(null);
  const [onlyWrong, setOnlyWrong] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [marks, setMarks] = useState(() => new Set(markedItems().map((r) => `${r.paperId}#${r.no}`)));
  const flip = (ref: { paperId: string; no: number }) => {
    const on = toggleMark(ref);
    setMarks((m) => {
      const n = new Set(m);
      const k = `${ref.paperId}#${ref.no}`;
      if (on) n.add(k);
      else n.delete(k);
      return n;
    });
  };

  useEffect(() => {
    if (!s) return;
    Promise.all(
      [...new Set(s.items.map((r) => r.paperId))].map(loadPaper),
    ).then((ps) => setPapers(new Map(ps.map((p) => [p.id, p]))));
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    if (!s || !papers) return [];
    return s.items.map((r, i) => {
      const p = papers.get(r.paperId)!;
      const q = p.questions.find((x) => x.no === r.no)!;
      const mine = s.answers[i];
      return {
        i,
        ref: r,
        paper: p,
        q,
        mine,
        ok: mine !== undefined && q.answer.includes(mine),
      };
    });
  }, [s, papers]);

  if (!s) return <div className="center">기록을 찾을 수 없습니다.</div>;
  if (!papers) return <div className="skeleton tall" />;

  const correct = rows.filter((r) => r.ok).length;
  const score = Math.round((correct / rows.length) * 1000) / 10;
  const bySubj = [...new Set(rows.map((r) => r.paper.subject))].map((sub) => {
    const rs = rows.filter((r) => r.paper.subject === sub);
    return { sub, n: rs.length, c: rs.filter((r) => r.ok).length };
  }).filter((x) => x.n);
  const wrong = rows.filter((r) => !r.ok);

  return (
    <div className="result">
      <div className="exam-bar">
        <button className="btn ghost sm" onClick={() => navigate(`/x/${s.exam ?? "psat"}`)}>
          ← 처음으로
        </button>
        <div className="exam-title">{s.title} · 채점 결과</div>
      </div>

      <section className="score-card">
        <div className="score">
          <span className="big">{score}</span>
          <span>점</span>
        </div>
        <div className="score-meta">
          <div>
            {correct} / {rows.length} 정답 · 풀이 시간 {fmtMin(s.elapsedSec)}
            {s.timeLimitSec > 0 && ` (제한 ${s.timeLimitSec / 60}분)`}
          </div>
          <div className="subj-scores">
            {bySubj.map((x) => (
              <div key={x.sub} className="subj-score">
                <span>{x.sub}</span>
                <div className="bar">
                  <i style={{ width: `${(x.c / x.n) * 100}%` }} />
                </div>
                <span>
                  {x.c}/{x.n}
                </span>
              </div>
            ))}
          </div>
        </div>
        {wrong.length > 0 && (
          <button
            className="btn primary"
            onClick={() => {
              const ns = newSession({
                title: `${s.title} 오답 다시 풀기`,
                mode: "practice",
                items: wrong.map((r) => r.ref),
                timeLimitSec: 0,
              });
              navigate(`/exam/${ns.id}`);
            }}
          >
            틀린 {wrong.length}문항 다시 풀기
          </button>
        )}
      </section>

      <SlopAd />
      <AdSlot slot="result-top" />

      <ResultTalk paperIds={[...new Set(s.items.map((r) => r.paperId))]} />

      <div className="row between list-head">
        <strong>문항별 결과</strong>
        <label className="check">
          <input
            type="checkbox"
            checked={onlyWrong}
            onChange={(e) => setOnlyWrong(e.target.checked)}
          />{" "}
          틀린 문제만
        </label>
      </div>

      <ul className="result-list">
        {rows
          .filter((r) => !onlyWrong || !r.ok)
          .map((r) => (
            <li key={r.i} className={r.ok ? "ok" : "no"}>
              <div className="result-line">
              <button
                className="result-row"
                onClick={() => setOpen(open === r.i ? null : r.i)}
                aria-expanded={open === r.i}
              >
                <span className="mark">{r.ok ? "○" : "✕"}</span>
                <span className="rn">문 {r.i + 1}</span>
                <span className="muted src">
                  {r.paper.ai
                    ? `AI 모의고사 ${r.paper.subject}`
                    : `${r.paper.year} ${groupNameOf(r.paper)} ${r.paper.subject} ${r.q.orig ?? r.q.no}번`}
                </span>
                <span className="ans">
                  내 답 {r.mine ? CIRCLED[r.mine - 1] : "–"} · 정답{" "}
                  {answerLabel(r.q.answer, choicesOf(r.paper))}
                </span>
              </button>
              <button
                className={`flag sm ${marks.has(`${r.ref.paperId}#${r.ref.no}`) ? "on" : ""}`}
                onClick={() => flip(r.ref)}
                aria-pressed={marks.has(`${r.ref.paperId}#${r.ref.no}`)}
                aria-label={`문 ${r.i + 1} 다시 보기 체크`}
                title="나중에 다시 볼 문항으로 체크"
              >
                ⚑
              </button>
              </div>
              {open === r.i && (
                <div className="result-detail">
                  <QuestionImage
                    item={r.ref}
                    no={r.paper.ai ? r.i + 1 : undefined}
                    ink
                    choice={{ selected: r.mine, correct: r.q.answer }}
                  />
                  <ExplanationPanel item={r.ref} answer={r.q.answer} />
                  {r.paper.ai ? <AiHitBadge hit={r.q.hit} /> : <AiHitsFor paperId={r.ref.paperId} no={r.ref.no} />}
                  {isAiItem(r.ref.paperId) && <AiFeedback paperId={r.ref.paperId} no={r.ref.no} />}
                  <Talk target={`q:${r.ref.paperId}:${r.ref.no}`} title="이 문제 이야기" />
                </div>
              )}
            </li>
          ))}
      </ul>
      <SupportCoffee />
    </div>
  );
}
