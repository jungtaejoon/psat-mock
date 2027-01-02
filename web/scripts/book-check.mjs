/**
 * 교재 한 장(.md)이 사이트에 올릴 수 있는 꼴인지 검사한다. 사이트 빌드와 같은 변환기를 쓴다.
 *   node web/scripts/book-check.mjs <파일.md> [--min 2400] [--title "단원 이름"] [--html 미리보기.html]
 * 문제가 있으면 줄마다 적고 종료 코드 1.
 */
import fs from "node:fs";
import { parseChapter } from "./book-md.mjs";

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const min = Number(opt("--min") ?? 0);
const title = opt("--title");
const html = opt("--html");
const jobs = opt("--jobs");
if (jobs) {
  // 여러 장을 한 번에: [{file, min, title}] → [{file, errors, warnings, chars}] (pipeline/book.py accept 가 쓴다)
  const out = JSON.parse(fs.readFileSync(jobs, "utf8")).map((j) => {
    const ch = parseChapter(fs.readFileSync(j.file, "utf8"), { min: j.min, title: j.title });
    return { file: j.file, errors: ch.errors, warnings: ch.warnings, chars: ch.chars };
  });
  // 출력이 64KB를 넘으면 파이프에서 잘리므로, 다 쓴 뒤에 끝낸다
  await new Promise((r) => process.stdout.write(JSON.stringify(out) + "\n", r));
  process.exit(0);
}
let bad = 0;
for (const f of args) {
  const ch = parseChapter(fs.readFileSync(f, "utf8"), { min, title });
  for (const e of ch.errors) console.log(`오류: ${e}`);
  for (const w of ch.warnings) console.log(`주의: ${w}`);
  console.log(`${ch.errors.length ? "실패" : "통과"}: ${f} — 본문 ${ch.chars}자, 절 ${ch.sections.length}개, 포인트 ${ch.points.length}, 함정 ${ch.traps.length}, 확인 문제 ${ch.quiz.length}`);
  if (ch.errors.length) bad++;
  if (html) fs.writeFileSync(html, `<meta charset="utf-8"><h1>${ch.title}</h1><blockquote>${ch.lead}</blockquote>${ch.sections.map((s) => `<h2>${s.h}</h2>${s.html}`).join("")}`);
}
process.exit(bad ? 1 : 0);
