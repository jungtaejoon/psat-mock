import type { ItemRef, Session } from "./types";
import { track } from "./track";

// 지금은 브라우저 저장소에만 기록한다. 회원제/유료화 전환 시 이 모듈만 서버 API 로 바꾸면 된다.
const KEY = "psat.sessions.v1";

function read(): Session[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]");
  } catch {
    return [];
  }
}
function write(list: Session[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    /* 저장 불가(사생활 보호 모드 등) — 무시 */
  }
}

export function listSessions(): Session[] {
  return read().sort((a, b) => b.startedAt - a.startedAt);
}
export function getSession(id: string): Session | undefined {
  return read().find((s) => s.id === id);
}
export function saveSession(s: Session) {
  const list = read().filter((x) => x.id !== s.id);
  list.unshift(s);
  write(list);
}
export function deleteSession(id: string) {
  write(read().filter((x) => x.id !== id));
}

export function newSession(init: Pick<Session, "title" | "mode" | "items" | "timeLimitSec"> & { exam?: string }): Session {
  const s: Session = {
    ...init,
    id: Math.random().toString(36).slice(2, 10),
    startedAt: Date.now(),
    answers: {},
    flags: [],
    revealed: [],
    current: 0,
    elapsedSec: 0,
  };
  saveSession(s);
  // 풀이 시작: 모드와 어떤 묶음인지 (기출 한 회, 섞어 풀기, AI 모의고사, 오답·체크 다시 풀기)
  const kind = init.items[0]?.paperId.startsWith("ai-")
    ? "ai"
    : /섞어/.test(init.title)
      ? "mix"
      : /오답/.test(init.title)
        ? "wrong"
        : /체크한/.test(init.title)
          ? "marked"
          : "past";
  if (init.exam) track("start", `${init.mode}:${kind}`, init.exam);
  else track("start", `${init.mode}:${kind}`);
  return s;
}

/** 지금까지 틀린 문항(최근 기록 기준) */
export function wrongItems(isCorrect: (ref: ItemRef, choice: number | undefined) => boolean | null): ItemRef[] {
  const latest = new Map<string, boolean>();
  for (const s of listSessions().reverse()) {
    if (!s.finishedAt) continue;
    s.items.forEach((ref, i) => {
      const ok = isCorrect(ref, s.answers[i]);
      if (ok !== null) latest.set(`${ref.paperId}#${ref.no}`, ok);
    });
  }
  return [...latest.entries()].filter(([, ok]) => !ok).map(([k]) => {
    const [paperId, no] = k.split("#");
    return { paperId, no: Number(no) };
  });
}

/** 푼 적 있는 문항 키 집합 */
export function seenKeys(): Set<string> {
  const set = new Set<string>();
  for (const s of read()) s.items.forEach((r, i) => s.answers[i] !== undefined && set.add(`${r.paperId}#${r.no}`));
  return set;
}

/* ── 체크한 문항(나중에 다시 보기): 기록과 따로, 지울 때까지 남는다 ── */
const MARK_KEY = "alltests.marks.v1";
const mkey = (r: ItemRef) => `${r.paperId}#${r.no}`;

function readMarks(): (ItemRef & { at: number })[] {
  try {
    return JSON.parse(localStorage.getItem(MARK_KEY) || "[]");
  } catch {
    return [];
  }
}
function writeMarks(list: (ItemRef & { at: number })[]) {
  try {
    localStorage.setItem(MARK_KEY, JSON.stringify(list.slice(0, 3000)));
  } catch {
    /* 저장 불가 — 무시 */
  }
}
/** 체크한 문항 (최근 체크 순) */
export function markedItems(): ItemRef[] {
  return readMarks()
    .sort((a, b) => b.at - a.at)
    .map(({ paperId, no }) => ({ paperId, no }));
}
export function isMarked(r: ItemRef): boolean {
  const k = mkey(r);
  return readMarks().some((m) => mkey(m) === k);
}
/** 체크를 켜거나 끄고, 켜졌으면 true */
export function toggleMark(r: ItemRef): boolean {
  const k = mkey(r);
  const list = readMarks();
  const on = !list.some((m) => mkey(m) === k);
  writeMarks(on ? [{ paperId: r.paperId, no: r.no, at: Date.now() }, ...list] : list.filter((m) => mkey(m) !== k));
  if (on) track("mark");
  return on;
}
