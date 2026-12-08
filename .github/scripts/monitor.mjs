// 사이트 점검·알림 (monitor.yml 에서 1시간마다). 알림 = 저장소 주인에게 배정한 GitHub 이슈 → GitHub 이 메일로 보낸다.
import { execFileSync } from "node:child_process";

const SITE = "https://alltests.ai.kr";
const SB = "https://hzyvylezebigwugffxii.supabase.co";
const SB_KEY = "sb_publishable_QNI_tSA_PlIuAwc0ZvTrjA_WYwvylFi"; // 공개용 키 (사이트에도 그대로 있음)
const OWNER = process.env.OWNER;
const DOWN = "접속 문제";
const TALK = "이야기 알림";

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe(name, fn) {
  let last = "";
  for (let i = 0; i < 3; i++) {
    try {
      await fn();
      return null;
    } catch (e) {
      last = String(e?.message || e);
      await sleep(20_000);
    }
  }
  return `${name}: ${last}`;
}
async function get(url, check) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "alltests-monitor" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const t = await r.text();
  if (check && !check(t)) throw new Error("내용이 이상함");
}
async function rpc(name, body) {
  const r = await fetch(`${SB}/rest/v1/rpc/${name}`, {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    headers: { apikey: SB_KEY, authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

function ensureLabels() {
  for (const [n, c, d] of [
    [DOWN, "d73a4a", "사이트·DB 접속 점검 실패"],
    [TALK, "1f4fd8", "새 댓글·신고·🚨 반응"],
  ])
    gh("label", "create", n, "--color", c, "--description", d, "--force");
}
const openIssues = (label) => JSON.parse(gh("issue", "list", "--label", label, "--state", "open", "--json", "number"));
function newIssue(label, title, body) {
  gh("issue", "create", "--title", title, "--body", body, "--label", label, "--assignee", OWNER);
}

/** 지난번 성공한 점검 시각 (없으면 1시간 전). 놓친 게 없도록 그때부터 센다 */
function lastRun() {
  try {
    const runs = JSON.parse(gh("run", "list", "--workflow", "monitor.yml", "--status", "success", "-L", "1", "--json", "createdAt"));
    if (runs[0]) return new Date(runs[0].createdAt).toISOString();
  } catch {
    /* 처음 */
  }
  return new Date(Date.now() - 3600e3).toISOString();
}

const MOOD = { hard: "😵", confusing: "🤔", easy: "😌", good: "👍", wrong_answer: "🚨" };
function where(t) {
  const [k, a, b, c] = t.split(":");
  if (k === "x") return `[${a} 시험 전체](${SITE}/#/x/${a})`;
  if (k === "y") return `[${a} ${c}년 ${decodeURIComponent(b || "")}](${SITE}/#/x/${a})`;
  if (k === "q") return `${a} ${b}번 ([모아 보기](${SITE}/#/talk))`;
  return t;
}
const kst = (iso) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
const quote = (s) => s.replace(/\r?\n/g, " ").replace(/@/g, "@​").slice(0, 300);

ensureLabels();
const since = lastRun();
if (process.env.TEST === "true")
  newIssue(TALK, "알림 테스트 — 이 메일이 왔다면 설정 완료", `사이트 점검·알림이 잘 동작해요. 이 이슈는 닫아도 돼요.\n\n앞으로 1시간마다 점검해서\n- 사이트나 이야기 DB가 안 열리면 \"${DOWN}\" 이슈 (다시 열리면 자동으로 닫힘)\n- 새 댓글·신고·🚨 정답 이상해요가 있으면 \"${TALK}\" 이슈\n를 열고 저장소 주인에게 배정해요.`);

// 1) 접속 점검
const fails = (
  await Promise.all([
    probe("사이트 첫 화면", () => get(`${SITE}/`, (t) => t.includes("올테스트"))),
    probe("기출 목록 데이터", () => get(`${SITE}/data/index.json`, (t) => t.includes('"papers"'))),
    probe("이야기 DB(Supabase)", () => rpc("count_comments", { p_targets: ["x:psat"] })),
  ])
).filter(Boolean);

const down = openIssues(DOWN);
if (fails.length && !down.length) {
  newIssue(DOWN, `🚨 사이트 접속 문제 (${kst(new Date().toISOString())} KST)`,
    `점검 3번 모두 실패했어요.\n\n${fails.map((f) => `- ${f}`).join("\n")}\n\n- 사이트: GitHub Pages 상태 https://www.githubstatus.com\n- DB: 무료 플랜이 일시 정지됐다면 Supabase 대시보드에서 다시 켜기\n\n다시 열리면 이 이슈는 자동으로 닫혀요.`);
  console.log("DOWN", fails);
} else if (!fails.length && down.length) {
  for (const { number } of down) {
    gh("issue", "comment", String(number), "--body", `✅ ${kst(new Date().toISOString())} KST 점검에서 다시 정상이에요.`);
    gh("issue", "close", String(number));
  }
  console.log("RECOVERED");
} else console.log(fails.length ? "still down" : "up");

// 2) 새 댓글·신고·🚨
let d;
try {
  d = await rpc("ops_digest", { p_since: since });
} catch (e) {
  console.log("digest 실패", e.message);
  process.exit(0);
}
const { comments = [], reports = [], flags = [] } = d;
if (comments.length + reports.length + flags.length) {
  const parts = [];
  if (flags.length)
    parts.push(`### 🚨 정답 이상해요 ${flags.reduce((a, f) => a + f.new, 0)}건\n${flags.map((f) => `- ${where(f.target)}: 새로 ${f.new} (누적 ${f.total})`).join("\n")}`);
  if (reports.length)
    parts.push(`### 🚩 댓글 신고 ${reports.reduce((a, r) => a + r.new, 0)}건\n${reports.map((r) => `- ${where(r.target)}: 새 신고 ${r.new}, 누적 ${r.reports}${r.hidden ? " → 자동으로 가려짐" : ""}`).join("\n")}\n\n내용 확인·되살리기는 Supabase 대시보드 → comments 표(hidden)에서.`);
  if (comments.length)
    parts.push(`### 💬 새 이야기 ${comments.length}개\n${comments.map((c) => `- ${kst(c.at)} · ${where(c.target)} · **${quote(c.author)}** ${MOOD[c.mood] ?? ""}\n  > ${quote(c.body)}`).join("\n")}`);
  const head = [flags.length && `🚨${flags.reduce((a, f) => a + f.new, 0)}`, reports.length && `🚩${reports.reduce((a, r) => a + r.new, 0)}`, comments.length && `💬${comments.length}`].filter(Boolean).join(" ");
  newIssue(TALK, `수험생 이야기 새 소식 ${head} (${kst(since)}~)`,
    `${kst(since)} KST 이후 새로 생긴 것들이에요. 확인했으면 이 이슈를 닫아 주세요.\n\n${parts.join("\n\n")}\n\n[수험생 이야기 모아 보기](${SITE}/#/talk)`);
  console.log("digest issue", head);
} else console.log("no news since", since);
