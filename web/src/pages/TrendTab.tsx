import { useEffect, useState } from "react";
import type { ExamDef } from "../exams";

/** 시험 화면의 "출제 경향" 탭: 기출을 단원별로 나눠 센 출제 비중과 최근 3년 변화.
 *  데이터는 배포 때 build-seo.mjs 가 만든 data/trend/*.json (검색용 /trend/<과목>/ 페이지와 같은 계산) */
type FamRef = { fam: string; n: number; subjects: string[] };
type Row = { name: string; desc: string; n: number; share: number; rshare: number | null; byYear: number[] };
type Mix = { id: string; name: string; n: number }[];
type Trend = {
  fam: string;
  exams: string[];
  subjects: string[];
  minY: number;
  maxY: number;
  n: number;
  recent: { from: number; n: number; mix?: Mix | null } | null;
  mix?: Mix | null;
  years: number[];
  rows: Row[];
  examples: { unit: string; items: { url: string; label: string; stem: string }[] }[];
};

let indexP: Promise<Record<string, FamRef[]>> | null = null;
const loadIndex = () =>
  (indexP ??= fetch("./data/trend/index.json").then((r) => (r.ok ? r.json() : {})).catch(() => ({})) as Promise<Record<string, FamRef[]>>);
const cache = new Map<string, Promise<Trend | null>>();
const loadTrend = (fam: string) => {
  if (!cache.has(fam))
    cache.set(fam, fetch(`./data/trend/${encodeURIComponent(fam)}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null));
  return cache.get(fam)!;
};

const UP = 1.5;
const CHIPS = 8;
const nameOf = (f: FamRef) => (f.subjects.length === 1 && f.subjects[0] !== f.fam ? f.subjects[0] : f.fam);
const delta = (r: Row) => (r.rshare == null ? 0 : r.rshare - r.share);

export default function TrendTab({ exam }: { exam: ExamDef }) {
  const [fams, setFams] = useState<FamRef[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [data, setData] = useState<Trend | null | undefined>(undefined);

  useEffect(() => {
    loadIndex().then((ix) => {
      const list = ix[exam.id] ?? [];
      setFams(list);
      setSel(list[0]?.fam ?? null);
    });
  }, [exam.id]);
  useEffect(() => {
    if (!sel) return;
    setData(undefined);
    loadTrend(sel).then(setData);
  }, [sel]);

  if (!fams) return <div className="skeleton tall" />;
  if (!fams.length) return <p className="muted empty">이 시험은 출제 경향 분석을 준비 중이에요.</p>;

  const top = data?.rows.slice(0, 3) ?? [];
  const ups = data ? data.rows.filter((r) => delta(r) >= UP).sort((a, b) => delta(b) - delta(a)).slice(0, 3) : [];
  const downs = data ? data.rows.filter((r) => delta(r) <= -UP).sort((a, b) => delta(a) - delta(b)).slice(0, 3) : [];
  const max = data?.rows[0]?.share || 1;

  return (
    <div className="trend">
      <p className="trend-lead">
        기출을 단원별로 나눠 세어 본 <strong>출제 비중</strong>과 <strong>최근 3년 변화</strong>예요. 과목을 고르세요.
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

      {data === undefined ? (
        <div className="skeleton tall" />
      ) : data === null ? (
        <p className="muted empty">출제 경향을 불러오지 못했어요.</p>
      ) : (
        <>
          <div className="trend-summary">
            <div className="trend-stat">
              <b>{data.n.toLocaleString()}</b>
              <span>
                분석한 기출 문항
                <br />
                {data.minY}~{data.maxY}
                {data.mix && <> · {data.mix.length}개 시험 합산</>}
              </span>
            </div>
            <div className="trend-stat">
              <b>{data.rows.length}</b>
              <span>단원</span>
            </div>
            <div className="trend-stat">
              <b>{top.reduce((a, r) => a + r.share, 0).toFixed(0)}%</b>
              <span>상위 3단원 비중</span>
            </div>
          </div>

          <div className="trend-cards">
            <section className="trend-card">
              <h3>가장 많이 나온 단원</h3>
              <ol>
                {top.map((r) => (
                  <li key={r.name}>
                    <strong>{r.name}</strong> <span className="muted">{r.share}%</span>
                  </li>
                ))}
              </ol>
            </section>
            <section className="trend-card">
              <h3>
                최근 3년 변화{" "}
                {data.recent && (
                  <small className="muted">
                    {data.recent.from}~{data.maxY} · {data.recent.n}문항
                  </small>
                )}
              </h3>
              {data.recent?.mix && <MixNote fam={data.fam} recent={data.recent} examId={exam.id} />}
              {!data.recent ? (
                <p className="muted">최근 문항이 적어 따로 계산하지 않았어요.</p>
              ) : ups.length + downs.length === 0 ? (
                <p className="muted">전체 기간과 단원별 비중이 크게 다르지 않아요.</p>
              ) : (
                <ul className="trend-delta">
                  {ups.map((r) => (
                    <li key={r.name} className="up">
                      ▲ {r.name} <span>{r.share}% → {r.rshare}%</span>
                    </li>
                  ))}
                  {downs.map((r) => (
                    <li key={r.name} className="down">
                      ▼ {r.name} <span>{r.share}% → {r.rshare}%</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <h3 className="trend-h">단원별 출제 비중</h3>
          {data.recent?.mix && <MixNote fam={data.fam} recent={data.recent} examId={exam.id} compact />}
          <div className="trend-table">
            <table>
              <thead>
                <tr>
                  <th className="l">단원</th>
                  <th>비중</th>
                  {data.recent && <th>최근 3년</th>}
                  {data.years.map((y) => (
                    <th key={y} className="yr">
                      {String(y).slice(2)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => {
                  const d = delta(r);
                  return (
                    <tr key={r.name}>
                      <td className="l">
                        <strong>{r.name}</strong>
                        {r.desc && <small>{r.desc}</small>}
                      </td>
                      <td className="share">
                        <span className="bar" style={{ width: `${Math.max(6, (100 * r.share) / max)}%` }} />
                        <span>{r.share}%</span>
                        <small>{r.n}문항</small>
                      </td>
                      {data.recent && (
                        <td className={d >= UP ? "up" : d <= -UP ? "down" : ""}>
                          {r.rshare}%{d >= UP ? " ▲" : d <= -UP ? " ▼" : ""}
                        </td>
                      )}
                      {r.byYear.map((n, i) => (
                        <td key={i} className="yr">
                          {n || ""}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted trend-note">
            오른쪽 숫자는 연도별 문항 수({data.years[0]}~{data.years[data.years.length - 1]}), ▲▼는 최근 3년 비중이 전체보다 1.5%p 이상
            늘거나 줄어든 단원이에요. {data.mix && `${data.mix.map((m) => `${m.name} ${m.n}`).join(" · ")}문항을 함께 셌어요. `}
            단원은 AI(Claude)가 문항마다 붙이고 올테스트가 세어 계산했어요. 새 기출이 공개되면 매일 다시 계산해요.
          </p>

          {data.examples.some((e) => e.items.length) && (
            <>
              <h3 className="trend-h">많이 나온 단원의 최근 기출</h3>
              {data.examples
                .filter((e) => e.items.length)
                .map((e) => (
                  <div key={e.unit} className="trend-ex">
                    <h4>{e.unit}</h4>
                    <ul>
                      {e.items.map((it) => (
                        <li key={it.url}>
                          <a href={it.url}>{it.label}</a>
                          {it.stem && <span className="muted"> — {it.stem}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
            </>
          )}
          <p className="trend-more">
            <a href={`/trend/${encodeURIComponent(data.fam)}/`}>공부 순서 제안까지 보기 →</a>
          </p>
        </>
      )}
    </div>
  );
}

/** 여러 시험을 합쳐 센 과목: 최근 3년 문항이 어느 시험에서 왔는지 (지금 보는 시험이 0이면 따로 알려 줌) */
function MixNote({ fam, recent, examId, compact }: { fam: string; recent: NonNullable<Trend["recent"]>; examId: string; compact?: boolean }) {
  const mix = recent.mix!;
  const mine = mix.find((m) => m.id === examId);
  const has = mix.filter((m) => m.n > 0).map((m) => m.name);
  return (
    <div className={`trend-mix${compact ? " compact" : ""}`}>
      <strong>
        최근 3년 {fam} {recent.n}문항:{" "}
        {mix.map((m, i) => (
          <span key={m.id} className={m.id === examId ? "me" : ""}>
            {i > 0 && " · "}
            {m.name} {m.n}
          </span>
        ))}
      </strong>
      {!compact && mine && mine.n === 0 && (
        <small>
          {mine.name} 기출은 최근 3년 문항이 없어요. 아래 변화는 {has.join("·")} 기출 기준이라 {mine.name} 경향과 다를 수 있어요.
        </small>
      )}
    </div>
  );
}
