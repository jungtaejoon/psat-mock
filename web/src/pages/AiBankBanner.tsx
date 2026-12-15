/** 첫 화면 AI 모의고사 문제 은행 홍보 배너 (풀이 화면에는 나오지 않음) */
import { useEffect, useState } from "react";
import { navigate } from "../router";
import { getExam } from "../exams";
import { loadHits } from "../hits";

interface Ix {
  total: number;
  tracks: { exam: string; pool: string | number }[];
}

const PICK = ["gong9", "gong7", "local", "psat", "realtor", "social1", "tax", "labor"];

export default function AiBankBanner() {
  const [ix, setIx] = useState<Ix | null>(null);
  const [hitN, setHitN] = useState(0);
  useEffect(() => {
    loadHits().then((h) => setHitN(h?.history.length ?? 0));
    fetch("./data/mock/index.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null))
      .then(setIx)
      .catch(() => {});
  }, []);
  if (!ix?.total) return null;
  const exams = new Set(ix.tracks.map((t) => t.exam));
  const picks = PICK.filter((id) => exams.has(id)).map((id) => getExam(id)).filter(Boolean);
  return (
    <section className="ai-bank" aria-label="AI 모의고사 문제 은행">
      <p className="ai-bank-tag">NEW · AI 모의고사</p>
      <p className="ai-bank-num">
        <strong>{ix.total.toLocaleString()}</strong>문항
      </p>
      <p className="ai-bank-copy">
        기출 유형을 분석해 AI가 새로 만든 문제 은행이에요. 별도 AI가 정답을 다시 풀어 검수한 문항만 담았고,
        시험지는 실제 시험의 과목·문항 수·배치에 맞춰 풀 때마다 다른 조합으로 나와요. {exams.size}개 시험, 무료.
      </p>
      <div className="ai-bank-go">
        {picks.map((e) => (
          <button key={e!.id} type="button" className="chip" onClick={() => navigate(`/x/${e!.id}/ai`)}>
            {e!.name}
          </button>
        ))}
      </div>
      {hitN > 0 && (
        <button type="button" className="ai-bank-hits" onClick={() => navigate("/hits")}>
          🎯 AI가 시험 전에 낸 문제, 실제로 나왔을까? 적중 기록 보기 →
        </button>
      )}
    </section>
  );
}
