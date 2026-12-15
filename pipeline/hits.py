"""AI 적중 문항: 실제 기출이 공개되기 '전에' 만든 AI 문항 중 그 기출과 비슷한 것을 찾는다.

  python pipeline/hits.py            # 새로 올라온 기출의 공개일을 기록하고 web/public/data/hits/ 를 다시 만든다
  python pipeline/hits.py --demo DIR # 날짜 조건 없이 계산해 DIR 에 쓴다 (유사도 점검용, 사이트에는 안 씀)

- 기출 공개일: 문제지가 사이트에 처음 올라온 날 (data/hits/published.json 에 한 번 기록하면 바뀌지 않는다).
- AI 문항 생성일: 문항의 created (문제 은행에 들어간 날).
- 시험일: data/hits/exam_dates.json 에 적힌 실제 시험일 ("시험id|연도|급수" 또는 "시험id|연도"). 없으면 공개일 - 60일로 보수적으로 잡는다.
- 적중: 생성일 < 시험일 인 AI 문항만 (시험을 보기 전에 만든 문항). 같은 과목 계열끼리만 본다.
- 유사도: 발문+선택지 글자 2·3-gram TF-IDF 코사인 (0~1). 0.9 이상은 사실상 같은 문제, 0.7 이상은 같은 쟁점.

예측력 되먹임 (새 기출이 올라올 때마다):
- 단원 추정: 아직 단원이 없는 새 기출 문항은 가장 비슷한 분류된 기출의 단원을 붙인다 → data/bank/units/<계열>.json "inferred".
  bank.py build 가 설계도에 함께 넣는다 (최근 연도 가중치와 함께 새 경향이 바로 반영).
- 빗나간 단원: AI 문항 중 비슷한 것이 없던 새 기출 문항(best < MIN_SCORE)의 단원을 data/hits/learn.json 에 센다.
  bank.py prep 이 그 단원을 먼저 채운다.
- 적중률 기록: data/hits/history.json (새 기출 문제지마다 적중률·평균 유사도) — 회차가 쌓이며 예측력이 나아지는지 본다.

  python pipeline/hits.py --copies [--retire]   # 기출을 거의 그대로 옮긴 AI 문항(유사도 >= COPY) 찾기 / 은행에서 빼기
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import math
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bank_families import family_of  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "public" / "data"
HD = ROOT / "data" / "hits"
PUB = HD / "published.json"
UNITS = ROOT / "data" / "bank" / "units"
KST = dt.timezone(dt.timedelta(hours=9))
MIN_SCORE = 0.5  # 이보다 낮으면 '비슷하다'고 보여 주지 않는다
MARGIN_DAYS = 60  # 시험일을 모를 때: 공개일보다 이만큼 앞을 시험일로 본다
HIT = 0.6  # 적중률을 셀 때 기준
COPY = 0.85  # 기출과 이만큼 비슷하면 새 문항이 아니라 기출 복제로 본다
TOP = 3  # 기출 문항 하나에 붙이는 AI 문항 수


def norm(t: str) -> str:
    t = re.sub(r"<[^>]+>", " ", t or "")
    t = re.sub(r"\$[^$]*\$", " ", t)  # 수식은 비교하지 않는다
    return re.sub(r"[\W_]+", "", t).lower()  # 모든 언어의 글자·숫자는 남긴다


def doc(item: dict | None) -> str:
    if not item:
        return ""
    return norm(item.get("stem", "")) + "|" + "|".join(norm(c) for c in item.get("choices") or [])


def grams(s: str) -> collections.Counter:
    c: collections.Counter = collections.Counter()
    for n in (2, 3):
        c.update(s[i : i + n] for i in range(len(s) - n + 1) if "|" not in s[i : i + n])
    return c


def first_added() -> dict[str, str]:
    """git 기록에서 문제지 파일이 처음 생긴 날 (처음 한 번 채울 때만 쓴다)"""
    out = subprocess.run(
        ["git", "log", "--reverse", "--diff-filter=A", "--format=@%as", "--name-only", "--", "web/public/data/papers"],
        cwd=ROOT, capture_output=True, text=True, check=False,
    ).stdout
    seen: dict[str, str] = {}
    day = ""
    for line in out.splitlines():
        if line.startswith("@"):
            day = line[1:]
        elif line.strip():
            name = line.strip().strip('"').encode("latin-1", "backslashreplace").decode("unicode_escape").encode("latin-1").decode("utf-8", "replace") if "\\" in line else line.strip()
            seen.setdefault(Path(name).stem, day)
    return seen


def load_text(pid: str) -> dict:
    f = DATA / "text" / f"{pid}.json"
    return json.loads(f.read_text()) if f.exists() else {}


class Index:
    """문서 묶음에 대한 TF-IDF 역색인. query(doc) → [(문서 번호, 유사도)]"""

    def __init__(self, docs: list[str], extra: list[str] = ()):
        vecs = [grams(d) for d in docs]
        df: collections.Counter = collections.Counter()
        for v in vecs + [grams(d) for d in extra]:
            df.update(v.keys())
        n = len(vecs) + len(extra)
        self.idf = collections.defaultdict(lambda: math.log(n + 1) + 1, {g: math.log((n + 1) / (c + 1)) + 1 for g, c in df.items()})
        self.norm: list[float] = []
        self.inv: dict[str, list] = collections.defaultdict(list)
        for i, v in enumerate(vecs):
            w, nr = self._weigh(v)
            self.norm.append(nr)
            for g, x in w.items():
                self.inv[g].append((i, x))

    def _weigh(self, v: collections.Counter) -> tuple[dict, float]:
        w = {g: (1 + math.log(c)) * self.idf[g] for g, c in v.items()}
        return w, math.sqrt(sum(x * x for x in w.values())) or 1.0

    def query(self, d: str, floor: float = 0.0) -> list[tuple[int, float]]:
        w, nr = self._weigh(grams(d))
        acc: collections.Counter = collections.Counter()
        for g, x in w.items():
            for i, y in self.inv.get(g, ()):
                acc[i] += x * y
        out = [(i, dot / (nr * self.norm[i])) for i, dot in acc.items()]
        return sorted([o for o in out if o[1] >= floor], key=lambda o: -o[1])


def real_docs(fam: str, ix: list[dict] | None = None) -> list[tuple[str, str, str]]:
    """계열의 기출 문항: (paper id, no, doc)"""
    ix = ix or json.loads((DATA / "index.json").read_text())["papers"]
    out = []
    for p in ix:
        if p["id"].startswith("ai-") or family_of(p["subject"]) != fam:
            continue
        for no, item in load_text(p["id"]).items():
            d = doc(item)
            if len(d) > 15:
                out.append((p["id"], no, d))
    return out


def exam_day(p: dict, pub: str) -> str:
    f = HD / "exam_dates.json"
    known = json.loads(f.read_text()) if f.exists() else {}
    for k in (f"{p.get('exam', 'psat')}|{p['year']}|{p.get('group', '')}", f"{p.get('exam', 'psat')}|{p['year']}"):
        if isinstance(known.get(k), str):
            return known[k]
    return (dt.date.fromisoformat(pub) - dt.timedelta(days=MARGIN_DAYS)).isoformat()


def published() -> dict[str, str]:
    return json.loads(PUB.read_text()) if PUB.exists() else {}


def copy_checker(fam: str):
    """AI 문항이 기출 복제인지 보는 함수: f(item, created) → (유사도, '문제지#번호').
    그 AI 문항이 만들어지기 '전에' 공개된 기출하고만 비교한다. 만든 뒤에 나온 기출과 비슷하면 복제가 아니라 적중이다.
    created 를 안 주면(새 초안) 지금까지 공개된 모든 기출과 비교한다."""
    pub = published()
    reals = real_docs(fam)
    idx = Index([d for *_, d in reals])

    def check(item: dict, created: str | None = None) -> tuple[float, str]:
        for i, s in idx.query(doc(item)):
            pid = reals[i][0]
            if created and pub.get(pid, "0000") >= created[:10]:
                continue  # AI 문항보다 늦게 공개된 기출 — 복제 판단에서 뺀다
            return s, f"{pid}#{reals[i][1]}"
        return 0.0, ""

    return check


def cmd_copies(retire: bool) -> None:
    found = 0
    fams = collections.defaultdict(list)
    for f in sorted((DATA / "papers").glob("ai-*.json")):
        p = json.loads(f.read_text())
        fams[family_of(p["subject"])].append(f)
    for fam, files in fams.items():
        chk = copy_checker(fam)
        for f in files:
            p = json.loads(f.read_text())
            texts = load_text(p["id"])
            changed = False
            for q in p["questions"]:
                if q.get("retired"):
                    continue
                s, src = chk(texts.get(str(q["no"])) or {"stem": q.get("text", "")}, q.get("created") or "0000")
                if s >= COPY:
                    found += 1
                    print(f"  복제 {s:.2f} {p['id']}#{q['no']} ← {src}")
                    if retire:
                        q["retired"] = dt.datetime.now(KST).date().isoformat()  # mock_gen 과 같은 형식(뺀 날)
                        q["retiredWhy"] = f"기출 복제 ({src}, 유사도 {s:.2f})"
                        changed = True
            if changed:
                f.write_text(json.dumps(p, ensure_ascii=False))
    print(f"기출 복제로 보이는 AI 문항 {found}개" + (" — 은행에서 뺐음" if retire else ""))


def main(demo_dir: str | None = None) -> None:
    today = dt.datetime.now(KST).date().isoformat()
    ix = json.loads((DATA / "index.json").read_text())["papers"]
    real = [p for p in ix if not p["id"].startswith("ai-")]

    pub: dict[str, str] = json.loads(PUB.read_text()) if PUB.exists() else {}
    if not pub:
        pub = {k: v for k, v in first_added().items() if not k.startswith("ai-")}
    for p in real:
        pub.setdefault(p["id"], today)
    if not demo_dir:
        HD.mkdir(parents=True, exist_ok=True)
        PUB.write_text(json.dumps(dict(sorted(pub.items())), ensure_ascii=False, indent=0))

    # AI 문항: 계열별로 (paper, no, created, doc)
    ai: dict[str, list] = collections.defaultdict(list)
    for f in sorted((DATA / "papers").glob("ai-*.json")):
        p = json.loads(f.read_text())
        texts = load_text(p["id"])
        fam = family_of(p["subject"])
        for q in p["questions"]:
            if q.get("retired"):
                continue
            d = doc(texts.get(str(q["no"])) or {"stem": q.get("text", "")})
            if len(d) > 15:
                ai[fam].append((p["id"], q["no"], (q.get("created") or "")[:10], d))

    out_dir = Path(demo_dir) if demo_dir else DATA / "hits"
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.json"):
        old.unlink()
    summary: dict[str, dict] = {}
    top: list[dict] = []
    learn: dict[str, dict] = {}
    history: dict[str, dict] = {}  # 매번 새로 계산 (적중 대상 기출 전부)
    marks: dict[tuple, dict] = {}  # 적중한 AI 문항 → 가장 비슷한 실제 기출
    by_fam: dict[str, list] = collections.defaultdict(list)
    for p in real:
        by_fam[family_of(p["subject"])].append(p)

    for fam, papers in by_fam.items():
        pool = ai.get(fam) or []
        if not pool:
            continue
        oldest = min((c for _, _, c, _ in pool if c), default="9999")
        # 이 계열의 AI 문항이 처음 생긴 뒤에 공개된 기출만 본다 (그 전 기출은 AI가 보고 만든 쪽)
        # 시험 연도도 AI 문항을 만든 해 이후여야 한다 (옛 기출이 늦게 올라온 것은 AI가 이미 알았을 수 있다)
        targets = [p for p in papers if demo_dir or (pub[p["id"]] > oldest and p["year"] >= int(oldest[:4]))]
        if not targets:
            continue
        reals = [(p, no, d) for p in targets for _, no, d in real_docs(fam, [p])]
        held = {p["id"]: exam_day(p, pub[p["id"]]) for p in targets}
        # 적중을 따질 수 있는 문제지: 시험일 전에 만든 AI 문항이 이 계열에 있을 때
        fair = {pid for pid, h in held.items() if oldest < h}
        idx = Index([d for *_, d in pool], [d for *_, d in reals])

        # 단원 추정용: 이미 단원이 붙은 기출
        uf = UNITS / f"{fam}.json"
        u = json.loads(uf.read_text()) if uf.exists() else {"units": [], "items": {}}
        u.setdefault("inferred", {})
        tset = {p["id"] for p in targets}
        known = [(pid, no, d) for pid, no, d in real_docs(fam, ix) if pid not in tset and f"{pid}#{no}" in u["items"]]
        kidx = Index([d for *_, d in known]) if known else None

        per_paper: dict[str, dict] = collections.defaultdict(dict)
        stats: dict[str, list] = collections.defaultdict(list)
        misses: collections.Counter = collections.Counter()
        for p, no, d in reals:
            cands = []
            for i, s in idx.query(d, MIN_SCORE * 0.9):
                ap, an, created, _ = pool[i]
                if not demo_dir and not (created and created < held[p["id"]]):
                    continue
                if s >= MIN_SCORE:
                    cands.append({"p": ap, "n": an, "s": round(s, 3), "c": created})
            best = cands[0]["s"] if cands else 0.0
            stats[p["id"]].append(best)
            if cands:
                per_paper[p["id"]][no] = cands[:TOP]
                for c in cands:
                    if c["s"] >= HIT and not demo_dir:
                        k = (c["p"], c["n"])
                        if c["s"] > marks.get(k, {}).get("s", 0):
                            marks[k] = {"s": c["s"], "real": f"{p['id']}#{no}", "held": held[p["id"]]}
                top.append({"real": p["id"], "no": no, **cands[0], "pub": pub.get(p["id"], today), "held": held.get(p["id"], "")})
            if demo_dir:
                continue
            key = f"{p['id']}#{no}"
            unit = u["items"].get(key) or u["inferred"].get(key)
            if not unit and kidx:
                nn = kidx.query(d, 0.3)[:1]
                if nn:
                    kp, kn, _ = known[nn[0][0]]
                    unit = u["items"][f"{kp}#{kn}"]
                    u["inferred"][key] = unit
            if best < MIN_SCORE and unit:
                misses[unit] += 1
        for pid, hits in per_paper.items():
            (out_dir / f"{pid}.json").write_text(json.dumps(hits, ensure_ascii=False, separators=(",", ":")))
            summary[pid] = {"pub": pub.get(pid, today), "held": held.get(pid, ""), "n": len(hits), "best": max(h[0]["s"] for h in hits.values())}
        if demo_dir:
            continue
        if uf.exists() and u["inferred"]:
            uf.write_text(json.dumps(u, ensure_ascii=False, indent=0))
        if misses:
            learn[fam] = dict(misses.most_common())
        for pid, bs in stats.items():
            if pid not in fair:
                continue
            history[pid] = {"pub": pub[pid], "held": held[pid], "fam": fam, "n": len(bs), "hit": round(sum(b >= HIT for b in bs) / len(bs), 3),
                            "near": round(sum(b >= MIN_SCORE for b in bs) / len(bs), 3), "avg": round(sum(bs) / len(bs), 3)}

    if not demo_dir:
        # 적중한 AI 문항에 표시: 실제 시험이 나온 뒤에도 좋은 문항으로 남기고, 사이트에 '예측 적중'으로 보여 준다
        by_p = collections.defaultdict(dict)
        for (ap, an), m in marks.items():
            by_p[ap][an] = m
        for f in sorted((DATA / "papers").glob("ai-*.json")):
            pp = json.loads(f.read_text())
            ms = by_p.get(pp["id"], {})
            changed = False
            for q in pp["questions"]:
                if q["no"] in ms and q.get("hit") != ms[q["no"]]:
                    q["hit"] = ms[q["no"]]
                    changed = True
                elif q["no"] not in ms and "hit" in q:
                    del q["hit"]
                    changed = True
            if changed:
                f.write_text(json.dumps(pp, ensure_ascii=False))
    top.sort(key=lambda t: -t["s"])
    hist = sorted(history.items(), key=lambda kv: kv[1]["pub"])
    (out_dir / "index.json").write_text(json.dumps(
        {"updated": today, "min": MIN_SCORE, "papers": summary, "top": top[:100],
         "history": [{"paper": k, **v} for k, v in hist][-200:]},
        ensure_ascii=False, separators=(",", ":")))
    if not demo_dir:
        (HD / "learn.json").write_text(json.dumps(learn, ensure_ascii=False, indent=1))
        (HD / "history.json").write_text(json.dumps(dict(hist), ensure_ascii=False, indent=0))
    print(f"AI 적중: 새 기출 {len(history)}개 문제지 비교, 비슷한 문항이 있는 문제지 {len(summary)}개, "
          f"빗나간 단원 {sum(sum(v.values()) for v in learn.values())}문항")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["--demo"]:
        main(a[1])
    elif a[:1] == ["--copies"]:
        cmd_copies("--retire" in a)
    else:
        main()
