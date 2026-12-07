/** 기능 사용 횟수 세기 (public/track.js 가 날짜별 횟수로만 보낸다. 방문자 정보는 없음) */
type Name = "start" | "finish" | "ink" | "mark" | "expl" | "talk" | "react" | "rate";
type W = { atTrack?: (n: string, e: string, d: string) => void; __atq?: [string, string, string][] };

let currentExam = "";
/** 지금 보고 있는 시험 (기능 사용을 시험별로 나눠 세려고) */
export function setTrackExam(id: string | undefined) {
  currentExam = id ?? "";
}

export function track(name: Name, detail = "", exam = currentExam) {
  const w = window as unknown as W;
  if (w.atTrack) w.atTrack(name, exam, detail);
  else (w.__atq ??= []).push([name, exam, detail]);
}

/** 같은 세션에서 한 번만 세는 사용 (예: 한 문항에 필기 여러 획) */
const once = new Set<string>();
export function trackOnce(key: string, name: Name, detail = "") {
  if (once.has(key)) return;
  once.add(key);
  track(name, detail);
}
