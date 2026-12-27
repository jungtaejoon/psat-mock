/**
 * 교재 한 장(data/book/<과목>/<단원>.md)을 읽어 HTML 조각으로 바꾼다.
 * build-seo.mjs(사이트 빌드)와 book-check.mjs(집필 뒤 검사)가 같이 쓴다.
 *
 * 쓸 수 있는 문법만 받는다: # 제목, > 요약, ## / ### 소제목, 문단, - 목록(들여쓰기 2칸으로 한 단계 더),
 * 1. 번호 목록, | 표 |, > 인용, ``` 코드, **굵게**, `코드`, 수식 \( \) · \[ \].
 * 꼭 있어야 하는 마지막 세 절: "시험에 나오는 포인트", "자주 틀리는 함정", "확인 문제".
 */
import katex from "katex";

const escHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const SPECIAL = { points: /^시험에 나오는 포인트/, traps: /^자주 틀리는 함정/, quiz: /^확인 문제/ };

function math(src, display, ctx) {
  ctx.math = true;
  try {
    return katex.renderToString(src.trim(), { displayMode: display, throwOnError: true, strict: "ignore", output: "html" });
  } catch (e) {
    ctx.errors.push(`수식 오류: ${src.trim().slice(0, 70)} — ${String(e.message).replace(/^KaTeX parse error: /, "").slice(0, 110)}`);
    return `<code>${escHtml(src)}</code>`;
  }
}

/** 한 줄 안의 글: 코드·수식을 먼저 떼어 두고 나머지를 이스케이프한 뒤 굵게만 살린다 */
export function inline(text, ctx) {
  const keep = [];
  const stash = (html) => `\u0001${keep.push(html) - 1}\u0001`;
  let s = String(text);
  s = s.replace(/`([^`\n]+)`/g, (m, c) => stash(`<code>${escHtml(c)}</code>`));
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (m, a) => stash(math(a, true, ctx)));
  s = s.replace(/\\\(([\s\S]+?)\\\)/g, (m, a) => stash(math(a, false, ctx)));
  const dollar = /\$[^$\n]*(?:\\[a-zA-Z]+|[\^_{}])[^$\n]*\$/.exec(s);
  if (dollar) ctx.errors.push(`수식은 $ 가 아니라 \\( \\) 로 감싸야 해요: ${dollar[0].slice(0, 60)}`);
  if (/\\(?:frac|sqrt|times|cdot|alpha|beta|theta|sum|int|Delta|omega|mu|pi|leq|geq|rightarrow)\b/.test(s))
    ctx.errors.push(`\\( \\) 밖에 수식 명령이 있어요: ${s.replace(/\u0001\d+\u0001/g, "…").slice(0, 70)}`);
  if (/\]\((?:https?:|\/|#)/.test(s)) ctx.errors.push(`링크는 쓸 수 없어요: ${s.slice(0, 60)}`);
  if (/<\/?(?:br|sub|sup|b|i|u|span|div|p|table|td|tr|ul|li|strong|em)\b[^>]*>/i.test(s)) ctx.errors.push(`HTML 태그는 쓸 수 없어요: ${s.slice(0, 60)}`);
  s = escHtml(s);
  s = s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  if (/\*\*/.test(s)) ctx.warnings.push(`짝이 안 맞는 ** : ${text.slice(0, 50)}`);
  return s.replace(/\u0001(\d+)\u0001/g, (m, i) => keep[+i]);
}

const LIST = /^(\s*)([-*•]|\d{1,2}[.)])\s+(.*)$/;
const indentOf = (l) => /^\s*/.exec(l)[0].replace(/\t/g, "  ").length;

/** 목록 덩어리 → [{ordered, text, child: [줄]}] (같은 들여쓰기의 항목만 형제) */
export function listItems(lines) {
  const base = indentOf(lines[0]);
  const items = [];
  for (const raw of lines) {
    const m = LIST.exec(raw);
    if (m && indentOf(raw) <= base + 1) items.push({ ordered: /\d/.test(m[2]), text: m[3], child: [] });
    else if (items.length) items[items.length - 1].child.push(raw);
  }
  for (const it of items) {
    // 목록 표시가 없는 이어진 줄은 본문에 붙인다
    while (it.child.length && it.child[0].trim() && !LIST.test(it.child[0]) && !/^\s*(?:```|\||>|\\\[)/.test(it.child[0])) it.text += " " + it.child.shift().trim();
    const min = Math.min(...it.child.filter((l) => l.trim()).map(indentOf), 99);
    it.child = it.child.map((l) => l.replace(/\t/g, "  ").slice(Math.min(min, indentOf(l))));
  }
  return items;
}

function splitRow(line) {
  // 수식·코드 안의 | 는 칸 구분이 아니다
  const cells = [];
  let cur = "", depth = 0, code = false;
  const s = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < s.length; i++) {
    const two = s.slice(i, i + 2);
    if (two === "\\(" || two === "\\[") depth++;
    if (two === "\\)" || two === "\\]") depth = Math.max(0, depth - 1);
    if (two === "\\|") { cur += "|"; i++; continue; }
    if (s[i] === "`") code = !code;
    if (s[i] === "|" && !depth && !code) { cells.push(cur.trim()); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

/** 줄 묶음 → HTML */
export function blocks(lines, ctx, br = false) {
  const out = [];
  let i = 0;
  const isStart = (l) => /^\s*(?:#{1,6}\s|```|\||>|\\\[)/.test(l) || LIST.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) buf.push(lines[i++]);
      if (i >= lines.length) ctx.errors.push("닫히지 않은 ``` 코드 블록");
      i++;
      out.push(`<pre><code>${escHtml(buf.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*\\\[/.test(line)) {
      const buf = [line];
      while (!/\\\]/.test(buf[buf.length - 1]) && i + 1 < lines.length) buf.push(lines[++i]);
      i++;
      const src = buf.join("\n");
      const m = /^\s*\\\[([\s\S]+?)\\\]\s*(.*)$/.exec(src);
      if (!m) { ctx.errors.push(`닫히지 않은 \\[ 수식: ${src.slice(0, 50)}`); continue; }
      out.push(`<div class="eq">${math(m[1], true, ctx)}</div>${m[2].trim() ? `<p>${inline(m[2].trim(), ctx)}</p>` : ""}`);
      continue;
    }
    const h = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      if (h[1].length !== 3) ctx.errors.push(`소제목은 ## 와 ### 만 쓸 수 있어요: ${line.trim().slice(0, 50)}`);
      out.push(`<h3>${inline(h[2].replace(/\s*#+\s*$/, ""), ctx)}</h3>`);
      i++;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) buf.push(lines[i++]);
      const rows = buf.map(splitRow);
      const sep = rows[1] && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
      if (!sep) { ctx.errors.push(`표 둘째 줄은 |---|---| 여야 해요: ${buf[0].slice(0, 50)}`); continue; }
      const n = rows[0].length;
      if (rows.some((r, k) => k !== 1 && r.length !== n)) ctx.errors.push(`표의 칸 수가 줄마다 달라요: ${buf[0].slice(0, 50)}`);
      const tr = (r, tag) => `<tr>${r.map((c) => `<${tag}>${inline(c, ctx)}</${tag}>`).join("")}</tr>`;
      out.push(`<div class="tw"><table><thead>${tr(rows[0], "th")}</thead><tbody>${rows.slice(2).map((r) => tr(r, "td")).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${blocks(buf, ctx, true)}</blockquote>`);
      continue;
    }
    if (LIST.test(line)) {
      const buf = [];
      const base = indentOf(line);
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          // 빈 줄 뒤에 같은 목록이 이어질 때만 계속
          const nx = lines.slice(i + 1).find((x) => x.trim());
          if (nx !== undefined && (indentOf(nx) > base || (LIST.test(nx) && indentOf(nx) === base))) { i++; continue; }
          break;
        }
        if (indentOf(l) <= base && !LIST.test(l)) break;
        if (indentOf(l) < base) break;
        buf.push(l);
        i++;
      }
      const items = listItems(buf);
      const tag = items[0]?.ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.text, ctx)}${it.child.some((l) => l.trim()) ? blocks(it.child, ctx) : ""}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) { i++; continue; }
    const buf = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isStart(lines[i])) buf.push(lines[i++].trim());
    // 인용(조문·예문) 안에서는 줄바꿈을 살린다
    out.push(`<p>${br ? buf.map((b) => inline(b, ctx)).join("<br>") : inline(buf.join(" "), ctx)}</p>`);
  }
  return out.join("\n");
}

const plain = (html) => html.replace(/<span class="katex[\s\S]*?<\/span><\/span><\/span>/g, "수식").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/g, " ").replace(/\s+/g, " ").trim();

/**
 * 교재 한 장을 읽는다.
 * @returns {{title, lead, leadText, sections:[{h,id,html}], points:[html], traps:[{x,o}|{html}], quiz:[{q,a}], math, chars, errors, warnings}}
 */
export function parseChapter(src, { min = 0, title: wantTitle } = {}) {
  const ctx = { errors: [], warnings: [], math: false };
  const lines = String(src).replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const t = /^#\s+(.*)$/.exec(lines[i] ?? "");
  if (!t) ctx.errors.push("첫 줄은 '# 단원 이름' 이어야 해요");
  const title = t ? t[1].trim() : "";
  if (wantTitle && title && title !== wantTitle) ctx.errors.push(`제목은 단원 이름 그대로 "${wantTitle}" 이어야 해요 (지금: "${title}")`);
  if (t) i++;
  // ## 로 절을 나눈다 (코드 블록 안은 건드리지 않음)
  const parts = [{ h: null, lines: [] }];
  let fence = false;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) fence = !fence;
    const m = !fence && /^##\s+(.*)$/.exec(l);
    if (m) parts.push({ h: m[1].replace(/\s*#+\s*$/, "").trim(), lines: [] });
    else if (!fence && /^#\s+/.test(l)) ctx.errors.push(`# 제목은 맨 위 한 번만: ${l.slice(0, 40)}`);
    else parts[parts.length - 1].lines.push(l);
  }
  // 요약: 제목 바로 아래 > 인용
  const head = parts[0].lines;
  let k = 0;
  while (k < head.length && !head[k].trim()) k++;
  const leadLines = [];
  while (k < head.length && /^\s*>/.test(head[k])) leadLines.push(head[k++].replace(/^\s*>\s?/, "").trim());
  const lead = inline(leadLines.join(" "), ctx);
  const leadText = plain(lead);
  if (leadText.length < 40) ctx.errors.push("제목 아래에 '> ' 로 시작하는 요약(2~3문장)이 있어야 해요");
  if (leadText.length > 400) ctx.warnings.push(`요약이 너무 길어요 (${leadText.length}자)`);
  if (head.slice(k).some((l) => l.trim())) ctx.errors.push("요약과 첫 '## ' 소제목 사이에 다른 글이 있어요. 본문은 ## 소제목 아래에 써 주세요");

  const sections = [];
  let points = null, traps = null, quiz = null;
  for (const p of parts.slice(1)) {
    const body = p.lines;
    const first = body.findIndex((l) => l.trim());
    const listLines = first < 0 ? [] : body.slice(first);
    if (SPECIAL.points.test(p.h)) {
      if (!listLines.length || !LIST.test(listLines[0])) { ctx.errors.push("'시험에 나오는 포인트'는 '- ' 목록으로만 써 주세요"); continue; }
      points = listItems(listLines.filter((l) => l.trim())).map((it) => inline(it.text, ctx) + (it.child.some((l) => l.trim()) ? blocks(it.child, ctx) : ""));
    } else if (SPECIAL.traps.test(p.h)) {
      if (!listLines.length || !LIST.test(listLines[0])) { ctx.errors.push("'자주 틀리는 함정'은 '- ✗ 틀린 말 → ✓ 바른 말' 목록으로만 써 주세요"); continue; }
      traps = listItems(listLines.filter((l) => l.trim())).map((it) => {
        const full = it.text + (it.child.length ? " " + it.child.map((l) => l.trim()).join(" ") : "");
        const m = /^✗\s*([\s\S]+?)\s*(?:→|->|⇒)\s*✓\s*([\s\S]+)$/.exec(full);
        if (!m) { ctx.errors.push(`함정은 '✗ 틀린 말 → ✓ 바른 말' 꼴이어야 해요: ${full.slice(0, 50)}`); return { html: inline(full, ctx) }; }
        return { x: inline(m[1], ctx), o: inline(m[2], ctx) };
      });
    } else if (SPECIAL.quiz.test(p.h)) {
      if (!listLines.length || !LIST.test(listLines[0])) { ctx.errors.push("'확인 문제'는 '1. 문제' 와 그 아래 '   - 답: …' 으로만 써 주세요"); continue; }
      quiz = listItems(listLines.filter((l) => l.trim())).map((it) => {
        const kids = it.child.filter((l) => l.trim());
        const ai = kids.findIndex((l) => /^\s*[-*•]\s*답\s*[:：]/.test(l));
        if (ai < 0) { ctx.errors.push(`확인 문제에 '   - 답: …' 줄이 없어요: ${it.text.slice(0, 40)}`); return { q: inline(it.text, ctx), a: "" }; }
        const extra = kids.slice(0, ai);
        const ans = [kids[ai].replace(/^\s*[-*•]\s*답\s*[:：]\s*/, ""), ...kids.slice(ai + 1).map((l) => l.trim())].join(" ");
        return { q: inline(it.text, ctx) + (extra.length ? blocks(extra, ctx) : ""), a: inline(ans, ctx) };
      });
    } else {
      if (points || traps || quiz) ctx.errors.push(`본문 절("${p.h}")은 '시험에 나오는 포인트' 앞에 와야 해요`);
      sections.push({ h: p.h, id: `s${sections.length + 1}`, html: blocks(body, ctx) });
    }
  }
  const chars = sections.reduce((a, s) => a + plain(s.html).length, 0);
  if (sections.length < 3) ctx.errors.push(`본문 절(## 소제목)이 3개 이상이어야 해요 (지금 ${sections.length}개)`);
  if (sections.some((s) => plain(s.html).length < 60)) ctx.errors.push(`내용이 거의 없는 절이 있어요: ${sections.filter((s) => plain(s.html).length < 60).map((s) => s.h).join(", ")}`);
  if (!points) ctx.errors.push("'## 시험에 나오는 포인트' 절이 없어요");
  else if (points.length < 5) ctx.errors.push(`'시험에 나오는 포인트'는 5개 이상 (지금 ${points.length}개)`);
  if (!traps) ctx.errors.push("'## 자주 틀리는 함정' 절이 없어요");
  else if (traps.length < 3) ctx.errors.push(`'자주 틀리는 함정'은 3개 이상 (지금 ${traps.length}개)`);
  if (!quiz) ctx.errors.push("'## 확인 문제' 절이 없어요");
  else if (quiz.length < 4) ctx.errors.push(`'확인 문제'는 4개 이상 (지금 ${quiz.length}개)`);
  if (min && chars < min) ctx.errors.push(`본문이 너무 짧아요: ${chars}자 (최소 ${min}자)`);
  return { title, lead, leadText, sections, points: points ?? [], traps: traps ?? [], quiz: quiz ?? [], math: ctx.math, chars, errors: ctx.errors, warnings: ctx.warnings };
}
