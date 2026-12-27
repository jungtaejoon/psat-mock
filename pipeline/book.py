#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""교재(과목별 단원 교재) 만들기·갱신 도구.

교재 한 장 = 과목 계열(data/bank/families.json)의 단원 하나 = data/book/<계열>/<단원 id>.md
글은 AI 에이전트가 쓰고, 이 도구는 그 앞뒤(자료 묶음 만들기, 검사해서 넣기, 다시 볼 장 찾기)를 맡는다.

  python3 pipeline/book.py prep <작업 폴더> [--fam 행정법 ...] [--unit u07,u20] [--missing] [--refresh] [--min-new 1]
      집필 자료(<단원>.gen.md)와 검수 자료(<단원>.chk.md)를 만든다. --missing 은 아직 안 쓴 장만,
      --refresh 는 쓴 뒤 새 기출이 나온 장만 골라 갱신 자료(<단원>.upd.md)를 만든다.
  python3 pipeline/book.py accept <작업 폴더> [--date 2026-12-27] [--draft-ok]
      에이전트가 쓴 <단원>.final.md 를 사이트와 같은 변환기로 검사해 통과한 것만 data/book 에 넣는다.
  python3 pipeline/book.py status [--json]
      과목별로 쓴 장 수와, 새 기출이 나와 다시 볼 장.

사이트 쪽은 web/scripts/build-seo.mjs 가 data/book 을 읽어 /book/<계열>/<장>/ 페이지를 만든다.
출제 비중·최근 변화·최근 기출 링크는 빌드할 때마다 다시 계산하므로 글을 고치지 않아도 늘 최신이다.
"""
import collections
import datetime
import functools
import html
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BANK = ROOT / "data" / "bank"
BOOK = ROOT / "data" / "book"
DATA = ROOT / "web" / "public" / "data"
CHECK = ROOT / "web" / "scripts" / "book-check.mjs"
LAW = ROOT / "pipeline" / "lawtext.py"
CIRCLED = "①②③④⑤⑥⑦"


@functools.lru_cache(maxsize=None)
def jload(path):
    p = pathlib.Path(path)
    return json.loads(p.read_text(encoding="utf8")) if p.exists() else {}


@functools.lru_cache(maxsize=1)
def ctx():
    papers = {p["id"]: p for p in jload(DATA / "index.json")["papers"]}
    exams = {e["id"]: e for e in json.loads((ROOT / "web" / "src" / "exams.json").read_text(encoding="utf8"))["exams"]}
    return papers, exams, jload(BANK / "families.json")


def fam_data(fam):
    """단원 목록과 단원별 기출 [(pid, no, year, exam id)] (최신순)"""
    papers, _exams, _ = ctx()
    d = jload(BANK / "units" / f"{fam}.json")
    allit = {**d.get("inferred", {}), **d.get("items", {})}
    ids = {u["id"] for u in d["units"]}
    by = collections.defaultdict(list)
    for k, u in allit.items():
        pid, no = k.rsplit("#", 1)
        p = papers.get(pid)
        if p and u in ids:
            by[u].append((pid, int(no), p["year"], p["exam"]))
    for v in by.values():
        v.sort(key=lambda x: (-x[2], x[0], x[1]))
    return d["units"], by


def plain(s):
    s = re.sub(r"</(p|div|tr|li)>|<br\s*/?>", "\n", str(s or ""))
    s = re.sub(r"</t[dh]>", " | ", s)
    s = re.sub(r"<img[^>]*>", "[그림]", s)
    s = html.unescape(re.sub(r"<[^>]+>", "", s))
    return re.sub(r"[ \t]+", " ", re.sub(r"\s*\n\s*", "\n", s)).strip()


def cut(s, n):
    return s if len(s) <= n else s[:n].rstrip() + " …(줄임)"


def question(pid, no):
    """문항 하나: 글·정답·해설. 글자로 옮긴 판이 없으면 PDF 에서 뽑은 글을 쓴다"""
    paper = jload(DATA / "papers" / f"{pid}.json")
    q = next((x for x in paper.get("questions", []) if x["no"] == no), None)
    tx = jload(DATA / "text" / f"{pid}.json").get(str(no))
    ex = jload(DATA / "explanations" / f"{pid}.json").get(str(no)) or {}
    if tx and tx.get("stem"):
        stem, choices = plain(tx["stem"]), [plain(c) for c in tx.get("choices", [])]
    else:
        stem, choices = (q or {}).get("text", "").strip(), []
    return {
        "stem": stem,
        "choices": choices,
        "answer": (q or {}).get("answer", []),
        "kp": (ex.get("key_point") or "").strip(),
        "ex": (ex.get("explanation") or "").strip(),
        "notes": ex.get("choices") or [],
        "tip": (ex.get("tip") or "").strip(),
        "text": bool(tx and tx.get("stem")),
        "fig": bool(tx and tx.get("figs")),
    }


def label(pid, year):
    papers, exams, _ = ctx()
    p = papers[pid]
    g = p.get("group") or ""
    name = exams.get(p["exam"], {}).get("name", p["exam"])
    return f"{year} {g if g and g != '필기' else name}"


def evenly(xs, k):
    if k <= 0 or not xs:
        return []
    if len(xs) <= k:
        return list(xs)
    step = len(xs) / k
    return [xs[int(i * step)] for i in range(k)]


def pick(items):
    """집필자에게 통째로 줄 문항(최근 위주)과 검수자가 대조할 문항(집필자에게 원문을 안 준 것).
    지문이 긴 과목(PSAT·독해)은 글자 수 한도 안에서 문항 수를 줄인다"""
    n = len(items)
    k_gen = max(8, min(22, round(8 + n * 0.1)))
    k_chk = max(6, min(10, round(4 + n * 0.05)))
    # 그림이 있는 문항은 글만으로는 뜻이 덜 통하므로 뒤로 미룬다 (모자라면 쓴다)
    ok = [x for x in items if not question(x[0], x[1])["fig"]]
    if len(ok) < k_gen + k_chk:
        ok = sorted(items, key=lambda x: (-x[2], x[0], x[1]))
    recent = ok[: round(k_gen * 0.6)]
    gen = recent + evenly(ok[len(recent):], k_gen - len(recent))
    rest = [x for x in ok if x not in gen]
    chk = evenly(rest, k_chk)
    if len(chk) < min(k_chk, len(ok)):
        chk += evenly([x for x in gen if x not in chk], min(k_chk, len(ok)) - len(chk))

    def within(xs, budget, least):
        out, used = [], 0
        for x in xs:
            size = len(fmt_q(x))
            if len(out) >= least and used + size > budget:
                continue
            out.append(x)
            used += size
        return out

    return within(gen, 30000, 6), within(chk, 16000, 5)


def fmt_q(x, with_expl=True, with_answer=True):
    pid, no, year, _e = x
    q = question(pid, no)
    out = [f"### [{label(pid, year)}] {pid}#{no}", cut(q["stem"], 1100)]
    out += [f"{CIRCLED[i]} {cut(c, 320)}" for i, c in enumerate(q["choices"])]
    if with_answer:
        out.append("정답: " + ("".join(CIRCLED[a - 1] for a in q["answer"]) or "?"))
    if with_expl:
        if q["kp"]:
            out.append(f"핵심: {q['kp']}")
        if q["ex"]:
            out.append("해설: " + cut(q["ex"], 1000))
        if q["notes"]:
            out.append("선택지별: " + " / ".join(f"{CIRCLED[i]} {cut(str(c), 160)}" for i, c in enumerate(q["notes"])))
    return "\n".join(out)


def stats(fam):
    units, by = fam_data(fam)
    allx = [x for v in by.values() for x in v]
    N = len(allx)
    years = sorted({x[2] for x in allx})
    max_y = years[-1] if years else 0
    recent = [x for x in allx if x[2] >= max_y - 2]
    rank = sorted(units, key=lambda u: -len(by[u["id"]]))
    out = {}
    for u in units:
        mine = by[u["id"]]
        r = [x for x in mine if x[2] >= max_y - 2]
        out[u["id"]] = {
            "n": len(mine), "N": N, "share": 100 * len(mine) / N if N else 0,
            "rshare": 100 * len(r) / len(recent) if len(recent) >= 30 else None, "R": len(recent),
            "rank": rank.index(u) + 1, "of": len(units), "minY": years[0] if years else 0, "maxY": max_y,
            "by_year": {y: sum(1 for x in mine if x[2] == y) for y in years[-6:]},
        }
    return out


def target_chars(n):
    return int(round(min(8000, max(3500, 3000 + 28 * n)) / 100) * 100)


def who(fam):
    _p, exams, fams = ctx()
    ids = []
    subs = []
    for k in fams.get(fam, {}):
        e, sb = k.split("|")
        if e not in ids:
            ids.append(e)
        if sb not in subs:
            subs.append(sb)
    return [exams.get(e, {}).get("name", e) for e in ids], subs


FORMAT = """```
# {name}

> 요약 2~3문장: 이 단원이 무엇을 다루고 시험에서 어떻게 나오는지.

## (본문 소제목)
본문 …

## (본문 소제목 — 필요한 만큼, 3개 이상)
…

## 시험에 나오는 포인트
- 그 자체로 참인 한 문장 (8~15개. 기출에서 실제로 정답·오답을 가른 판단 기준)

## 자주 틀리는 함정
- ✗ 틀린 표현 → ✓ 바른 내용 (4~8개. 기출 오답 선택지에서 되풀이되는 바꿔치기)

## 확인 문제
1. 새로 만든 문제 (O/X, 단답, 계산 가운데 단원에 맞는 것. 5~8개)
   - 답: 답과 한 줄 이유
```

쓸 수 있는 문법은 이것뿐이다: `## 소제목`, `### 작은 소제목`, 문단, `- ` 목록(두 칸 들여 한 단계 더), `1. ` 번호 목록, `| 표 |`(둘째 줄은 `|---|---|`), `> ` 인용(조문·예문), ``` 코드 블록, `**굵게**`, `` `코드` ``.
수식은 반드시 `\\( … \\)`(줄 안)나 `\\[ … \\]`(따로 한 줄)로 감싼 LaTeX 로 쓴다. `$` 는 쓰지 않는다. 링크·그림·HTML 태그는 쓸 수 없다.
제목(`# `)은 단원 이름 그대로, 마지막 세 절의 이름도 위 그대로 쓴다."""

WRITE_GUIDE = """## 무엇을 쓰나
- 아래 "지금까지 시험에 나온 포인트"가 이 단원의 실제 출제 범위다. 여기 나온 내용은 빠짐없이 본문에서 설명한다. 여러 번 나온 것일수록 자세히.
- 기출에 아직 안 나왔더라도 단원 설명에 들어 있는 기본 내용은 짧게 채워 체계를 갖춘다.
- 다른 장의 범위는 쓰지 않는다. 꼭 필요하면 "○장 참고"라고만 한다.
- 지식 과목(법·이론·암기)은 개념 → 요건·효과 → 구별 기준·비교 → 조문·판례 순으로, 계산 과목은 공식 → 푸는 순서 → 숫자를 넣은 예제로, 독해·추론·언어 과목은 문제 유형 → 푸는 순서 → 짧은 예시로 쓴다.
- 최근에 되풀이해 나온 포인트는 본문에서 그렇다고 짚는다("최근 자주 나온다" 정도. 연도는 자료에 있는 것만).

## 정확성 (가장 중요)
- 확실하지 않은 것은 쓰지 않는다. 조문 번호·숫자(기간·금액·비율·연도)·판례 결론은 자료에 있거나 확실히 아는 것만 쓴다. 기억이 흐리면 숫자를 빼고 원칙만 쓴다.
- 법령은 지금 시행 중인 것이 기준이다. 조문 번호나 숫자를 쓸 때는 `{law} "<법령 이름>" <조 번호>` 또는 `{law} "<법령 이름>" --grep <낱말>` 로 시행 중인 원문을 확인한다(법 과목이면 꼭). 기출 당시와 법이 달라졌으면 지금 법으로 쓰고 한마디 덧붙인다.
- 기출 해설과 내가 아는 것이 다르면 원문·근거를 확인해 맞는 쪽으로 쓴다. 확인이 안 되면 그 내용은 뺀다.
- 판례는 "판례는 ~라고 본다"처럼 결론을 쓴다. 사건번호는 확실할 때만.
- 학설 대립은 시험이 묻는 범위(통설·판례)만.
- 기출 문장을 통째로 베끼지 않는다. 설명하는 글로 다시 쓴다.

## 문체
- 수험서 문체로 짧고 단정하게: "~한다", "~이다". 인사말, "이 장에서는 ~를 알아본다" 같은 군말, 격려하는 말은 쓰지 않는다.
- 핵심 용어는 **굵게**, 비교는 표로, 나열은 목록으로. 한 문단은 서너 문장 이내.
- 독자는 이 과목을 처음 공부하는 수험생이다. 낯선 용어는 처음 나올 때 한 번 풀어 쓴다."""


def lawcmd(paths):
    return f'LAWCACHE="{paths["cache"]}" python3 "{LAW}"'


def bundle_gen(fam, u, no, units, by, st, paths):
    exams, subs = who(fam)
    mine = by[u["id"]]
    s = st[u["id"]]
    gen, _chk = pick(mine)
    tgt = target_chars(s["n"])
    tested = collections.OrderedDict()
    for x in mine:
        kp = question(x[0], x[1])["kp"]
        if kp:
            tested.setdefault(kp, []).append(label(x[0], x[2]))
    L = [
        f"# 교재 집필 자료: 「{fam}」 {no}장 「{u['name']}」",
        "",
        f"당신은 {'·'.join(exams)} 수험생이 읽을 「{fam}」 교재의 {no}장을 쓴다. 이 장만 읽고도 이 단원에서 나오는 문제를 풀 수 있어야 한다.",
        "",
        WRITE_GUIDE.format(law=lawcmd(paths)),
        "",
        "## 형식 (검사기가 확인한다)",
        FORMAT.format(name=u["name"]),
        "",
        "## 할 일",
        f"1. 이 자료를 끝까지 읽는다.",
        f"2. 본문 {tgt:,}자 안팎(마지막 세 절은 빼고 센다. 최소 {int(tgt * 0.6):,}자)으로 장을 써서 `{paths['draft']}` 에 저장한다.",
        f"3. `node \"{CHECK}\" \"{paths['draft']}\" --min {int(tgt * 0.6)} --title \"{u['name']}\"` 를 돌려 \"통과\"가 나올 때까지 고친다.",
        "4. 마지막 답은 한 줄: `통과 <본문 글자 수>` 또는 `실패 <이유>`.",
        "",
        "도구 호출은 아낀다: 이 자료는 한 번에 끝까지 읽고, 장은 한 번에 써서 저장하고, 법령 확인은 한 명령에 여러 조문을 묶는다(`명령 \"법 이름\" 17 18 19; 명령 \"다른 법\" --grep 낱말`). 저장소의 다른 파일은 읽지 않아도 된다.",
        "",
        "## 과목과 단원",
        f"- 과목: {fam} — {'·'.join(exams)} ({'·'.join(subs)})",
        f"- 이 장: {no}. {u['name']} — {u.get('desc', '')}",
        "",
        "## 과목 전체 차례 (다른 장의 범위는 쓰지 않는다)",
    ]
    L += [f"{i}. {x['name']} — {x.get('desc', '')}" for i, x in enumerate(units, 1)]
    L += [
        "",
        "## 출제 통계",
        f"- 이 단원 기출 {s['n']}문항 / 과목 전체 {s['N']:,}문항 ({s['share']:.1f}%, {s['of']}개 단원 중 {s['rank']}위) · {s['minY']}~{s['maxY']}년",
    ]
    if s["rshare"] is not None:
        L.append(f"- 최근 3년 비중 {s['rshare']:.1f}%")
    L.append("- 연도별 문항 수: " + " · ".join(f"{y}년 {c}" for y, c in s["by_year"].items()))
    L += ["", f"## 지금까지 시험에 나온 포인트 (이 단원 기출 {s['n']}문항 전부, 최신순)"]
    if tested:
        L += [f"- {kp} ({', '.join(v[:3])}{' 등 ' + str(len(v)) + '번' if len(v) > 3 else ''})" for kp, v in tested.items()]
    else:
        L.append("- (이 단원으로 분류된 기출이 아직 없다. 단원 설명과 과목 차례에 맞춰 기본 내용을 쓴다.)")
    L += ["", f"## 기출 원문과 해설 ({len(gen)}문항, 최근 위주)", "출제 방식과 오답 선택지가 무엇을 바꿔치기하는지 보는 용도다. 해설은 AI 가 쓴 것이라 틀릴 수 있다.", ""]
    L += [fmt_q(x) + "\n" for x in gen]
    return "\n".join(L), tgt


def bundle_chk(fam, u, no, units, by, st, paths):
    exams, _subs = who(fam)
    mine = by[u["id"]]
    s = st[u["id"]]
    _gen, chk = pick(mine)
    tgt = target_chars(s["n"])
    tested = collections.OrderedDict()
    for x in mine:
        kp = question(x[0], x[1])["kp"]
        if kp:
            tested.setdefault(kp, 0)
            tested[kp] += 1
    L = [
        f"# 교재 검수 자료: 「{fam}」 {no}장 「{u['name']}」",
        "",
        f"당신은 {'·'.join(exams)} 수험서의 검수자다. `{paths['draft']}` 는 다른 사람이 쓴 「{fam}」 교재 {no}장의 초안이다. 틀린 내용이 수험생에게 그대로 전해지지 않게 하는 것이 당신의 일이다. 초안이 맞을 것이라고 믿지 말고 하나씩 확인한다.",
        "",
        "## 할 일",
        "1. **사실 확인**: 본문·포인트·함정·확인 문제의 진술을 하나씩 확인한다. 틀린 것, 지금 시행 중인 법령이나 통설·판례와 다른 것, 숫자·조문 번호·판례 결론이 의심스러운 것을 찾는다.",
        f"   법령은 `{lawcmd(paths)} \"<법령 이름>\" <조 번호>` 또는 `{lawcmd(paths)} \"<법령 이름>\" --grep <낱말>` 로 지금 시행 중인 원문을 볼 수 있다. 본문에 나온 조문 번호·기간·금액·비율은 이것으로 확인한다.",
        "2. **기출 대조**: 아래 '대조용 기출'을 하나씩, 초안만 보고 풀 수 있는지 본다. 초안의 설명이 공식 정답과 어긋나면 초안이 틀린 것이다(그 뒤 법이 바뀌어 정답이 달라진 경우는 지금 법이 기준). 초안만으로 풀 수 없으면 내용이 빠진 것이다.",
        "3. **범위 확인**: '시험에 나온 포인트' 가운데 초안에 설명이 없는 것을 찾는다.",
        "4. **확인 문제 풀기**: 초안의 확인 문제를 직접 풀어 답이 맞는지, 본문만으로 풀리는지 본다.",
        f"5. **고친다**: 틀린 곳은 바로잡고, 빠진 내용은 알맞은 절에 보탠다. 확인하지 못한 의심스러운 내용은 지우거나 숫자를 뺀다. 초안의 문체와 형식은 그대로 둔다. 고친 장 전체를 `{paths['final']}` 에 저장한다(고칠 것이 없으면 초안 그대로).",
        f"6. `node \"{CHECK}\" \"{paths['final']}\" --min {int(tgt * 0.6)} --title \"{u['name']}\"` 가 \"통과\"할 때까지 고친다.",
        f"7. 검수 기록을 `{paths['review']}` 에 JSON 으로 저장한다:",
        '   `{"fixed":[{"was":"틀렸던 말","now":"고친 말","why":"근거"}],"added":["보탠 내용"],"removed":["확인 못 해 지운 내용"],"holdout":{"total":대조용 기출 수,"before":초안만으로 풀 수 있던 수,"after":고친 뒤 풀 수 있는 수},"unsure":["끝내 확신하지 못한 것"]}`',
        "8. 마지막 답은 한 줄: `통과 고침 <수> 보탬 <수> 지움 <수> 대조 <before>/<total>→<after>/<total>`.",
        "",
        "도구 호출은 아낀다: 이 자료와 초안은 한 번씩만 읽고, 법령 확인은 확인할 조문을 먼저 모아 한 명령에 묶는다(`명령 \"법 이름\" 17 18 19; 명령 \"다른 법\" --grep 낱말`). 고친 장은 한 번에 써서 저장한다. 저장소의 다른 파일은 읽지 않아도 된다.",
        "",
        "## 지켜야 할 형식",
        FORMAT.format(name=u["name"]),
        "",
        "## 과목과 단원",
        f"- 이 장: {no}. {u['name']} — {u.get('desc', '')}",
        "- 다른 장의 범위는 이 장에 없어도 된다. 과목 전체 차례:",
    ]
    L += [f"  {i}. {x['name']}" for i, x in enumerate(units, 1)]
    L += ["", f"## 시험에 나온 포인트 (이 단원 기출 {s['n']}문항)"]
    L += [f"- {kp}{' ×' + str(c) if c > 1 else ''}" for kp, c in tested.items()] or ["- (기출 없음)"]
    L += ["", f"## 대조용 기출 ({len(chk)}문항)", ""]
    L += [fmt_q(x) + "\n" for x in chk]
    return "\n".join(L)


def bundle_upd(fam, u, no, units, by, st, paths, new):
    exams, _subs = who(fam)
    s = st[u["id"]]
    tgt = target_chars(s["n"])
    L = [
        f"# 교재 갱신 자료: 「{fam}」 {no}장 「{u['name']}」",
        "",
        f"`{paths['old']}` 는 지금 사이트에 실린 「{fam}」 교재 {no}장이다. 이 장을 쓴 뒤 이 단원에서 새 기출 {len(new)}문항이 나왔다. 새 기출에 비추어 장을 손본다.",
        "",
        "## 할 일",
        "1. 지금 장과 아래 새 기출을 읽는다.",
        "2. 새 기출을 지금 장만 보고 풀 수 있는지 하나씩 본다. 풀 수 없으면 빠진 내용을 알맞은 절에 보탠다. 장의 설명이 공식 정답과 어긋나면 바로잡는다.",
        "3. 새 기출에서 새로 나온 판단 기준은 '시험에 나오는 포인트'에, 새로운 바꿔치기는 '자주 틀리는 함정'에 넣는다. 되풀이해 나온 포인트는 본문에서 최근에도 나왔다고 짚는다.",
        f"4. 바뀐 법령이 있으면 지금 시행 중인 내용으로 고친다 (`{lawcmd(paths)} \"<법령 이름>\" <조 번호>`).",
        "5. 손볼 것이 없는 부분은 그대로 둔다. 전체를 다시 쓰지 않는다.",
        f"6. 고친 장 전체를 `{paths['final']}` 에 저장하고 `node \"{CHECK}\" \"{paths['final']}\" --min {int(tgt * 0.6)} --title \"{u['name']}\"` 가 \"통과\"할 때까지 고친다.",
        "7. 마지막 답은 한 줄: `통과 보탬 <수> 고침 <수>` (바꿀 것이 없었으면 `통과 그대로`).",
        "",
        WRITE_GUIDE.format(law=lawcmd(paths)),
        "",
        "## 형식",
        FORMAT.format(name=u["name"]),
        "",
        "## 출제 통계 (지금)",
        f"- 이 단원 기출 {s['n']}문항 / 과목 전체 {s['N']:,}문항 ({s['share']:.1f}%, {s['of']}개 단원 중 {s['rank']}위)"
        + (f" · 최근 3년 비중 {s['rshare']:.1f}%" if s["rshare"] is not None else ""),
        "- 연도별 문항 수: " + " · ".join(f"{y}년 {c}" for y, c in s["by_year"].items()),
        "",
        f"## 새 기출 ({len(new)}문항)",
        "",
    ]
    L += [fmt_q(x) + "\n" for x in new[:30]]
    return "\n".join(L)


def book_meta(fam):
    f = BOOK / fam / "book.json"
    return json.loads(f.read_text(encoding="utf8")) if f.exists() else {"papers": [], "chapters": {}}


def new_items(fam, uid, by, meta):
    ch = meta["chapters"].get(uid)
    if not ch or not (BOOK / fam / f"{uid}.md").exists():
        return None
    seen = set(meta.get("papers", [])) | set(ch.get("absorbed", []))
    return [x for x in by[uid] if x[0] not in seen]


def slug(fam):
    return re.sub(r"[\s/]+", "_", fam)


def cmd_prep(argv):
    out = pathlib.Path(argv[0]).resolve()
    args = argv[1:]
    fams, only_units, missing, refresh, min_new = [], None, False, False, 1
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--fam":
            i += 1
            while i < len(args) and not args[i].startswith("--"):
                fams.append(args[i])
                i += 1
            continue
        if a == "--unit":
            only_units = set(args[i + 1].split(","))
            i += 1
        elif a == "--missing":
            missing = True
        elif a == "--refresh":
            refresh = True
        elif a == "--min-new":
            min_new = int(args[i + 1])
            i += 1
        i += 1
    _p, _e, families = ctx()
    fams = fams or sorted(families)
    jobs = []
    for fam in fams:
        if not (BANK / "units" / f"{fam}.json").exists():
            print("단원 파일 없음:", fam)
            continue
        units, by = fam_data(fam)
        st = stats(fam)
        meta = book_meta(fam)
        d = out / slug(fam)
        for no, u in enumerate(units, 1):
            uid = u["id"]
            if only_units and uid not in only_units:
                continue
            has = (BOOK / fam / f"{uid}.md").exists()
            if missing and has:
                continue
            paths = {k: str(d / f"{uid}.{k}.md") for k in ("gen", "chk", "upd", "draft", "final", "old")}
            paths["review"] = str(d / f"{uid}.review.json")
            paths["cache"] = str(out / "lawcache")
            job = {"fam": fam, "unit": uid, "no": no, "name": u["name"], "n": st[uid]["n"], "maxY": st[uid]["maxY"],
                   "pids": sorted({x[0] for x in by[uid]}), "min": int(target_chars(st[uid]["n"]) * 0.6), **paths}
            d.mkdir(parents=True, exist_ok=True)
            if refresh:
                new = new_items(fam, uid, by, meta)
                if not new or len(new) < min_new:
                    continue
                pathlib.Path(paths["old"]).write_text((BOOK / fam / f"{uid}.md").read_text(encoding="utf8"), encoding="utf8")
                pathlib.Path(paths["upd"]).write_text(bundle_upd(fam, u, no, units, by, st, paths, new), encoding="utf8")
                job["mode"], job["new"] = "refresh", len(new)
            else:
                text, tgt = bundle_gen(fam, u, no, units, by, st, paths)
                pathlib.Path(paths["gen"]).write_text(text, encoding="utf8")
                pathlib.Path(paths["chk"]).write_text(bundle_chk(fam, u, no, units, by, st, paths), encoding="utf8")
                job["mode"], job["target"] = "write", tgt
                job["size"] = len(text)
            jobs.append(job)
    out.mkdir(parents=True, exist_ok=True)
    (out / "jobs.json").write_text(json.dumps(jobs, ensure_ascii=False, indent=1), encoding="utf8")
    print(f"{len(jobs)}장 준비 → {out}/jobs.json ({len({j['fam'] for j in jobs})}과목)")
    if jobs and not refresh:
        sizes = sorted(j["size"] for j in jobs)
        print(f"집필 자료 크기: 중간 {sizes[len(sizes) // 2]:,}자, 최대 {sizes[-1]:,}자, 합계 {sum(sizes):,}자 · 목표 본문 합계 {sum(j['target'] for j in jobs):,}자")


def compact(fam, meta, by, units):
    """모든 장이 다 본 문제지는 과목 공통 목록(papers)으로 옮겨 장마다 적어 둔 목록을 줄인다"""
    if any(u["id"] not in meta["chapters"] for u in units):
        return
    papers = set(meta.get("papers", []))
    seen = {uid: papers | set(ch.get("absorbed", [])) for uid, ch in meta["chapters"].items()}
    for pid in {x[0] for v in by.values() for x in v} - papers:
        if all(pid in seen[u["id"]] for u in units if any(x[0] == pid for x in by[u["id"]])):
            papers.add(pid)
    meta["papers"] = sorted(papers)
    for ch in meta["chapters"].values():
        rest = sorted(set(ch.get("absorbed", [])) - papers)
        if rest:
            ch["absorbed"] = rest
        else:
            ch.pop("absorbed", None)


def cmd_accept(argv):
    out = pathlib.Path(argv[0]).resolve()
    date = argv[argv.index("--date") + 1] if "--date" in argv else datetime.date.today().isoformat()
    draft_ok = "--draft-ok" in argv
    jobs = json.loads((out / "jobs.json").read_text(encoding="utf8"))
    todo = []
    for j in jobs:
        src = j["final"] if pathlib.Path(j["final"]).exists() else (j["draft"] if draft_ok and pathlib.Path(j["draft"]).exists() else None)
        if src:
            todo.append({**j, "file": src})
    if not todo:
        print("넣을 글이 없어요")
        return
    spec = out / "check.json"
    spec.write_text(json.dumps([{"file": j["file"], "min": j["min"], "title": j["name"]} for j in todo], ensure_ascii=False), encoding="utf8")
    res = json.loads(subprocess.run(["node", str(CHECK), "--jobs", str(spec)], capture_output=True, text=True, check=False).stdout)
    ok = bad = 0
    touched = collections.defaultdict(list)
    for j, r in zip(todo, res):
        if r["errors"]:
            bad += 1
            print(f"실패 {j['fam']} {j['unit']} {j['name']}: {r['errors'][0]}" + (f" 외 {len(r['errors']) - 1}건" if len(r["errors"]) > 1 else ""))
            continue
        d = BOOK / j["fam"]
        d.mkdir(parents=True, exist_ok=True)
        text = pathlib.Path(j["file"]).read_text(encoding="utf8").replace("\r\n", "\n").strip() + "\n"
        (d / f"{j['unit']}.md").write_text(text, encoding="utf8")
        touched[j["fam"]].append(j)
        ok += 1
    for fam, js in touched.items():
        meta = book_meta(fam)
        units, by = fam_data(fam)
        papers = set(meta.get("papers", []))
        for j in js:
            ch = meta["chapters"].setdefault(j["unit"], {})
            ch.setdefault("written", date)
            ch["updated"] = date
            ch["n"], ch["upto"] = j["n"], j["maxY"]
            ch["reviewed"] = pathlib.Path(j["file"]).name.endswith(".final.md")
            ch["absorbed"] = sorted((set(ch.get("absorbed", [])) | set(j["pids"])) - papers)
        compact(fam, meta, by, units)
        (BOOK / fam / "book.json").write_text(json.dumps(meta, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
    print(f"넣음 {ok}장 ({len(touched)}과목), 실패 {bad}장, 아직 글 없음 {len(jobs) - len(todo)}장")


def cmd_status(argv):
    _p, _e, families = ctx()
    rows = []
    for fam in sorted(families):
        if not (BANK / "units" / f"{fam}.json").exists():
            continue
        units, by = fam_data(fam)
        meta = book_meta(fam)
        written = [u["id"] for u in units if (BOOK / fam / f"{u['id']}.md").exists()]
        stale = {}
        for uid in written:
            n = new_items(fam, uid, by, meta)
            if n:
                stale[uid] = len(n)
        rows.append({"fam": fam, "units": len(units), "written": len(written), "stale": stale})
    if "--json" in argv:
        print(json.dumps(rows, ensure_ascii=False))
        return
    tot = sum(r["units"] for r in rows)
    done = sum(r["written"] for r in rows)
    print(f"교재 {done:,}/{tot:,}장 · 다 쓴 과목 {sum(r['written'] == r['units'] for r in rows)}/{len(rows)}")
    for r in rows:
        if r["written"] and r["written"] < r["units"]:
            print(f"  쓰는 중 {r['fam']}: {r['written']}/{r['units']}")
    stale = [(r["fam"], r["stale"]) for r in rows if r["stale"]]
    if stale:
        print(f"새 기출이 나와 다시 볼 장: {sum(len(s) for _f, s in stale)}장 ({sum(sum(s.values()) for _f, s in stale)}문항)")
        for fam, s in stale:
            print(f"  {fam}: " + ", ".join(f"{u}(+{n})" for u, n in s.items()))


if __name__ == "__main__":
    cmds = {"prep": cmd_prep, "accept": cmd_accept, "status": cmd_status}
    if len(sys.argv) < 2 or sys.argv[1] not in cmds:
        raise SystemExit(__doc__)
    cmds[sys.argv[1]](sys.argv[2:])
