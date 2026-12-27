/**
 * 검색엔진용 정적 페이지 생성 (vite build 뒤에 실행).
 *
 * 앱은 해시 라우팅(#/...)이라 검색엔진에는 첫 화면 하나로만 보인다.
 * 그래서 문제지마다 정답표·문항별 해설이 글자로 들어 있는 정적 HTML 을 따로 만든다.
 *   dist/<시험>/               시험별 전체 기출 목록 (허브) — PSAT 는 /psat/
 *   dist/<시험>/<slug>/        문제지 하나: 정답표 + 문항별 해설, 앱으로 바로 풀기 링크
 *   dist/sitemap.xml           위 페이지 전부
 * 데이터는 public/data(index.json, papers/, explanations/), 시험 목록은 src/exams.json 을 읽는다.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import katex from "katex";
import { parseChapter } from "./book-md.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.join(ROOT, "public", "data");
const DIST = path.join(ROOT, "dist");
const SITE = "https://alltests.ai.kr";
const CIRCLED = "①②③④⑤";

// 사이트맵 lastmod: 페이지를 만드는 파일이 마지막으로 커밋된 날짜.
// 빌드 날짜를 모든 페이지에 찍으면 검색엔진이 lastmod 를 믿지 않게 된다.
// 커밋 기록이 없으면(얕은 clone 등) 틀린 날짜 대신 lastmod 를 빼고 낸다.
const REPO_ROOT = path.resolve(ROOT, "..");
const MOD = new Map(); // 저장소 기준 경로 → YYYY-MM-DD
try {
  const git = (...a) => execFileSync("git", a, { cwd: REPO_ROOT, maxBuffer: 1 << 28 }).toString();
  if (git("rev-parse", "--is-shallow-repository").trim() === "false") {
    let day = "";
    for (const line of git("-c", "core.quotepath=off", "log", "--format=@%cs", "--name-only", "--", "web/public/data/papers", "web/public/data/explanations", "web/public/data/text", "data/bank/units", "data/book", "web/scripts/build-seo.mjs", "web/scripts/book-md.mjs").split("\n")) {
      if (line.startsWith("@")) day = line.slice(1);
      else if (line && !MOD.has(line.normalize("NFC"))) MOD.set(line.normalize("NFC"), day);
    }
  }
} catch {
  /* git 이 없으면 lastmod 없이 */
}
const modOf = (...files) =>
  files.map((f) => MOD.get(path.relative(REPO_ROOT, f).split(path.sep).join("/").normalize("NFC")) ?? "").reduce((a, b) => (b > a ? b : a), "");
const LAYOUT_MOD = modOf(fileURLToPath(import.meta.url));
const maxDay = (...ds) => ds.reduce((a, b) => ((b ?? "") > a ? b : a), "");
const pct = (a, b) => (b ? (100 * a) / b : 0);
const f1 = (x) => (Math.round(x * 10) / 10).toFixed(1);

const CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT, "src", "exams.json"), "utf8"),
);
const EXAM = new Map(CATALOG.exams.map((e) => [e.id, e]));
const PSAT_GROUP = (exams) =>
  exams.some((e) => e.startsWith("5급 공채") || e === "외교관후보자")
    ? "5급 공채·외교관"
    : exams.some((e) => e.includes("민간경력자") || e === "7급 공채")
      ? "7급 공채·민경채"
      : exams.some((e) => e.startsWith("지역인재"))
        ? "지역인재 7급"
        : (exams[0] ?? "기타");
const groupOf = (p) =>
  p.group ??
  ((p.exam ?? "psat") === "psat" ? PSAT_GROUP(p.exams) : (p.exams[0] ?? ""));
/** 주소용 조각: 정해 둔 영문 키가 있으면 그것, 없으면 공백·기호만 정리한 원래 이름 */
const slugPart = (map, v) =>
  map?.[v] ??
  String(v)
    .trim()
    .replace(/[\s/·()]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
const ordered = (defined, seen) => {
  const uniq = [...new Set(seen)];
  return defined
    ? [
        ...defined.filter((d) => uniq.includes(d)),
        ...uniq.filter((u) => !defined.includes(u)),
      ]
    : uniq;
};

/** 제목 앞부분: 말이 겹치지 않게 ("국가직 9급" + "9급 공무원" → "국가직 9급 공무원", 자격증은 "공인중개사 1차") */
function titleCore(exam, label) {
  const lab = String(label ?? "").replace(/^필기$/, "");
  if ((exam.id ?? "") === "psat") return `${lab} PSAT`.trim();
  const last = lab.split(/\s+/).pop();
  if (last && exam.name.startsWith(last)) return `${lab} ${exam.name.slice(last.length).trim()}`.trim();
  // "지방직 9급" + "지방직 공무원" → "지방직 9급 공무원"
  const [first, ...rest] = exam.name.split(" ");
  if (rest.length && lab.startsWith(`${first} `)) return `${lab} ${rest.join(" ")}`;
  if (exam.category === "공무원") return `${lab} ${exam.name}`.trim();
  return `${exam.name} ${lab}`.trim();
}

const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

/** 한 줄 안의 **굵게** 만 허용 */
const bold = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

/** 해설 마크업: **굵게**, "- " 목록, 줄바꿈만 허용 */
function md(text) {
  const out = [];
  let list = null;
  for (const raw of String(text ?? "").split("\n")) {
    const line = raw.trim();
    const inline = bold(line);
    if (line.startsWith("- ")) {
      list ??= [];
      list.push(`<li>${inline.slice(2)}</li>`);
      continue;
    }
    if (list) (out.push(`<ul>${list.join("")}</ul>`), (list = null));
    if (line) out.push(`<p>${inline}</p>`);
  }
  if (list) out.push(`<ul>${list.join("")}</ul>`);
  return out.join("\n");
}

/** PDF 에서 뽑은 문항 글. 띄어쓰기가 깨진 옛 문제지는 사람이 읽기 어려워 첫 줄(발문)만 쓴다 */
function stemOf(q) {
  const t = q.text.replace(/^\s*(?:문\s*)?\d{1,2}\s*\.\s*/, "");
  const first = t.split("\n").find((l) => l.trim()) ?? "";
  let stem = first.trim();
  // 발문이 두 줄에 걸치면 물음표까지 이어 붙인다
  if (!/[?？]\s*$/.test(stem)) {
    const lines = t.split("\n").map((l) => l.trim());
    const end = lines.findIndex((l) => /[?？]\s*$/.test(l));
    if (end >= 0 && end < 3) stem = lines.slice(0, end + 1).join(" ");
  }
  return stem.length > 160 ? stem.slice(0, 160) + "…" : stem;
}
const spacedOk = (t) =>
  t.length > 0 && (t.match(/ /g)?.length ?? 0) / t.length > 0.08;

/** 글자로 옮긴 문항(data/text) 의 HTML: 허용 태그·속성만 남기고, 그림 자리에 그림, 수식은 KaTeX 로 미리 그린다 */
const TAGS = new Set(["p", "br", "u", "b", "i", "sup", "sub", "div", "table", "thead", "tbody", "tr", "th", "td", "img", "span"]);
const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
function textHtml(src, figs) {
  let out = String(src ?? "").replace(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g, (m, close, tag, attrs) => {
    const t = tag.toLowerCase();
    if (!TAGS.has(t)) return "";
    if (close) return `</${t}>`;
    if (t === "img") {
      const id = /data-fig="([^"]+)"/.exec(attrs)?.[1];
      return id && figs?.[id] ? `<img class="fig" src="/data/${esc(figs[id])}" alt="문제 그림" loading="lazy">` : "";
    }
    const keep = [...attrs.matchAll(/\s(class|colspan|rowspan)="([^"]*)"/g)].map((a) => ` ${a[1]}="${esc(a[2])}"`).join("");
    return t === "table" ? `<div class="tw"><table${keep}>` : `<${t}${keep}>`;
  });
  out = out.replace(/<\/table>/g, "</table></div>");
  return out.replace(/\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g, (m, a, b) => {
    try {
      return katex.renderToString(unesc(a ?? b).trim(), { displayMode: b !== undefined, throwOnError: false, strict: "ignore", output: "html" });
    } catch {
      return esc(m);
    }
  });
}
const plainOf = (html) => unesc(String(html).replace(/<[^>]+>/g, " ")).replace(/\\[()[\]]/g, "").replace(/\s+/g, " ").trim();

function layout({ exam, title, description, canonical, body, jsonld, math = false, noindex = false, go = null }) {
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
${noindex ? `<meta name="robots" content="noindex,follow" />\n` : ""}<link rel="canonical" href="${canonical}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="올테스트 · 기출 모의고사" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:url" content="${canonical}" />
<meta property="og:image" content="${SITE}/og.png?v=4" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="icon" href="/favicon.ico" sizes="48x48" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css" />
${math ? '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css" />' : ""}
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>
<style>
:root{--bg:#f4f5f7;--surface:#fff;--ink:#1b1f27;--muted:#6b7280;--line:#e3e5ea;--brand:#1f4fd8;--ok:#0f8a5f;--soft:#e8eefc}
@media (prefers-color-scheme:dark){:root{--bg:#111318;--surface:#1a1d24;--ink:#e8eaef;--muted:#9aa1ad;--line:#2b2f39;--brand:#6f97ff;--ok:#3ccf95;--soft:#1e2a4a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.65 "Pretendard Variable",Pretendard,-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}
main{max-width:860px;margin:0 auto;padding:20px 16px 56px}a{color:var(--brand)}
nav.crumb{font-size:13px;color:var(--muted)}nav.crumb a{color:var(--muted)}
h1{font-size:26px;line-height:1.3;margin:10px 0 6px;letter-spacing:-.02em}h2{font-size:18px;margin:0 0 6px;line-height:1.45}
.lead{color:var(--muted);margin:0 0 16px}.cta{display:flex;gap:8px;flex-wrap:wrap;margin:14px 0 22px}
.btn{display:inline-block;padding:10px 16px;border-radius:10px;background:var(--brand);color:#fff;text-decoration:none;font-weight:700}
.btn.ghost{background:var(--surface);color:var(--ink);border:1px solid var(--line)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:12px 0}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid var(--line);padding:4px 6px;text-align:center}th{background:var(--soft);font-weight:600}
.ans{color:var(--ok);font-weight:700}.kp{font-weight:700;margin:6px 0}.tip{color:var(--muted);font-size:14px}
ol.ch{padding-left:0;list-style:none;margin:8px 0}ol.ch li{margin:2px 0}ol.ch li.ok{font-weight:600;color:var(--ok)}
details{margin-top:8px;font-size:14px;color:var(--muted)}details pre{white-space:pre-wrap;font:inherit}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:6px}.grid a{display:block;padding:8px 10px;background:var(--surface);border:1px solid var(--line);border-radius:8px;text-decoration:none;color:var(--ink)}
footer{color:var(--muted);font-size:13px;margin-top:28px}footer .pol a{color:var(--muted)}
.prose h2{margin:22px 0 6px}.prose p,.prose li{margin:0 0 .5em}.bar{display:inline-block;height:8px;border-radius:4px;background:var(--brand);vertical-align:middle;margin-right:6px}
td.l,th.l{text-align:left}.tw table.trend{width:100%}.tw table.trend td.l{white-space:normal;min-width:170px}.tw table.trend td.l small{font-size:12px;line-height:1.45;display:block}td small{color:var(--muted)}.up{color:#d9480f;font-weight:700}p.mix{background:var(--soft,#f1f4fb);border-radius:10px;padding:10px 12px;margin:10px 0}p.mix small{color:var(--muted)}.down{color:var(--muted)}
.qt{margin:8px 0;font-size:15.5px}.qt p{margin:0 0 .45em}.qt .box{border:1px solid var(--ink);padding:8px 12px;margin:.5em 0}.qt .box-title{text-align:center}
.qt p.item{padding-left:1.6em;text-indent:-1.6em}.qt .cap{font-size:13px;color:var(--muted)}.qt .right{text-align:right}
.tw{overflow-x:auto;margin:.5em 0}.tw table{width:auto;margin:0 auto}.tw td{white-space:nowrap}
img.fig{display:block;max-width:100%;height:auto;margin:.5em auto;background:#fff;border-radius:4px}
ol.qc{list-style:none;padding:0;margin:6px 0 10px}ol.qc li{display:flex;gap:8px;margin:2px 0}ol.qc li.ok{color:var(--ok);font-weight:600}ol.qc .m{flex:none}
.katex-display{overflow-x:auto;overflow-y:hidden}
.bk{font-size:16px;line-height:1.8}.bk section{margin:28px 0}.bk h2{font-size:20px;margin:0 0 10px;padding-top:14px;border-top:2px solid var(--ink)}.bk h3{font-size:16.5px;margin:20px 0 6px}
.bk p{margin:0 0 .75em}.bk ul,.bk ol{padding-left:1.35em;margin:0 0 .8em}.bk li{margin:.25em 0}.bk li>ul,.bk li>ol{margin:.2em 0}
.bk blockquote{margin:.8em 0;padding:8px 14px;border-left:3px solid var(--brand);background:var(--soft);border-radius:0 8px 8px 0}.bk blockquote p{margin:0}
.bk code{background:var(--soft);padding:1px 5px;border-radius:4px;font-size:.92em}.bk pre{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto;line-height:1.5}.bk pre code{background:none;padding:0}
.bk .tw table{width:auto;min-width:55%;margin:0}.bk .tw td,.bk .tw th{text-align:left;white-space:normal;padding:6px 10px;vertical-align:top}.bk .eq{overflow-x:auto;overflow-y:hidden;margin:.6em 0}
.bk section.card{margin:16px 0}.bk section.card h2{border:0;padding:0;font-size:18px}
.bk-no{color:var(--brand);font-weight:700;margin:14px 0 0;font-size:14px}.bk-lead{font-size:16.5px;margin:6px 0 14px}
.bk-stat{font-size:14px}.bk-stat b{font-size:15.5px}.bk-stat .yrs{color:var(--muted)}
.bk-toc{font-size:14px;margin:14px 0;color:var(--muted)}.bk-toc ol{margin:4px 0 0;padding-left:1.4em}.bk-toc li{margin:1px 0}
.bk-traps ul{list-style:none;padding:0}.bk-traps li{margin:.7em 0}.bk-traps .x,.bk-traps .o{display:block;padding-left:1.5em;text-indent:-1.5em}.bk-traps .x{color:var(--muted)}.bk-traps .o{font-weight:600}.bk-traps .o i{color:var(--ok);font-style:normal}.bk-traps .x i{color:#d9480f;font-style:normal}
.bk-quiz details{margin:4px 0 12px}.bk-quiz summary{cursor:pointer;color:var(--brand);font-size:14px;font-weight:600}.bk-quiz details div{margin-top:4px}
.bk-pn{display:flex;gap:10px;margin:22px 0}.bk-pn a{flex:1;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--surface);text-decoration:none;color:var(--ink);font-weight:600}.bk-pn a small{display:block;color:var(--muted);font-weight:400}.bk-pn a.n{text-align:right}.bk-pn span{flex:1}
ol.bk-list{list-style:none;padding:0;margin:0}ol.bk-list li{display:grid;grid-template-columns:3.2em 1fr auto;gap:2px 10px;padding:11px 0;border-top:1px solid var(--line)}ol.bk-list li:first-child{border-top:0}
ol.bk-list .no{color:var(--muted);font-weight:700}ol.bk-list a{font-weight:700;text-decoration:none}ol.bk-list small{grid-column:2/4;color:var(--muted);font-size:13.5px;line-height:1.5}ol.bk-list .sh{font-size:13px;color:var(--muted);white-space:nowrap}ol.bk-list .sh b{color:var(--ink)}ol.bk-list .soon{color:var(--muted)}
.star{color:#e8a100;letter-spacing:-1px}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chips a{padding:6px 12px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--ink);text-decoration:none;font-size:14px}.chips a:hover{border-color:var(--brand);color:var(--brand)}
.top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line)}.top div{max-width:860px;margin:0 auto;padding:0 16px;height:52px;display:flex;align-items:center;gap:10px}
.top a{display:flex;align-items:center;gap:8px;color:var(--ink);text-decoration:none;font-weight:800;font-size:17px;letter-spacing:-.03em}.top span{font-size:12px;color:var(--muted);font-weight:600}.top .go{margin-left:auto;font-size:13px;font-weight:700;color:var(--brand)}
</style>
</head>
<body>
<header class="top"><div><a href="/"><svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true"><rect x="1" y="1" width="26" height="26" rx="7" fill="#1f4fd8"/><circle cx="9" cy="10" r="3" fill="none" stroke="#fff" stroke-width="1.6"/><circle cx="19" cy="10" r="3.4" fill="#fff"/><circle cx="9" cy="19" r="3.4" fill="#fff"/><circle cx="19" cy="19" r="3" fill="none" stroke="#fff" stroke-width="1.6"/></svg>올테스트</a><span>기출 모의고사</span>${go ? `<a class="go" href="${go.href}">${esc(go.label)}</a>` : exam ? `<a class="go" href="/${exam.seo ?? exam.id}/">${esc(exam.name)} 기출 전체</a>` : `<a class="go" href="/trend/">과목별 출제 경향</a>`}</div></header>
<main>
${body}
<footer>${exam ? `문제·정답 출처: ${esc(exam.source)}. 해설은 AI(Claude)가 작성한 것으로 공식 해설이 아니며 오류가 있을 수 있습니다. · <a href="/">올테스트 홈</a> · <a href="/${exam.seo ?? exam.id}/">${esc(exam.name)} 기출 전체 목록</a>` : `<a href="/">올테스트 홈</a> · <a href="/trend/">과목별 출제 경향</a> · <a href="/book/">과목별 교재</a>`}
<p class="pol"><a href="/about/">올테스트 소개</a> · <a href="/privacy/">개인정보처리방침</a> · <a href="/terms/">이용약관</a> · <a href="/contact/">문의</a></p></footer>
</main>
<script src="/track.js" defer></script>
</body>
</html>
`;
}

const index = read(path.join(DATA, "index.json")).papers;
const PAPER = new Map(); // 문제지 id → {url, title, year} (출제 경향 페이지에서 실제 기출로 연결)

// ── 출제 경향: data/bank/units/<계열>.json (기출 문항마다 붙인 단원) + families.json (계열 ↔ 시험|과목)
const BANK = path.join(ROOT, "..", "data", "bank");
const YEAR = new Map(index.map((p) => [p.id, p.year]));
const PEXAM = new Map(index.map((p) => [p.id, p.exam]));
const TREND = []; // {fam, units, items:[{pid,no,u,y}], exams:{examId:[subjects]}}
const FAMS = []; // 문항 수와 상관없이 전부 (교재용)
if (fs.existsSync(path.join(BANK, "families.json"))) {
  const fams = read(path.join(BANK, "families.json"));
  for (const [fam, uses] of Object.entries(fams)) {
    const f = path.join(BANK, "units", `${fam}.json`);
    if (!fs.existsSync(f)) continue;
    const d = read(f);
    const all = { ...(d.inferred ?? {}), ...(d.items ?? {}) };
    const items = Object.entries(all)
      .map(([k, u]) => { const i = k.lastIndexOf("#"); const pid = k.slice(0, i); return { pid, no: Number(k.slice(i + 1)), u, y: YEAR.get(pid), e: PEXAM.get(pid) }; })
      .filter((x) => x.y && d.units.some((u) => u.id === x.u));
    const exams = {}, cnt = {};
    for (const [k, v] of Object.entries(uses)) { const [e, sb] = k.split("|"); (exams[e] ??= []).push(sb); cnt[e] = (cnt[e] ?? 0) + v; }
    FAMS.push({ fam, units: d.units, items, exams, cnt, mod: modOf(f) });
    if (items.length >= 60) TREND.push(FAMS[FAMS.length - 1]);
  }
}
const trendOf = (examId) => TREND.filter((t) => t.exams[examId]);
const trendUrl = (fam) => `/trend/${encodeURIComponent(fam)}/`;
const BOOKDIR = path.join(ROOT, "..", "data", "book");
const bookUrl = (fam, no) => `/book/${encodeURIComponent(fam)}/${no ? `${no}/` : ""}`;
// 장의 90% 이상을 쓴 과목만 공개한다. 쓰는 중인 과목은 글이 다 찰 때까지 사이트에 내지 않는다.
const BOOK_MIN = 0.9;
const BOOK_DIRS = new Map(fs.existsSync(BOOKDIR) ? fs.readdirSync(BOOKDIR).filter((d) => fs.statSync(path.join(BOOKDIR, d)).isDirectory()).map((d) => [d.normalize("NFC"), d]) : []);
const HAS_BOOK = new Set(FAMS.filter((t) => {
  const d = BOOK_DIRS.get(t.fam.normalize("NFC"));
  if (!d) return false;
  const have = new Set(fs.readdirSync(path.join(BOOKDIR, d)).map((f) => f.normalize("NFC")));
  const n = t.units.filter((u) => have.has(u.id + ".md")).length;
  return n > 0 && n >= Math.ceil(t.units.length * BOOK_MIN);
}).map((t) => t.fam.normalize("NFC")));
const hasBook = (fam) => HAS_BOOK.has(fam.normalize("NFC"));
let pages = 0;
const urls = [{ loc: `${SITE}/`, pri: "1.0", freq: "daily" }];
const recentLinks = [];
const examSummaries = [];
const rssItems = [];

function buildExam(exam, list) {
  const base = exam.seo ?? exam.id;
  const slugs = exam.slugs ?? {};
  const subjSlug = (sb) => encodeURIComponent(slugPart(slugs.subjects, sb));
  const ANS = (q) =>
    q.answer.length >= (q.choices ?? exam.choices)
      ? "전항"
      : q.answer.map((a) => CIRCLED[a - 1]).join("");

  // slug: 2025-g5-verbal (같은 해·계열·영역에 문제지가 둘 이상이면 -2, -3)
  const seen = new Map();
  const papers = [...list]
    .sort((a, b) => b.year - a.year || a.id.localeCompare(b.id))
    .map((p) => {
      const gl = groupOf(p);
      const g = { key: slugPart(slugs.groups, gl), label: exam.groupLabels?.[gl] ?? gl };
      const sb = `${p.year}-${g.key}-${slugPart(slugs.subjects, p.subject)}`;
      const n = (seen.get(sb) ?? 0) + 1;
      seen.set(sb, n);
      return { ...p, g, slug: n === 1 ? sb : `${sb}-${n}` };
    });
  // 같은 슬롯에 둘 이상이면 제목에 시험 이름을 붙여 구별
  const dupBase = new Set([...seen].filter(([, n]) => n > 1).map(([b]) => b));
  for (const p of papers) {
    const sb = p.slug.replace(/-\d$/, "");
    p.label = dupBase.has(sb) ? p.exams.join("·") : p.g.label;
    p.title = `${p.year}년 ${titleCore(exam, p.label)} ${p.subject} 기출문제 ${p.explained ? "정답·해설" : "정답"}`;
  }

  fs.rmSync(path.join(DIST, base), { recursive: true, force: true });
  for (const p of papers) PAPER.set(p.id, { url: `/${base}/${encodeURIComponent(p.slug)}/`, title: p.title, year: p.year, exam });

  const ansDist = [0, 0, 0, 0, 0]; // 정답 번호 분포 (정답이 하나인 문항만)
  const topY = papers[0]?.year;
  const topics = []; // 최근 연도 기출의 문항 주제 (허브 소개용)
  for (const p of papers) {
    const paperPath = path.join(DATA, "papers", `${p.id}.json`);
    const paper = read(paperPath);
    const exPath = path.join(DATA, "explanations", `${p.id}.json`);
    const ex = fs.existsSync(exPath) ? read(exPath) : {};
    const txPath = path.join(DATA, "text", `${p.id}.json`);
    const tx = fs.existsSync(txPath) ? read(txPath) : {};
    p.mod = modOf(paperPath, exPath, txPath);
    for (const q of paper.questions) if (q.answer.length === 1) ansDist[q.answer[0] - 1]++;
    if (p.year === topY)
      for (const q of paper.questions.filter((q) => ex[String(q.no)]?.key_point).slice(0, 2))
        topics.push({ url: `/${base}/${encodeURIComponent(p.slug)}/#q${q.no}`, label: `${p.subject} ${q.no}번`, kp: ex[String(q.no)].key_point });
    const hasMath = Object.values(tx).some((t) => /\\[([]/.test(t.stem + t.choices.join("")));
    const qs = paper.questions;
    const url = `${SITE}/${base}/${encodeURIComponent(p.slug)}/`;
    const desc = !p.explained
      ? `${p.year}년 ${p.exams.join(", ")} ${exam.name} ${p.subject} 기출 ${qs.length}문항의 공식 정답. 실제 시험처럼 타이머·OMR로 바로 풀어 볼 수 있어요.`
      : `${p.year}년 ${p.exams.join(", ")} ${exam.name} ${p.subject} 기출 ${qs.length}문항의 공식 정답과 문항별 해설. 빠른 풀이, 선택지별 판단, 시간 단축 팁까지. 실제 시험처럼 타이머·OMR로 바로 풀어 볼 수 있어요.`;

    const ansRows = [];
    for (let i = 0; i < qs.length; i += 10) {
      const chunk = qs.slice(i, i + 10);
      ansRows.push(
        `<tr><th>문항</th>${chunk.map((q) => `<th><a href="#q${q.no}">${q.no}</a></th>`).join("")}</tr>` +
          `<tr><th>정답</th>${chunk.map((q) => `<td class="ans">${ANS({ ...q, choices: paper.choices })}</td>`).join("")}</tr>`,
      );
    }

    const items = qs
      .map((q) => {
        const e = ex[String(q.no)];
        const ans =
          q.answer.length >= (paper.choices ?? exam.choices)
            ? "모두 정답 처리"
            : q.answer.map((a) => CIRCLED[a - 1]).join(", ");
        const shared = q.shared?.text ?? "";
        const raw = (shared ? shared + "\n\n" : "") + q.text;
        // 제목은 해설의 핵심 요약(주제어가 담겨 검색에 유리). 발문은 띄어쓰기가 살아 있을 때만 아래에
        const t = tx[String(q.no)];
        let stem = t ? plainOf(t.stem) : stemOf(q);
        if (stem.length > 160) stem = stem.slice(0, 160) + "…";
        const heading = e?.key_point || stem;
        // 글자로 옮긴 문항은 문제 전체(지문·표·보기)를 싣는다
        const body = t
          ? `<div class="qt">${textHtml(t.stem, t.figs)}</div>
<ol class="qc">${t.choices.map((c, i) => `<li${q.answer.includes(i + 1) ? ' class="ok"' : ""}><span class="m">${CIRCLED[i]}</span><span>${textHtml(c, t.figs)}</span></li>`).join("")}</ol>`
          : "";
        return `<section class="card" id="q${q.no}">
<h2>문 ${q.no}. ${esc(heading)}</h2>
${body || (heading !== stem && spacedOk(stem) ? `<p class="tip">${esc(stem)}</p>` : "")}
<div>정답 <span class="ans">${ans}</span></div>
${
  e
    ? `
${md(e.explanation)}
<ol class="ch">${e.choices.map((c, i) => `<li${q.answer.includes(i + 1) ? ' class="ok"' : ""}>${CIRCLED[i]} ${bold(c)}</li>`).join("")}</ol>
${e.tip ? `<p class="tip">⏱ ${bold(e.tip)}</p>` : ""}`
    : `<p class="tip">이 문항의 해설은 준비 중이에요.</p>`
}
${!t && spacedOk(raw) ? `<details><summary>문항 원문 텍스트</summary><pre>${esc(raw)}</pre></details>` : ""}
</section>`;
      })
      .join("\n");

    const sameYear = papers.filter(
      (o) => o.year === p.year && o.g.key === p.g.key && o.id !== p.id,
    );
    const sameSubj = papers.filter(
      (o) =>
        o.subject === p.subject &&
        o.g.key === p.g.key &&
        o.id !== p.id &&
        Math.abs(o.year - p.year) <= 3,
    );
    const related = [...sameYear, ...sameSubj]
      .filter((o, i, a) => a.indexOf(o) === i)
      .slice(0, 8)
      .map(
        (o) =>
          `<a href="/${base}/${encodeURIComponent(o.slug)}/">${esc(`${o.year} ${o.label} ${o.subject}`)}</a>`,
      )
      .join("");

    const body = `<nav class="crumb"><a href="/">올테스트</a> › <a href="/${base}/">${esc(exam.name)} 기출</a> › <a href="/${base}/s/${subjSlug(p.subject)}/">${esc(p.subject)}</a> › ${p.year}</nav>
<h1>${esc(p.title)}</h1>
<p class="lead">${esc(p.exams.join(" · "))} · ${qs.length}문항${p.answersFinal ? "" : " · 정답 확정 전(가답안)"}</p>
<div class="cta"><a class="btn" href="/#/start/${encodeURIComponent(p.id)}/exam">실전 모드로 풀기 (타이머·OMR)</a><a class="btn ghost" href="/#/start/${encodeURIComponent(p.id)}/practice">연습 모드로 풀기</a></div>
<section class="card"><h2>정답표</h2><table>${ansRows.join("")}</table></section>
${items}
${related ? `<section><h2>같이 보면 좋은 기출</h2><div class="grid">${related}</div></section>` : ""}`;

    const jsonld = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            {
              "@type": "ListItem",
              position: 1,
              name: "올테스트",
              item: `${SITE}/`,
            },
            {
              "@type": "ListItem",
              position: 2,
              name: `${exam.name} 기출`,
              item: `${SITE}/${base}/`,
            },
            { "@type": "ListItem", position: 3, name: p.title, item: url },
          ],
        },
        {
          "@type": "LearningResource",
          name: p.title,
          description: desc,
          url,
          inLanguage: "ko",
          educationalLevel: p.g.label,
          learningResourceType: "기출문제 해설",
          about: `${exam.name} ${p.subject}`,
          isAccessibleForFree: true,
          provider: {
            "@type": "Organization",
            name: "올테스트",
            url: `${SITE}/`,
          },
        },
      ],
    };

    const dir = path.join(DIST, base, p.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "index.html"),
      layout({
        exam,
        title: `${p.title} | 올테스트`,
        description: desc,
        canonical: url,
        body,
        jsonld,
        math: hasMath,
        // 해설이 하나도 없는 문제지 페이지는 해설이 생길 때까지 검색에 올리지 않는다 (내용이 빈약한 페이지가 사이트 평가를 깎는다)
        noindex: !p.explained,
      }),
    );
    pages++;
  }

  // 허브: 계열 → 연도 → 과목
  const subjOrder = ordered(
    exam.subjects,
    papers.map((p) => p.subject),
  );
  const hubSections = ordered(
    exam.groups?.map((g) => exam.groupLabels?.[g] ?? g),
    papers.map((p) => p.g.label),
  )
    .map((gl) => {
      const mine = papers.filter((p) => p.g.label === gl);
      const years = [...new Set(mine.map((p) => p.year))].sort((a, b) => b - a);
      const rows = years
        .map((y) => {
          const links = mine
            .filter((p) => p.year === y)
            .sort(
              (a, b) =>
                subjOrder.indexOf(a.subject) - subjOrder.indexOf(b.subject) ||
                a.slug.localeCompare(b.slug),
            )
            .map(
              (p) =>
                `<a href="/${base}/${encodeURIComponent(p.slug)}/">${y} ${esc(p.label)} ${esc(p.subject)} <small>(${p.count}문항)</small></a>`,
            )
            .join("");
          return `<h3>${y}년</h3><div class="grid">${links}</div>`;
        })
        .join("\n");
      return `<section class="card"><h2>${esc(gl)} ${esc(exam.name)} 기출</h2>${rows}</section>`;
    })
    .join("\n");
  const total = papers.reduce((n, p) => n + p.count, 0);
  const minY = Math.min(...papers.map((p) => p.year));
  const maxY = Math.max(...papers.map((p) => p.year));

  // 과목별 모음: /<시험>/s/<과목>/ — "9급 국어 기출문제" 같은 검색어용
  const subjLinks = [];
  for (const sb of subjOrder) {
    const mine = papers.filter((p) => p.subject === sb);
    if (!mine.length) continue;
    const ys = mine.map((p) => p.year);
    const a = Math.min(...ys), b = Math.max(...ys);
    const n = mine.reduce((k, p) => k + p.count, 0);
    const url = `${SITE}/${base}/s/${subjSlug(sb)}/`;
    const t = `${exam.name} ${sb} 기출문제 모음 (${a}~${b}) 정답·해설`;
    const d = `${exam.name} ${sb} 기출문제 ${mine.length}회분 ${n.toLocaleString()}문항을 연도별로 모았습니다. 공식 정답과 문항별 해설을 보고, 실제 시험처럼 타이머·OMR 로 풀어 보세요.`;
    const rows = [...mine]
      .sort((x, y) => y.year - x.year || x.slug.localeCompare(y.slug))
      .map((p) => `<a href="/${base}/${encodeURIComponent(p.slug)}/">${p.year}년 ${esc(p.label)} ${esc(sb)} <small>(${p.count}문항)</small></a>`)
      .join("");
    const dir = path.join(DIST, base, "s", slugPart(slugs.subjects, sb));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "index.html"),
      layout({
        exam,
        title: `${t} | 올테스트`,
        description: d,
        canonical: url,
        jsonld: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                { "@type": "ListItem", position: 1, name: "올테스트", item: `${SITE}/` },
                { "@type": "ListItem", position: 2, name: `${exam.name} 기출`, item: `${SITE}/${base}/` },
                { "@type": "ListItem", position: 3, name: `${sb} 기출`, item: url },
              ],
            },
            { "@type": "CollectionPage", name: t, description: d, url, inLanguage: "ko" },
          ],
        },
        body: `<nav class="crumb"><a href="/">올테스트</a> › <a href="/${base}/">${esc(exam.name)} 기출</a> › ${esc(sb)}</nav>
<h1>${esc(t.replace(" 정답·해설", ""))}</h1>
<p class="lead">${mine.length}회분 · ${n.toLocaleString()}문항 · 공식 정답과 문항별 AI 해설</p>
<div class="cta"><a class="btn" href="/#/x/${exam.id}">${esc(exam.name)} 실전 모의고사 풀기</a></div>
<section class="card"><h2>${esc(sb)} 연도별 기출문제</h2><div class="grid">${rows}</div></section>`,
      }),
    );
    pages++;
    urls.push({ loc: url, pri: "0.85", freq: "weekly", mod: maxDay(LAYOUT_MOD, ...mine.map((p) => p.mod)) });
    subjLinks.push(`<a class="chip" href="/${base}/s/${subjSlug(sb)}/">${esc(sb)} <small>${mine.length}회</small></a>`);
  }
  // 허브 소개: 이 시험의 기출을 데이터로 요약한 글 (링크 목록만 있는 페이지는 검색엔진이 가치 낮게 본다)
  const bySubj = subjOrder
    .map((sb) => {
      const mine = papers.filter((p) => p.subject === sb);
      if (!mine.length) return null;
      const ys = mine.map((p) => p.year);
      return { sb, n: mine.length, q: mine.reduce((k, p) => k + p.count, 0), a: Math.min(...ys), b: Math.max(...ys), ex: mine.filter((p) => p.explained).length };
    })
    .filter(Boolean);
  const exPapers = papers.filter((p) => p.explained).length;
  const counts = papers.map((p) => p.count);
  const usualCount = [...new Set(counts)].sort((a, b) => counts.filter((c) => c === b).length - counts.filter((c) => c === a).length)[0];
  const nChoice = exam.choices ?? 4;
  const distN = ansDist.slice(0, nChoice).reduce((a, b) => a + b, 0);
  const distLine = distN >= 200
    ? `<p>정답이 하나인 기출 ${distN.toLocaleString()}문항의 정답 번호는 ${ansDist.slice(0, nChoice).map((n, i) => `${CIRCLED[i]} ${f1(pct(n, distN))}%`).join(" · ")}로 나뉘어요. 특정 번호로 몰리지 않으니, 모르는 문항은 번호보다 선택지를 하나씩 지워 가며 고르는 편이 나아요.</p>`
    : "";
  const trendHi = trendOf(exam.id)
    .map((t) => {
      const mine = t.items.filter((x) => x.e === exam.id);
      if (mine.length < 40) return null;
      const top = t.units
        .map((u) => ({ name: u.name, n: mine.filter((x) => x.u === u.id).length }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 2);
      return `<li><a href="${trendUrl(t.fam)}">${esc(t.fam)}</a>: ${top.map((u) => `${esc(u.name)} ${f1(pct(u.n, mine.length))}%`).join(", ")} <small>(${mine.length.toLocaleString()}문항 기준)</small></li>`;
    })
    .filter(Boolean)
    .slice(0, 10);
  const pickTopics = [];
  for (const sb of subjOrder) for (const t of topics.filter((t) => t.label.startsWith(sb + " ")).slice(0, 2)) pickTopics.push(t);
  const intro = `<section class="card prose"><h2>${esc(exam.name)} 기출 한눈에 보기</h2>
<p>올테스트의 ${esc(exam.name)} 기출은 ${exam.source ? `${esc(exam.source)}에 공개된 ` : ""}${minY}~${maxY}년 문제지 ${papers.length}개, ${total.toLocaleString()}문항을 모았어요. 과목은 ${bySubj.length}개이고, 문제지 하나는 보통 ${usualCount}문항에 보기 ${nChoice}개예요.${exam.secPerQuestion ? ` 실전 모드는 문항당 ${exam.secPerQuestion}초(${usualCount}문항이면 ${Math.round((usualCount * exam.secPerQuestion) / 60)}분)로 시간을 재요.` : ""} 문항별 해설은 문제지 ${exPapers}개에 있고, 해설은 AI(Claude)로 만든 뒤 검수했어요.</p>
${distLine}
<div class="tw"><table class="trend"><thead><tr><th class="l">과목</th><th>문제지</th><th>문항</th><th>연도</th><th>해설</th></tr></thead><tbody>${bySubj
    .map((r) => `<tr><td class="l"><a href="/${base}/s/${subjSlug(r.sb)}/">${esc(r.sb)}</a></td><td>${r.n}</td><td>${r.q.toLocaleString()}</td><td>${r.a === r.b ? r.a : `${r.a}~${r.b}`}</td><td>${r.ex}/${r.n}</td></tr>`)
    .join("")}</tbody></table></div>
${trendHi.length ? `<h3>과목별로 가장 많이 나온 단원</h3><ul>${trendHi.join("")}</ul>` : ""}
${pickTopics.length ? `<h3>${topY}년 기출에 나온 주제</h3><ul>${pickTopics.slice(0, 16).map((t) => `<li><a href="${t.url}">${esc(t.label)}</a> — ${esc(t.kp)}</li>`).join("")}</ul>` : ""}
</section>`;
  const hubTitle = `${exam.name} 기출문제 정답·해설 전체 목록 (${minY}~${maxY}) | 올테스트`;
  const hubDesc = `${exam.desc} 기출 ${papers.length}개 문제지 ${total.toLocaleString()}문항의 정답표와 문항별 해설. ${subjOrder.join("·")}을 연도별로 보고 실제 시험처럼 풀어 보세요.`;
  fs.mkdirSync(path.join(DIST, base), { recursive: true });
  fs.writeFileSync(
    path.join(DIST, base, "index.html"),
    layout({
      exam,
      title: hubTitle,
      description: hubDesc,
      canonical: `${SITE}/${base}/`,
      jsonld: {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: hubTitle,
        description: hubDesc,
        url: `${SITE}/${base}/`,
        inLanguage: "ko",
      },
      body: `<nav class="crumb"><a href="/">올테스트</a> › ${esc(exam.name)} 기출</nav>
<h1>${esc(exam.name)} 기출문제 정답·해설 (${minY}~${maxY})</h1>
<p class="lead">문제지 ${papers.length}개 · ${total.toLocaleString()}문항 · 해설 ${exPapers}개 문제지</p>
<div class="cta"><a class="btn" href="/#/x/${exam.id}">실전 모의고사 풀기</a><a class="btn ghost" href="/#/x/${exam.id}">기출 섞어 풀기</a></div>
${intro}
<section class="card"><h2>과목별 기출문제 모음</h2><div class="chips">${subjLinks.join("")}</div></section>
${FAMS.some((t) => t.exams[exam.id] && hasBook(t.fam)) ? `<section class="card"><h2>과목별 교재</h2><p class="tip">기출에서 물어본 내용을 기준으로 쓴 단원별 이론 정리예요. 장마다 출제 포인트·함정·확인 문제가 있어요.</p><div class="chips">${FAMS.filter((t) => t.exams[exam.id] && hasBook(t.fam)).map((t) => `<a href="${bookUrl(t.fam)}">${esc(t.fam)} 교재</a>`).join("")}</div></section>` : ""}
${trendOf(exam.id).length ? `<section class="card"><h2>과목별 출제 경향 분석</h2><p class="tip">기출을 단원별로 나눠 세어 본 출제 비중과 최근 변화예요.</p><div class="chips">${trendOf(exam.id).map((t) => `<a href="${trendUrl(t.fam)}">${esc(t.fam)} 출제 경향</a>`).join("")}</div></section>` : ""}
${hubSections}`,
    }),
  );
  pages++;
  urls.push({ loc: `${SITE}/${base}/`, pri: "0.9", freq: "weekly", mod: maxDay(LAYOUT_MOD, ...papers.map((p) => p.mod)) });
  urls.push(
    ...papers.filter((p) => p.explained).map((p) => ({
      loc: `${SITE}/${base}/${encodeURIComponent(p.slug)}/`,
      pri: p.year >= maxY - 2 ? "0.8" : "0.6",
      freq: "monthly",
      mod: p.mod,
    })),
  );
  recentLinks.push(
    ...papers
      .filter((p) => p.year >= maxY - 1)
      .map((p) => `<li><a href="/${base}/${encodeURIComponent(p.slug)}/">${esc(p.title)}</a></li>`),
  );
  examSummaries.push({ exam, base, papers: papers.length, total, minY, maxY, subjects: subjOrder.slice(0, 8) });
  rssItems.push(...papers.filter((p) => p.explained && p.year >= maxY - 1).map((p) => ({ title: p.title, link: `${SITE}/${base}/${encodeURIComponent(p.slug)}/`, desc: `${p.title} — 공식 정답과 문항별 해설, 실제 시험처럼 풀기` })));
  return { papers: papers.length, total, minY, maxY };
}

const totals = { papers: 0, total: 0, minY: 9999, maxY: 0 };
for (const exam of CATALOG.exams) {
  const list = index.filter((p) => (p.exam ?? "psat") === exam.id);
  if (!list.length) continue;
  const t = buildExam(exam, list);
  totals.papers += t.papers;
  totals.total += t.total;
  totals.minY = Math.min(totals.minY, t.minY);
  totals.maxY = Math.max(totals.maxY, t.maxY);
}

// ── 정적 안내 페이지·출제 경향 페이지 (시험에 묶이지 않음)
function writePage(rel, { title, description, body, jsonld, pri = "0.5", freq = "monthly", mod = LAYOUT_MOD, math = false, go = null }) {
  const dir = path.join(DIST, rel);
  fs.mkdirSync(dir, { recursive: true });
  const canonical = `${SITE}/${rel}/`;
  fs.writeFileSync(
    path.join(dir, "index.html"),
    layout({ exam: null, math, go, title, description, canonical, body, jsonld: jsonld ?? { "@context": "https://schema.org", "@type": "WebPage", name: title, description, url: canonical, inLanguage: "ko" } }),
  );
  pages++;
  urls.push({ loc: canonical, pri, freq, mod });
}
const qCache = new Map();
function stemFor(pid, no) {
  if (!qCache.has(pid)) {
    const pp = path.join(DATA, "papers", `${pid}.json`);
    const tp = path.join(DATA, "text", `${pid}.json`);
    qCache.set(pid, { paper: fs.existsSync(pp) ? read(pp) : null, tx: fs.existsSync(tp) ? read(tp) : {} });
  }
  const { paper, tx } = qCache.get(pid);
  const t = tx[String(no)];
  if (t?.stem) { const s = plainOf(t.stem); return s.length > 110 ? s.slice(0, 110) + "…" : s; }
  const q = paper?.questions?.find((x) => x.no === no);
  return q && spacedOk(q.text) ? stemOf(q) : "";
}

const trendCards = [];
for (const t of TREND) {
  const ys = t.items.map((x) => x.y);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const recentFrom = maxY - 2;
  const recent = t.items.filter((x) => x.y >= recentFrom);
  const N = t.items.length, R = recent.length;
  // 여러 시험을 합쳐 센 과목: 시험별 문항 수 (최근 3년 변화가 어느 시험에서 왔는지 보이게)
  const mixOf = (xs) => Object.keys(t.exams).map((e) => ({ id: e, name: EXAM.get(e)?.name ?? e, n: xs.filter((x) => x.e === e).length })).sort((a, b) => b.n - a.n);
  const mixAll = mixOf(t.items), mixRecent = mixOf(recent);
  const multi = mixAll.length > 1;
  const mixText = (m) => m.map((x) => `${x.name} ${x.n}`).join(" · ");
  const lastYears = [...new Set(ys)].sort((a, b) => b - a).slice(0, 5).reverse();
  const rows = t.units
    .map((u) => {
      const mine = t.items.filter((x) => x.u === u.id);
      const r = recent.filter((x) => x.u === u.id).length;
      return { u, n: mine.length, share: pct(mine.length, N), rshare: pct(r, R), byYear: lastYears.map((y) => mine.filter((x) => x.y === y).length), mine };
    })
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);
  for (const r of rows) r.delta = R >= 30 ? r.rshare - r.share : 0;
  const top3 = rows.slice(0, 3);
  const top3share = top3.reduce((a, r) => a + r.share, 0);
  const ups = [...rows].filter((r) => r.delta >= 1.5).sort((a, b) => b.delta - a.delta).slice(0, 3);
  const downs = [...rows].filter((r) => r.delta <= -1.5).sort((a, b) => a.delta - b.delta).slice(0, 3);
  const examNames = Object.keys(t.exams).map((e) => EXAM.get(e)?.name ?? e);
  const subjNames = [...new Set(Object.values(t.exams).flat())];
  const maxShare = rows[0]?.share || 1;
  const title = `${t.fam} 기출 출제 경향 분석: 단원별 출제 비중과 최근 변화 (${minY}~${maxY})`;
  const desc = `${examNames.join("·")} ${t.fam} 기출 ${N.toLocaleString()}문항을 ${rows.length}개 단원으로 나눠 센 출제 비중. 가장 많이 나온 단원은 ${top3.map((r) => r.u.name).join(", ")}. 최근 3년 늘어난 단원과 공부 순서까지.`;
  const trendLine = R >= 30
    ? (ups.length
        ? `최근 3년(${recentFrom}~${maxY}, ${R}문항)만 보면 ${ups.map((r) => `<strong>${esc(r.u.name)}</strong>(${f1(r.share)}% → ${f1(r.rshare)}%)`).join(", ")}의 비중이 늘었어요.`
        : `최근 3년(${recentFrom}~${maxY}, ${R}문항)에도 단원별 비중은 전체 기간과 크게 다르지 않아요.`) +
      (downs.length ? ` 반대로 ${downs.map((r) => `${esc(r.u.name)}(${f1(r.share)}% → ${f1(r.rshare)}%)`).join(", ")}은 줄었어요.` : "")
    : `최근 3년 문항이 ${R}개뿐이라 최근 변화는 따로 계산하지 않았어요.`;
  // 여러 시험 합산일 때: 최근 3년 문항이 어느 시험에서 왔는지 변화 문장 앞에 먼저
  const zero = mixRecent.filter((x) => !x.n).map((x) => x.name);
  const mixLine = multi && R >= 30
    ? `<p class="mix"><strong>최근 3년 ${esc(t.fam)} ${R}문항: ${esc(mixText(mixRecent))}</strong>${zero.length ? `<br><small>${esc(zero.join("·"))} 기출은 최근 3년 문항이 없어, 아래 변화는 ${esc(mixRecent.filter((x) => x.n).map((x) => x.name).join("·"))} 기출 기준이에요.</small>` : ""}</p>`
    : "";
  const examples = top3
    .map((r) => {
      const picks = [...r.mine].sort((a, b) => b.y - a.y || a.no - b.no).filter((x) => PAPER.has(x.pid)).slice(0, 3);
      if (!picks.length) return "";
      return `<h3>${esc(r.u.name)}</h3><ul>${picks
        .map((x) => { const P = PAPER.get(x.pid); const st = stemFor(x.pid, x.no); return `<li><a href="${P.url}#q${x.no}">${esc(P.title.replace(" 기출문제 정답·해설", ""))} ${x.no}번</a>${st ? ` — ${esc(st)}` : ""}</li>`; })
        .join("")}</ul>`;
    })
    .join("");
  const table = `<div class="tw"><table class="trend"><thead><tr><th class="l">단원</th><th>전체 비중</th>${R >= 30 ? "<th>최근 3년</th>" : ""}${lastYears.map((y) => `<th>${y}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r) => `<tr><td class="l"><strong>${esc(r.u.name)}</strong><br><small>${esc(r.u.desc ?? "")}</small></td><td><span class="bar" style="width:${Math.max(4, Math.round((60 * r.share) / maxShare))}px"></span>${f1(r.share)}%<br><small>${r.n}문항</small></td>${R >= 30 ? `<td class="${r.delta >= 1.5 ? "up" : r.delta <= -1.5 ? "down" : ""}">${f1(r.rshare)}%${r.delta >= 1.5 ? " ▲" : r.delta <= -1.5 ? " ▼" : ""}</td>` : ""}${r.byYear.map((n) => `<td>${n || ""}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
  const firstExam = Object.keys(t.exams)[0];
  const body = `<nav class="crumb"><a href="/">올테스트</a> › <a href="/trend/">과목별 출제 경향</a> › ${esc(t.fam)}</nav>
<h1>${esc(title)}</h1>
<p class="lead">${multi ? esc(mixText(mixAll)) + "문항 · 합계" : esc(examNames.join(" · ")) + " ·"} 기출 ${N.toLocaleString()}문항 · 단원 ${rows.length}개</p>
<section class="card prose"><h2>한눈에 보기</h2>
<p>${esc(t.fam)}은(는) ${esc(examNames.join(", "))} 시험의 ${esc(subjNames.join("·"))} 과목에 나와요. 올테스트가 ${minY}~${maxY}년에 공개된 기출 ${N.toLocaleString()}문항을 ${rows.length}개 단원으로 나눠 세어 보니, 가장 많이 나온 단원은 ${top3.map((r) => `<strong>${esc(r.u.name)}</strong>(${f1(r.share)}%)`).join(", ")}이고 이 세 단원이 전체의 ${f1(top3share)}%를 차지했어요.</p>
${mixLine}<p>${trendLine}</p></section>
<section class="card prose"><h2>단원별 출제 비중</h2><p class="tip">오른쪽은 최근 ${lastYears.length}개 연도의 문항 수예요. ▲▼는 최근 3년 비중이 전체 기간보다 1.5%p 이상 늘거나 줄어든 단원이에요.${multi ? " 여러 시험의 기출을 합쳐 센 값이에요." : ""}</p>${mixLine}${table}</section>
<section class="card prose"><h2>공부 순서 제안</h2><ol>${rows.slice(0, 6).map((r) => `<li><strong>${esc(r.u.name)}</strong> — 전체 ${f1(r.share)}%${r.delta >= 1.5 ? ", 최근 비중 증가" : ""}</li>`).join("")}</ol>
<p>출제 비중이 큰 단원부터 기출을 풀고, 최근 비중이 늘어난 단원(▲)은 우선순위를 한 단계 올려 보세요. 비중이 작은 단원도 매년 1~2문항씩 나오는 경우가 많으니, 마지막에 기출로 한 번씩 확인하는 게 좋아요.</p></section>
${examples ? `<section class="card prose"><h2>많이 나온 단원의 최근 기출</h2>${examples}</section>` : ""}
<section class="card prose"><h2>이 분석은 이렇게 만들었어요</h2><p>시행 기관이 공개한 기출 문항마다 AI(Claude)가 단원을 붙이고, 올테스트가 연도별로 세어 계산했어요. 새 기출이 공개되면 매일 자동으로 다시 계산해요. 단원 구분은 올테스트가 정한 것이라 교재 목차와 다를 수 있고, 문항 하나가 여러 단원에 걸치면 가장 가까운 단원 하나로만 셌어요.</p></section>
<div class="cta">${hasBook(t.fam) ? `<a class="btn" href="${bookUrl(t.fam)}">📖 ${esc(t.fam)} 교재 보기</a>` : ""}<a class="btn${hasBook(t.fam) ? " ghost" : ""}" href="/#/x/${firstExam}/ai">${esc(EXAM.get(firstExam)?.name ?? "")} AI 모의고사 풀기</a>${Object.keys(t.exams).map((e) => `<a class="btn ghost" href="/${EXAM.get(e)?.seo ?? e}/">${esc(EXAM.get(e)?.name ?? e)} 기출 전체</a>`).join("")}</div>`;
  // 앱의 "출제 경향" 탭이 읽는 JSON (dist/data/trend/<계열>.json)
  fs.mkdirSync(path.join(DIST, "data", "trend"), { recursive: true });
  fs.writeFileSync(
    path.join(DIST, "data", "trend", `${t.fam}.json`),
    JSON.stringify({
      fam: t.fam, exams: examNames, subjects: subjNames, minY, maxY, n: N, recent: R >= 30 ? { from: recentFrom, n: R, mix: multi ? mixRecent : null } : null, mix: multi ? mixAll : null, years: lastYears,
      rows: rows.map((r) => ({ name: r.u.name, desc: r.u.desc ?? "", n: r.n, share: +f1(r.share), rshare: R >= 30 ? +f1(r.rshare) : null, byYear: r.byYear })),
      examples: top3.map((r) => ({
        unit: r.u.name,
        items: [...r.mine].sort((a, b) => b.y - a.y || a.no - b.no).filter((x) => PAPER.has(x.pid)).slice(0, 3)
          .map((x) => ({ url: `${PAPER.get(x.pid).url}#q${x.no}`, label: `${PAPER.get(x.pid).title.replace(" 기출문제 정답·해설", "")} ${x.no}번`, stem: stemFor(x.pid, x.no) })),
      })),
    }),
  );
  writePage(`trend/${t.fam}`, { title: `${title} | 올테스트`, description: desc, body, pri: "0.7", freq: "weekly", mod: maxDay(LAYOUT_MOD, t.mod) });
  trendCards.push({ t, examNames, N, top: top3[0]?.u.name });
}
// 출제 경향 목록
// 시험에 정해 둔 대표 과목 순서(예: 9급 국어·영어·한국사·헌법·행정법·행정학)를 먼저, 나머지는 문항 수 순
const subjRank = (e, t) => {
  const i = (e.subjects ?? []).findIndex((s) => s === t.fam || t.exams[e.id].some((x) => x === s || x.startsWith(s)));
  return i < 0 ? 999 : i;
};
fs.mkdirSync(path.join(DIST, "data", "trend"), { recursive: true });
fs.writeFileSync(
  path.join(DIST, "data", "trend", "index.json"),
  JSON.stringify(Object.fromEntries(CATALOG.exams.map((e) => [e.id, trendOf(e.id).sort((a, b) => subjRank(e, a) - subjRank(e, b) || b.cnt[e.id] - a.cnt[e.id]).map((t) => ({ fam: t.fam, n: t.cnt[e.id], subjects: t.exams[e.id] }))]).filter(([, v]) => v.length))),
);
{
  const byExam = CATALOG.exams
    .filter((e) => TREND.some((t) => t.exams[e.id]))
    .map((e) => `<section class="card"><h2>${esc(e.name)}</h2><div class="chips">${trendOf(e.id).map((t) => `<a href="${trendUrl(t.fam)}">${esc(t.fam)}</a>`).join("")}</div></section>`)
    .join("\n");
  const total = TREND.reduce((a, t) => a + t.items.length, 0);
  writePage("trend", {
    title: "과목별 기출 출제 경향 분석: 단원별 출제 비중 | 올테스트",
    description: `공무원·PSAT·자격증 ${TREND.length}개 과목의 기출 ${total.toLocaleString()}문항을 단원별로 나눠 센 출제 비중과 최근 3년 변화.`,
    pri: "0.8",
    freq: "weekly",
    mod: maxDay(LAYOUT_MOD, ...TREND.map((t) => t.mod)),
    body: `<nav class="crumb"><a href="/">올테스트</a> › 과목별 출제 경향</nav>
<h1>과목별 기출 출제 경향 분석</h1>
<p class="lead">${TREND.length}개 과목 · 기출 ${total.toLocaleString()}문항을 단원별로 나눠 셌어요</p>
<section class="card prose"><p>어느 단원이 몇 문항씩 나왔는지, 최근 3년 사이 늘거나 줄어든 단원은 어디인지 과목별로 정리했어요. 같은 과목이 여러 시험에 나오면(예: 9급·7급·지방직 행정법) 한 페이지에 모아 셌어요. 새 기출이 공개되면 매일 자동으로 다시 계산해요.</p></section>
${byExam}`,
  });
}
// ── 교재: data/book/<계열>/<단원 id>.md (단원 하나가 한 장, pipeline/book.py 로 넣는다)
// 글은 그대로 두고, 출제 비중·최근 3년 변화·이 단원 최근 기출은 빌드할 때마다 지금 기출로 다시 계산해 붙인다.
const BOOKS = []; // {t, chapters:[{no,u,ch,st}], written}
fs.rmSync(path.join(DIST, "book"), { recursive: true, force: true });
fs.rmSync(path.join(DIST, "data", "book"), { recursive: true, force: true });
const starOf = (rank, of) => (rank <= Math.max(1, Math.round(of * 0.2)) ? 3 : rank <= Math.round(of * 0.6) ? 2 : 1);
const stars = (n) => `<span class="star" title="${["", "가끔 나옴", "자주 나옴", "가장 많이 나옴"][n]}">${"★".repeat(n)}${"☆".repeat(3 - n)}</span>`;
for (const t of FAMS) {
  if (!hasBook(t.fam)) continue;
  const dir = path.join(BOOKDIR, BOOK_DIRS.get(t.fam.normalize("NFC")));
  const metaPath = path.join(dir, "book.json");
  const meta = fs.existsSync(metaPath) ? read(metaPath) : { chapters: {} };
  const ys = t.items.map((x) => x.y);
  const N = t.items.length, minY = N ? Math.min(...ys) : 0, maxY = N ? Math.max(...ys) : 0;
  const recent = t.items.filter((x) => x.y >= maxY - 2);
  const R = recent.length;
  const lastYears = [...new Set(ys)].sort((a, b) => b - a).slice(0, 5).reverse();
  const order = [...t.units].sort((a, b) => t.items.filter((x) => x.u === b.id).length - t.items.filter((x) => x.u === a.id).length);
  const chapters = t.units.map((u, i) => {
    const mine = t.items.filter((x) => x.u === u.id);
    const share = pct(mine.length, N);
    const rshare = R >= 30 ? pct(recent.filter((x) => x.u === u.id).length, R) : null;
    const f = path.join(dir, `${u.id}.md`);
    const ch = fs.existsSync(f) ? parseChapter(fs.readFileSync(f, "utf8")) : null;
    if (ch?.errors.length) console.warn(`book: ${t.fam} ${u.id} — ${ch.errors[0]}`);
    const rank = order.indexOf(u) + 1;
    return { no: i + 1, u, ch: ch && !ch.errors.length ? ch : null, mine, n: mine.length, share, rshare, delta: rshare == null ? 0 : rshare - share, rank, star: starOf(rank, t.units.length), byYear: lastYears.map((y) => mine.filter((x) => x.y === y).length), info: meta.chapters?.[u.id] ?? {}, mod: modOf(f) };
  });
  const written = chapters.filter((c) => c.ch);
  if (!written.length) continue;
  const examIds = Object.keys(t.exams);
  const examNames = examIds.map((e) => EXAM.get(e)?.name ?? e);
  const firstExam = examIds[0];
  const hasTrend = TREND.includes(t);
  const go = { href: bookUrl(t.fam), label: `${t.fam} 교재 차례` };
  const arrow = (c) => (c.delta >= 1.5 ? ` <span class="up">▲</span>` : c.delta <= -1.5 ? ` <span class="down">▼</span>` : "");
  const famMod = maxDay(LAYOUT_MOD, t.mod, ...written.map((c) => c.mod));
  const cta = `<div class="cta"><a class="btn" href="/#/x/${firstExam}/ai">${esc(EXAM.get(firstExam)?.name ?? "")} AI 모의고사 풀기</a>${hasTrend ? `<a class="btn ghost" href="${trendUrl(t.fam)}">${esc(t.fam)} 출제 경향</a>` : ""}${examIds.slice(0, 3).map((e) => `<a class="btn ghost" href="/${EXAM.get(e)?.seo ?? e}/">${esc(EXAM.get(e)?.name ?? e)} 기출 전체</a>`).join("")}</div>`;

  for (const c of written) {
    const { ch, u } = c;
    const prev = [...chapters].reverse().find((x) => x.no < c.no && x.ch), next = chapters.find((x) => x.no > c.no && x.ch);
    const title = `${u.name} 핵심 정리 — ${t.fam} 교재 ${c.no}장`;
    const desc = `${ch.leadText.slice(0, 110)} ${examNames.slice(0, 3).join("·")} ${t.fam} 기출 ${c.n}문항의 출제 포인트, 자주 틀리는 함정, 확인 문제까지.`;
    const picks = [...c.mine].sort((a, b) => b.y - a.y || a.no - b.no).filter((x) => PAPER.has(x.pid)).slice(0, 6);
    const statLine = N
      ? `<b>출제 비중 ${f1(c.share)}%</b> ${stars(c.star)} · ${t.fam} 기출 ${N.toLocaleString()}문항 가운데 ${c.n}문항 (${t.units.length}개 단원 중 ${c.rank}위)${c.rshare != null ? ` · 최근 3년 ${f1(c.rshare)}%${arrow(c)}` : ""}${lastYears.length ? `<br><span class="yrs">연도별 문항 수: ${lastYears.map((y, i) => `${y}년 ${c.byYear[i]}`).join(" · ")}</span>` : ""}`
      : "";
    const toc = [...ch.sections.map((s) => [s.id, s.h]), ["points", "시험에 나오는 포인트"], ["traps", "자주 틀리는 함정"], ["quiz", "확인 문제"]];
    const body = `<nav class="crumb"><a href="/">올테스트</a> › <a href="/book/">교재</a> › <a href="${bookUrl(t.fam)}">${esc(t.fam)}</a> › ${c.no}장</nav>
<p class="bk-no">${esc(t.fam)} 교재 · ${c.no}장</p>
<h1>${esc(u.name)}</h1>
<p class="bk-lead">${ch.lead}</p>
${statLine ? `<aside class="card bk-stat">${statLine}</aside>` : ""}
<nav class="bk-toc"><strong>이 장의 차례</strong><ol>${toc.map(([id, h]) => `<li><a href="#${id}">${esc(h)}</a></li>`).join("")}</ol></nav>
<article class="bk">
${ch.sections.map((s) => `<section id="${s.id}"><h2>${esc(s.h)}</h2>\n${s.html}</section>`).join("\n")}
<section id="points" class="card bk-points"><h2>시험에 나오는 포인트</h2><ul>${ch.points.map((x) => `<li>${x}</li>`).join("")}</ul></section>
<section id="traps" class="card bk-traps"><h2>자주 틀리는 함정</h2><ul>${ch.traps.map((x) => (x.html ? `<li>${x.html}</li>` : `<li><span class="x"><i>✗</i> ${x.x}</span><span class="o"><i>✓</i> ${x.o}</span></li>`)).join("")}</ul></section>
<section id="quiz" class="card bk-quiz"><h2>확인 문제</h2><ol>${ch.quiz.map((x) => `<li>${x.q}<details><summary>답 보기</summary><div>${x.a}</div></details></li>`).join("")}</ol></section>
</article>
${picks.length ? `<section class="card prose"><h2>이 단원 최근 기출</h2><p class="tip">공식 정답과 문항별 해설로 이어져요.</p><ul>${picks.map((x) => { const P = PAPER.get(x.pid); const st = stemFor(x.pid, x.no); return `<li><a href="${P.url}#q${x.no}">${esc(P.title.replace(/ 기출문제 정답(·해설)?$/, ""))} ${x.no}번</a>${st ? ` — ${esc(st)}` : ""}</li>`; }).join("")}</ul></section>` : ""}
<nav class="bk-pn">${prev ? `<a href="${bookUrl(t.fam, prev.no)}"><small>← ${prev.no}장</small>${esc(prev.u.name)}</a>` : "<span></span>"}${next ? `<a class="n" href="${bookUrl(t.fam, next.no)}"><small>${next.no}장 →</small>${esc(next.u.name)}</a>` : "<span></span>"}</nav>
${cta}
<p class="tip">이 장은 AI(Claude)가 ${esc(t.fam)} 기출${c.info.n ? ` ${c.info.n}문항(${c.info.upto ?? maxY}년까지)` : ""}의 출제 내용을 바탕으로 쓰고, 다른 AI 검수자가 기출·시행 법령과 대조해 고쳤어요${c.info.updated ? ` (${c.info.updated} 기준)` : ""}. 공식 교재가 아니며 오류가 있을 수 있어요. 틀린 곳을 발견하면 <a href="/contact/">알려 주세요</a>. 위 출제 비중과 최근 기출은 새 기출이 공개될 때마다 다시 계산해요.</p>`;
    const canonical = `${SITE}${bookUrl(t.fam, c.no)}`;
    const cmod = maxDay(LAYOUT_MOD, c.mod);
    writePage(`book/${t.fam}/${c.no}`, {
      title: `${title} | 올테스트`, description: desc, body, math: ch.math, go, pri: "0.7", freq: "monthly", mod: cmod,
      jsonld: { "@context": "https://schema.org", "@graph": [
        { "@type": "Article", headline: title, description: desc, inLanguage: "ko", url: canonical, mainEntityOfPage: canonical, ...(cmod ? { dateModified: cmod } : {}), ...(c.info.written ? { datePublished: c.info.written } : {}), author: { "@type": "Organization", name: "올테스트", url: SITE }, publisher: { "@type": "Organization", name: "올테스트", url: SITE }, about: `${t.fam} ${u.name}`, isAccessibleForFree: true },
        { "@type": "BreadcrumbList", itemListElement: [["올테스트", `${SITE}/`], ["교재", `${SITE}/book/`], [t.fam, `${SITE}${bookUrl(t.fam)}`], [`${c.no}장 ${u.name}`, canonical]].map(([name, item], i) => ({ "@type": "ListItem", position: i + 1, name, item })) },
      ] },
    });
  }

  // 과목 차례
  const first = [...written].sort((a, b) => b.n - a.n).slice(0, 5);
  const upChapters = written.filter((c) => c.delta >= 1.5).sort((a, b) => b.delta - a.delta).slice(0, 3);
  const tTitle = `${t.fam} 핵심 이론 정리: 기출${N ? ` ${N.toLocaleString()}문항` : ""}으로 쓴 단원별 교재 (${chapters.length}장)`;
  const tDesc = `${examNames.slice(0, 4).join("·")} ${t.fam}의 시험 범위를 ${chapters.length}개 장으로 정리한 무료 교재. 장마다 개념 설명, 시험에 나오는 포인트, 자주 틀리는 함정, 확인 문제와 단원별 출제 비중까지.`;
  writePage(`book/${t.fam}`, {
    title: `${tTitle} | 올테스트`, description: tDesc, pri: "0.8", freq: "weekly", mod: famMod, go: { href: "/book/", label: "과목별 교재" },
    body: `<nav class="crumb"><a href="/">올테스트</a> › <a href="/book/">교재</a> › ${esc(t.fam)}</nav>
<h1>${esc(t.fam)} 교재: 기출로 쓴 단원별 핵심 이론</h1>
<p class="lead">${esc(examNames.join(" · "))} · ${chapters.length}장${written.length < chapters.length ? ` (${written.length}장 공개)` : ""}${N ? ` · 기출 ${N.toLocaleString()}문항(${minY}~${maxY}) 기준` : ""}</p>
<section class="card prose"><h2>이 교재는</h2>
<p>${esc(t.fam)}의 시험 범위를 ${chapters.length}개 장으로 나눠, 장마다 <strong>개념 설명 → 시험에 나오는 포인트 → 자주 틀리는 함정 → 확인 문제</strong> 순서로 정리했어요. ${N ? `실제 기출 ${N.toLocaleString()}문항에서 물어본 내용을 빠짐없이 담는 것을 기준으로 썼고, ` : ""}장마다 그 단원이 시험에서 차지하는 비중과 최근 기출을 함께 보여 줘요.</p>
${first.length && N ? `<p><strong>먼저 볼 장</strong>: ${first.map((c) => `<a href="${bookUrl(t.fam, c.no)}">${c.no}장 ${esc(c.u.name)}</a>(${f1(c.share)}%)`).join(", ")}. 이 ${first.length}개 장이 전체 출제의 ${f1(first.reduce((a, c) => a + c.share, 0))}%예요.${upChapters.length ? ` 최근 3년에 비중이 늘어난 장은 ${upChapters.map((c) => `<a href="${bookUrl(t.fam, c.no)}">${c.no}장 ${esc(c.u.name)}</a>`).join(", ")}.` : ""}</p>` : ""}</section>
<section class="card"><h2>차례</h2><ol class="bk-list">${chapters
      .map((c) => `<li><span class="no">${c.no}장</span>${c.ch ? `<a href="${bookUrl(t.fam, c.no)}">${esc(c.u.name)}</a>` : `<span class="soon">${esc(c.u.name)} (준비 중)</span>`}<span class="sh">${N ? `${stars(c.star)} <b>${f1(c.share)}%</b>${arrow(c)}` : ""}</span><small>${esc(c.ch ? c.ch.leadText : (c.u.desc ?? ""))}</small></li>`)
      .join("")}</ol>
<p class="tip">★은 출제 비중 순위(★★★ 상위 20%), %는 이 과목 기출에서 그 단원이 차지한 비중, ▲▼는 최근 3년 비중이 전체 기간보다 1.5%p 이상 늘거나 줄어든 단원이에요. 새 기출이 공개되면 다시 계산해요.</p></section>
${cta}
<section class="card prose"><h2>이렇게 만들고 고쳐요</h2><p>AI(Claude)가 단원별 기출의 출제 내용과 해설을 읽고 장을 쓰면, 다른 AI 검수자가 집필자가 보지 않은 기출과 지금 시행 중인 법령 원문에 대조해 틀린 곳을 고치고 빠진 내용을 보태요. 새 기출이 쌓이면 그 단원의 장을 다시 손봐요. 공식 교재가 아니며 오류가 있을 수 있어요. 틀린 곳은 <a href="/contact/">알려 주세요</a>.</p></section>`,
  });
  // 앱의 "교재" 탭이 읽는 JSON
  fs.mkdirSync(path.join(DIST, "data", "book"), { recursive: true });
  fs.writeFileSync(
    path.join(DIST, "data", "book", `${t.fam}.json`),
    JSON.stringify({ fam: t.fam, n: N, minY, maxY, total: chapters.length, written: written.length, recent: R >= 30,
      chapters: chapters.map((c) => ({ no: c.no, title: c.u.name, lead: c.ch ? c.ch.leadText : (c.u.desc ?? ""), n: c.n, share: +f1(c.share), star: c.star, up: c.delta >= 1.5, down: c.delta <= -1.5, url: c.ch ? bookUrl(t.fam, c.no) : null })) }),
  );
  BOOKS.push({ t, chapters, written: written.length, examNames, N });
}
const bookOf = (examId) => BOOKS.filter((b) => b.t.exams[examId]);
const bookFams = new Set(BOOKS.map((b) => b.t.fam));
if (BOOKS.length) {
  fs.writeFileSync(
    path.join(DIST, "data", "book", "index.json"),
    JSON.stringify(Object.fromEntries(CATALOG.exams.map((e) => [e.id, bookOf(e.id).sort((a, b) => subjRank(e, a.t) - subjRank(e, b.t) || b.t.cnt[e.id] - a.t.cnt[e.id]).map((b) => ({ fam: b.t.fam, subjects: b.t.exams[e.id], written: b.written, total: b.chapters.length }))]).filter(([, v]) => v.length))),
  );
  const nCh = BOOKS.reduce((a, b) => a + b.written, 0);
  writePage("book", {
    title: "과목별 무료 교재: 기출로 쓴 단원별 핵심 이론 정리 | 올테스트",
    description: `공무원·PSAT·자격증 ${BOOKS.length}개 과목, ${nCh.toLocaleString()}개 장. 실제 기출에서 물어본 내용을 기준으로 쓴 단원별 이론 정리와 출제 포인트, 함정, 확인 문제.`,
    pri: "0.8", freq: "weekly", mod: maxDay(LAYOUT_MOD, ...BOOKS.map((b) => b.t.mod)), go: { href: "/trend/", label: "과목별 출제 경향" },
    body: `<nav class="crumb"><a href="/">올테스트</a> › 교재</nav>
<h1>과목별 교재</h1>
<p class="lead">${BOOKS.length}개 과목 · ${nCh.toLocaleString()}개 장 · 모두 무료</p>
<section class="card prose"><p>시험 범위를 단원별로 한 장씩 정리한 교재예요. 실제 기출에서 물어본 내용을 빠짐없이 담는 것을 기준으로 쓰고, 장마다 <strong>개념 설명 → 시험에 나오는 포인트 → 자주 틀리는 함정 → 확인 문제</strong>와 그 단원의 출제 비중을 함께 실었어요. 같은 과목이 여러 시험에 나오면(예: 9급·7급·지방직 행정법) 한 교재로 묶었어요.</p></section>
${CATALOG.exams.filter((e) => bookOf(e.id).length).map((e) => `<section class="card"><h2>${esc(e.name)}</h2><div class="chips">${bookOf(e.id).sort((a, b) => subjRank(e, a.t) - subjRank(e, b.t) || b.t.cnt[e.id] - a.t.cnt[e.id]).map((b) => `<a href="${bookUrl(b.t.fam)}">${esc(b.t.fam)}</a>`).join("")}</div></section>`).join("\n")}`,
  });
}
// 소개·정책·문의
const CONTACT = process.env.VITE_CONTACT || "";
const REPO = "https://github.com/jungtaejoon/psat-mock";
const contactHtml = `${CONTACT ? `<li>이메일: <a href="${CONTACT.includes("@") ? `mailto:${esc(CONTACT)}` : esc(CONTACT)}">${esc(CONTACT.replace(/^mailto:/, ""))}</a></li>` : ""}<li>GitHub 이슈: <a href="${REPO}/issues">${REPO.replace("https://", "")}/issues</a> (공개 게시판이라 개인정보는 적지 말아 주세요)</li>`;
const EFFECTIVE = "2026-12-15";
writePage("about", {
  title: "올테스트 소개 | 공무원·자격증 기출 모의고사",
  description: "올테스트는 공무원·PSAT·자격증 기출을 실제 시험처럼 풀고 해설로 복습하는 무료 모의고사 사이트예요. 운영 방식과 콘텐츠를 만드는 방법을 소개합니다.",
  body: `<nav class="crumb"><a href="/">올테스트</a> › 소개</nav>
<h1>올테스트 소개</h1>
<section class="card prose">
<p>올테스트(alltests.ai.kr)는 9급·7급·지방직 공무원, PSAT, 공인중개사·사회복지사 1급·세무사 등 ${examSummaries.length}개 시험의 기출문제를 실제 시험처럼 풀어 볼 수 있는 무료 모의고사 사이트예요. 회원가입 없이 누구나 쓸 수 있어요.</p>
<h2>무엇을 할 수 있나요</h2><ul>
<li><strong>기출 풀기</strong>: ${totals.minY}~${totals.maxY}년 기출 ${totals.papers.toLocaleString()}개 문제지, ${totals.total.toLocaleString()}문항. 실전 모드(시험별 제한 시간·OMR 답안지)와 연습 모드(문항마다 채점·해설)가 있어요.</li>
<li><strong>문항별 해설</strong>: 근거 → 선택지별 판단 → 시간 단축 팁 순서로 정리했어요.</li>
<li><strong>과목별 출제 경향</strong>: 기출을 단원별로 나눠 센 <a href="/trend/">출제 비중과 최근 변화</a>를 과목마다 보여 줘요.</li>
${HAS_BOOK.size ? `<li><strong>과목별 교재</strong>: 기출에서 물어본 내용을 기준으로 쓴 <a href="/book/">단원별 이론 정리</a>. 장마다 출제 포인트·함정·확인 문제가 있어요.</li>\n` : ""}<li><strong>AI 모의고사</strong>: 기출의 단원별 출제 흐름을 본떠 새로 만든 문항으로, 풀 때마다 다른 시험지가 나와요.</li>
<li><strong>기록·오답노트</strong>: 풀이 기록은 이용자의 기기(브라우저)에만 저장돼요.</li></ul>
<h2>콘텐츠는 어디서 오나요</h2>
<p>문제와 정답은 인사혁신처(사이버국가고시센터), 한국산업인력공단(큐넷) 등 시행 기관이 공개한 자료이고, 출처를 각 페이지에 밝혀요. 공공누리 표시가 있는 자료는 그 조건에 따라 씁니다. 최종(확정) 정답이 발표되면 그것을 반영해요.</p>
<p>해설, 출제 경향 분석, AI 모의고사 문항은 AI(Claude)를 이용해 만들고 올테스트가 검수 절차를 거쳐 올려요. AI 모의고사 문항은 정답을 모르는 다른 AI가 다시 풀어 답이 같을 때만 싣고, 기출과 거의 같은 문항은 빼요. 그래도 오류가 있을 수 있어서, 문항마다 🚨 정답 이상해요 버튼으로 알려 주시면 고칩니다. 해설은 공식 해설이 아니에요.</p>
<h2>운영</h2>
<p>개인이 운영하는 사이트예요. 광고와 후원으로 운영비(서버·AI 사용료)를 충당해요. 문의·저작권 관련 요청은 <a href="/contact/">문의</a> 페이지를 봐 주세요.</p>
</section>`,
});
writePage("privacy", {
  title: "개인정보처리방침 | 올테스트",
  description: "올테스트가 처리하는 정보, 쿠키와 광고, 이용자의 권리를 안내합니다.",
  body: `<nav class="crumb"><a href="/">올테스트</a> › 개인정보처리방침</nav>
<h1>개인정보처리방침</h1>
<section class="card prose">
<p>올테스트(alltests.ai.kr, 이하 "사이트")는 이용자의 개인정보를 소중히 여기며, 「개인정보 보호법」 등 관련 법령을 지킵니다. 사이트는 회원가입이 없고, 이름·전화번호·이메일 같은 정보를 받지 않아요.</p>
<h2>1. 기기에만 저장되는 정보</h2>
<p>풀이 기록, 오답노트, 다시 보기 표시, 펜 필기, 화면 설정은 이용자의 브라우저 저장소(localStorage)에만 저장되고 사이트 서버로 보내지 않아요. 브라우저의 사이트 데이터를 지우면 함께 삭제돼요.</p>
<h2>2. 이용자가 직접 남기는 정보 (수험생 이야기)</h2>
<p>수험생 이야기에 글을 남기거나 반응(😵 🤔 😌 👍 🚨)을 누르면, 입력한 닉네임·글 내용·반응과 작성 시각, 그리고 브라우저에서 무작위로 만든 기기 식별값이 저장돼요. 기기 식별값은 본인 글 삭제와 중복 반응 방지에만 쓰여요. 저장은 Supabase(데이터베이스 서비스)를 이용해요. 글에 개인정보를 적지 말아 주세요. 신고가 쌓이거나 운영 원칙에 어긋나는 글은 숨길 수 있어요. 본인 글은 같은 기기에서 직접 지울 수 있고, 다른 삭제 요청은 <a href="/contact/">문의</a>로 받아요.</p>
<h2>3. 방문 통계</h2>
<p>어떤 화면이 몇 번 열렸는지, 처음에 어느 사이트에서 왔는지, 어떤 기능이 쓰였는지를 날짜별 횟수로만 셉니다. IP 주소, 쿠키, 기기 식별값, 풀이 기록은 보내지 않아요. 주소 뒤에 <code>?notrack=1</code>을 붙여 한 번 열면 그 브라우저는 더 이상 세지 않아요.</p>
<h2>4. 광고와 쿠키</h2>
<p>사이트는 Google AdSense 광고를 게재할 수 있어요. Google 등 제3자 광고 사업자는 쿠키를 사용해 이용자가 이 사이트나 다른 사이트를 방문한 기록을 바탕으로 광고를 보여 줄 수 있어요. Google의 광고 쿠키 사용으로 Google과 파트너는 이용자의 방문 기록에 맞는 광고를 제공할 수 있어요.</p>
<ul><li>맞춤 광고는 <a href="https://adssettings.google.com/" rel="nofollow">Google 광고 설정</a>에서 끌 수 있어요.</li>
<li>다른 광고 사업자의 맞춤 광고 쿠키는 <a href="https://www.aboutads.info/choices/" rel="nofollow">aboutads.info</a>에서 끌 수 있어요.</li>
<li>Google의 데이터 사용 방식: <a href="https://policies.google.com/technologies/partner-sites" rel="nofollow">Google 파트너 사이트의 데이터 사용</a></li>
<li>브라우저 설정에서 쿠키 저장을 거부할 수 있어요. 이 경우에도 기출 풀기는 그대로 쓸 수 있어요.</li></ul>
<h2>5. 호스팅과 외부 서비스</h2>
<p>사이트는 GitHub Pages와 Cloudflare Pages(문제지 PDF)에서 제공돼요. 이 서비스들은 보안과 운영을 위해 접속 기록(IP 주소 등)을 자체 정책에 따라 처리할 수 있어요. 글꼴과 수식 표시를 위해 jsDelivr CDN을 써요.</p>
<h2>6. 보관 기간</h2>
<p>수험생 이야기의 글과 반응은 이용자가 지우거나 삭제를 요청할 때까지 보관해요. 방문 통계는 개인을 알아볼 수 없는 횟수 자료라 별도 기한 없이 보관해요.</p>
<h2>7. 이용자의 권리와 문의</h2>
<p>이용자는 자신이 남긴 정보의 열람·삭제를 요청할 수 있어요. 개인정보 관련 문의와 요청은 아래로 보내 주세요.</p><ul>${contactHtml}</ul>
<h2>8. 바뀌는 경우</h2>
<p>이 방침이 바뀌면 이 페이지에 시행일과 함께 알려요.</p>
<p class="tip">시행일: ${EFFECTIVE}</p>
</section>`,
});
writePage("terms", {
  title: "이용약관 | 올테스트",
  description: "올테스트 이용 조건, 콘텐츠의 출처와 이용 범위, 책임의 한계를 안내합니다.",
  body: `<nav class="crumb"><a href="/">올테스트</a> › 이용약관</nav>
<h1>이용약관</h1>
<section class="card prose">
<h2>1. 서비스</h2><p>올테스트는 공개된 기출문제를 풀고 복습할 수 있는 무료 학습 서비스예요. 회원가입 없이 이용할 수 있고, 서비스 내용은 예고 없이 바뀌거나 중단될 수 있어요.</p>
<h2>2. 콘텐츠의 출처와 이용</h2><p>문제와 정답의 저작권은 각 시행 기관에 있으며, 공개 조건(공공누리 등)에 따라 제공해요. 해설·출제 경향 분석·AI 모의고사 문항은 학습용으로 개인이 자유롭게 볼 수 있지만, 대량으로 복제해 다른 서비스에 다시 게시하는 것은 허용하지 않아요.</p>
<h2>3. 정확성</h2><p>해설과 AI 모의고사 문항은 AI로 만들고 검수하지만 오류가 있을 수 있고, 공식 해설이 아니에요. 정답은 시행 기관의 최종(확정) 정답을 따르며, 시험 준비의 최종 판단은 공식 자료를 기준으로 해 주세요. 사이트 이용으로 생긴 결과에 대해 운영자는 법령이 허용하는 범위에서 책임지지 않아요.</p>
<h2>4. 수험생 이야기</h2><p>욕설, 비방, 광고, 개인정보, 저작권 침해 글은 쓰지 말아 주세요. 이런 글은 알림 없이 숨기거나 지울 수 있어요. 글의 책임은 작성자에게 있어요.</p>
<h2>5. 광고</h2><p>사이트에는 광고가 표시될 수 있어요. 광고 내용과 광고주 사이트의 거래는 각 광고주의 책임이에요. 시험을 푸는 화면에는 광고를 넣지 않아요.</p>
<h2>6. 문의</h2><ul>${contactHtml}</ul>
<p class="tip">시행일: ${EFFECTIVE}</p>
</section>`,
});
writePage("contact", {
  title: "문의 | 올테스트",
  description: "올테스트 문의, 오류 제보, 저작권·게시 중단 요청 방법을 안내합니다.",
  body: `<nav class="crumb"><a href="/">올테스트</a> › 문의</nav>
<h1>문의</h1>
<section class="card prose">
<h2>연락처</h2><ul>${contactHtml}</ul>
<h2>이렇게 보내 주시면 빨라요</h2><ul>
<li><strong>정답·해설 오류</strong>: 문항 아래 🚨 정답 이상해요 버튼을 누르거나, 시험 이름·연도·과목·문항 번호를 적어 보내 주세요.</li>
<li><strong>저작권·게시 중단 요청</strong>: 해당 페이지 주소와 권리 관계를 알려 주시면 확인 후 바로 조치해요.</li>
<li><strong>수험생 이야기 글 삭제</strong>: 글이 있는 페이지 주소와 닉네임을 알려 주세요.</li>
<li><strong>제휴·기타</strong>: 자유롭게 보내 주세요.</li></ul>
<p>보통 며칠 안에 답해요.</p>
</section>`,
});

// sitemap (홈은 가장 최근에 바뀐 페이지 날짜)
urls[0].mod = maxDay(...urls.map((u) => u.mod));
fs.writeFileSync(
  path.join(DIST, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u.loc}</loc>${u.mod ? `<lastmod>${u.mod}</lastmod>` : ""}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join("\n")}
</urlset>
`,
);

// 홈 index.html 의 정적 대체 내용(#root 안)에 최근 기출 링크를 채운다 — JS 를 실행하지 않는 수집기도 링크를 따라가게
const cats = [...new Set(examSummaries.map((x) => x.exam.category))];
const examsHtml = cats
  .map(
    (c) =>
      `<h2>${esc(c)} 기출문제</h2><ul>` +
      examSummaries
        .filter((x) => x.exam.category === c)
        .map(
          (x) =>
            `<li><a href="/${x.base}/">${esc(x.exam.name)} 기출문제 정답·해설 (${x.minY}~${x.maxY}, ${x.total.toLocaleString()}문항)</a> — ${esc(x.subjects.join("·"))}</li>`,
        )
        .join("") +
      "</ul>",
  )
  .join("");
// RSS (네이버 서치어드바이저 제출용): 최근 연도 문제지 페이지
const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>올테스트 기출문제 정답·해설</title>
<link>${SITE}/</link>
<description>공무원·자격증 기출문제를 실제 시험처럼 풀고 문항별 해설로 복습하는 무료 모의고사</description>
<language>ko</language>
<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${rssItems
  .slice(0, 300)
  .map((it) => `<item><title>${esc(it.title)}</title><link>${it.link}</link><guid>${it.link}</guid><description>${esc(it.desc)}</description></item>`)
  .join("\n")}
</channel></rss>
`;
fs.writeFileSync(path.join(DIST, "rss.xml"), rss);

const homePath = path.join(DIST, "index.html");
const home = fs.readFileSync(homePath, "utf8");
fs.writeFileSync(
  homePath,
  home
    .replace("<!--SEO_EXAMS-->", examsHtml)
    .replace(/__EXAMS__/g, String(examSummaries.length))
    .replace("<!--SEO_RECENT-->", recentLinks.slice(0, 80).join(""))
    .replace(/__TOTAL__/g, totals.total.toLocaleString())
    .replace(/__PAPERS__/g, String(totals.papers))
    .replace(/__RANGE__/g, `${totals.minY}~${totals.maxY}`),
);

console.log(`seo: ${pages} pages, sitemap ${urls.length} urls`);
