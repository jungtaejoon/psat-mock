"""AI 모의고사 문제 은행: 과목 계열(bank_families)마다 AI 문항을 개수 제한 없이 쌓고, 시험지는 출제 설계도대로 뽑는다.

  python pipeline/bank.py build                 # 설계도·은행 목록을 web/public/data/bank/ 에 쓴다 (AI 문항에 단원 표시)
  python pipeline/bank.py status                # 계열별 은행 크기·단원별 부족분
  python pipeline/bank.py prep <계열> <폴더> [--n 25]   # 부족한 단원 위주로 새로 만들 문항 지시서 (서브에이전트용)
  python pipeline/bank.py draft|accept <계열> <폴더>    # mock_gen 의 agent-draft/accept 와 같은 흐름 (단원 단위)

설계도(blueprint): 시험·계열·과목(트랙)의 번호(칸)마다 기출에서 그 번호에 나온 단원 분포.
  칸 s 의 가중치 = 그 칸에 나온 단원 수 + 0.5 × 이웃 칸(s±1) + 0.3 × 과목 전체 분포(비율) — 해마다 조금씩 밀리는 배치를 흡수.
  기출은 최근 연도일수록 무겁게 센다 (한 해 전마다 × RECENCY) — 새 기출이 올라오면 바뀐 경향이 바로 설계도에 반영된다.
  새 기출처럼 아직 단원 분류가 안 된 문항은 hits.py 가 가장 비슷한 기출로 추정한 단원(units 의 inferred)을 쓴다.
예측력 되먹임: hits.py 가 새 기출 중 AI 문항이 못 맞힌 문항의 단원을 data/hits/learn.json 에 세고, prep 은 그 단원 수요를 키워 먼저 채운다.
기출 복제 막기: accept 는 기존 기출과 유사도 hits.COPY 이상인 초안을 뺀다.
시험지 뽑기(브라우저): 칸마다 설계도 가중치로 단원을 고르고, 같은 계열 은행에서 그 단원 문항을 안 푼 것 먼저 고른다.
  같은 시험에서 만든 문항을 조금 더 우선한다(난이도·문체). 단원 정보가 없으면 예전처럼 그 칸의 후보에서 고른다.
부족분: 단원별 수요(모든 트랙 설계도 가중치의 합 × 칸 수 비중)에 비해 은행 문항이 적은 단원부터 채운다.
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import mock_gen as mg  # noqa: E402
from bank_families import DATA, ROOT, family_of  # noqa: E402

UNITS = ROOT / "data" / "bank" / "units"
LEARN = ROOT / "data" / "hits" / "learn.json"
RECENCY = 0.85  # 한 해 전 기출의 무게
OUT = DATA / "bank"


def units_of(fam: str) -> dict:
    f = UNITS / f"{fam}.json"
    return json.loads(f.read_text()) if f.exists() else {"units": [], "items": {}}


def all_items(u: dict) -> dict:
    """분류된 단원 + hits.py 가 추정한 단원 (분류된 것이 우선)"""
    return {**u.get("inferred", {}), **u["items"]}


def years() -> dict[str, int]:
    return {p["id"]: p["year"] for p in json.loads((DATA / "index.json").read_text())["papers"]}


def past_papers() -> dict[tuple, list[str]]:
    ix = json.loads((DATA / "index.json").read_text())["papers"]
    by: dict[tuple, list[str]] = collections.defaultdict(list)
    for p in ix:
        by[(p.get("exam", "psat"), mg.group_of(p), p["subject"])].append(p["id"])
    return by


def blueprint(t: dict, items: dict, past: list[str], yr: dict[str, int] | None = None) -> list[dict[str, float]]:
    yr = yr or {}
    top = max((yr.get(p, 0) for p in past), default=0)
    age = {p: RECENCY ** max(top - yr.get(p, top), 0) for p in past}
    overall: collections.Counter = collections.Counter()
    for k, u in items.items():
        pid = k.split("#")[0]
        if pid in age:
            overall[u] += age[pid]
    tot = sum(overall.values()) or 1
    out = []
    for s in range(1, t["slots"] + 1):
        w: collections.Counter = collections.Counter()
        for pid in past:
            for d, f in ((0, 1.0), (-1, 0.5), (1, 0.5)):
                u = items.get(f"{pid}#{s + d}")
                if u:
                    w[u] += f * age[pid]
        n = sum(w.values()) or 1
        mix = {u: w[u] / n + 0.3 * overall[u] / tot for u in set(w) | set(overall)}
        z = sum(mix.values()) or 1
        out.append({u: round(v / z, 3) for u, v in sorted(mix.items(), key=lambda x: -x[1]) if v / z >= 0.015})
    return out


def bank_papers(fam: str) -> list[dict]:
    """계열에 속한 AI 문제지들 (트랙 문제지 = 은행의 한 칸막이)"""
    out = []
    for f in sorted((DATA / "papers").glob("ai-*.json")):
        p = json.loads(f.read_text())
        if family_of(p["subject"]) == fam:
            out.append(p)
    return out


def cmd_build(_a) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    past = past_papers()
    yr = years()
    fams: dict[str, dict] = {}
    n_tr = 0
    for t in mg.tracks():
        fam = family_of(t["subject"])
        u = units_of(fam)
        if not u["items"]:
            continue
        pids = past.get((t["exam"], t["group"], t["subject"]), [])
        bp = blueprint(t, all_items(u), pids, yr)
        (OUT / f"{t['paper']}.json").write_text(json.dumps(dict(fam=fam, slots=bp), ensure_ascii=False))
        n_tr += 1
        fams.setdefault(fam, dict(units={x["id"]: x["name"] for x in u["units"]}, papers=[]))
    for fam, info in fams.items():
        items = units_of(fam)["items"]
        for p in bank_papers(fam):
            changed = False
            for q in p["questions"]:
                un = items.get(f"{p['id']}#{q['no']}")
                if un and q.get("unit") != un:
                    q["unit"] = un
                    changed = True
            if changed:
                (DATA / "papers" / f"{p['id']}.json").write_text(json.dumps(p, ensure_ascii=False))
            if p["questions"]:
                info["papers"].append(p["id"])
    (OUT / "index.json").write_text(json.dumps(dict(fams=fams), ensure_ascii=False))
    print(f"bank: 트랙 설계도 {n_tr}개, 계열 {len(fams)}개")


def demand(fam: str) -> collections.Counter:
    """단원별 수요: 이 계열을 쓰는 모든 트랙의 칸 가중치 합"""
    d: collections.Counter = collections.Counter()
    for f in OUT.glob("ai-*.json"):
        b = json.loads(f.read_text())
        if b["fam"] == fam:
            for slot in b["slots"]:
                for u, w in slot.items():
                    d[u] += w
    return d


def supply(fam: str) -> collections.Counter:
    s: collections.Counter = collections.Counter()
    for p in bank_papers(fam):
        for q in p["questions"]:
            if not q.get("retired") and q.get("unit"):
                s[q["unit"]] += 1
    return s


def cmd_status(_a) -> None:
    for f in sorted(UNITS.glob("*.json")):
        fam = f.stem
        d, s = demand(fam), supply(fam)
        if not d:
            continue
        need = sum(d.values())
        print(f"{fam:16s} 수요칸 {need:6.0f}  은행 {sum(s.values()):4d}  단원 {len(d)}  빈 단원 {sum(1 for u in d if not s[u])}")


# ------------------------------------------------------------------ 은행 채우기 (서브에이전트)
# prep: 수요 대비 공급이 모자란 단원부터 n 문항 배정 → <계열>.md (+ .plan.json)
#   문항마다 (단원, 문체를 따를 트랙, 그 트랙에서 그 단원이 가장 많이 나오는 칸, 정답 자리)
# draft/accept: mock_gen 과 같다. 통과한 문항은 그 트랙 문제지에 칸 번호로 들어가고 단원이 붙는다.

def _blueprints(fam: str) -> dict[str, dict]:
    out = {}
    for f in OUT.glob("ai-*.json"):
        b = json.loads(f.read_text())
        if b["fam"] == fam:
            out[f.stem] = b
    return out


def _past_refs(fam: str, unit: str, exam: str, k: int = 3) -> list[str]:
    items = units_of(fam)["items"]
    keys = [x for x, u in items.items() if u == unit and not x.startswith("ai-")]
    own = sorted([x for x in keys if x.startswith(exam + "-")], reverse=True)[:k]
    other = [x for x in keys if not x.startswith(exam + "-")]
    random.shuffle(other)
    return own + other[: max(1, k - len(own))]


def _show(key: str) -> str:
    pid, no = key.split("#")
    t = json.loads((DATA / "text" / f"{pid}.json").read_text()).get(no) if (DATA / "text" / f"{pid}.json").exists() else None
    p = json.loads((DATA / "papers" / f"{pid}.json").read_text())
    q = next(x for x in p["questions"] if str(x["no"]) == no)
    body = (mg.plain(t["stem"]) + "\n" + "\n".join(f"{mg.CIRCLED[i]} {mg.plain(c)}" for i, c in enumerate(t["choices"]))) if t else q.get("text", "")
    return f"[{p.get('exam')} {p['year']} {p['subject']} {no}번] (정답 {','.join(mg.CIRCLED[a - 1] for a in q['answer'])})\n{body[:1500]}"


def cmd_prep(a) -> None:
    fam, out = a.family, Path(a.dir)
    u = units_of(fam)
    names = {x["id"]: x["name"] for x in u["units"]}
    bps = _blueprints(fam)
    if not bps:
        sys.exit(f"{fam}: 설계도 없음 (build 먼저)")
    d, s = demand(fam), supply(fam)
    miss = (json.loads(LEARN.read_text()) if LEARN.exists() else {}).get(fam, {})
    for x in d:
        d[x] *= 1 + 0.15 * min(miss.get(x, 0), 10)  # 최근 기출에서 못 맞힌 단원일수록 먼저 채운다
    tracks = {t["paper"]: t for t in mg.tracks()}
    plan, lines = {}, [f"# 문제 은행 [{fam}] 새 문항 {a.n}개", ""]
    sup = collections.Counter(s)
    for k in range(1, a.n + 1):
        # 수요 비중 대비 공급이 가장 모자란 단원 (공급/수요 비율이 낮은 순)
        units = [x for x in d if not a.choices or any(tracks[p]["choices"] == a.choices and any(sl.get(x) for sl in b["slots"])
                                                         for p, b in bps.items() if p in tracks)]
        unit = min(units, key=lambda x: (sup[x] + 1) / d[x])
        cand = [(p, b) for p, b in bps.items() if p in tracks and any(sl.get(unit) for sl in b["slots"])
                and (not a.choices or tracks[p]["choices"] == a.choices)]
        if not cand:
            continue
        paper, b = random.choices(cand, weights=[sum(sl.get(unit, 0) for sl in b["slots"]) for _, b in cand])[0]
        t = tracks[paper]
        slot = max(range(len(b["slots"])), key=lambda i: b["slots"][i].get(unit, 0)) + 1
        ans = random.randint(1, t["choices"])
        sup[unit] += 1
        plan[str(k)] = dict(unit=unit, paper=paper, slot=slot, answer=ans, choices=t["choices"])
        have = [q for p in bank_papers(fam) for q in p["questions"] if q.get("unit") == unit and not q.get("retired")]
        lines += [f"## {k}. 단원 {unit} {names.get(unit, '')} — {EXAM_NAME(t)} 형식, 선택지 {t['choices']}개, 정답을 {ans}번에",
                  "[같은 단원 기출 — 출제 범위·유형·난이도 참고, 베끼지 말 것]", *[_show(x) for x in _past_refs(fam, unit, t["exam"])]]
        lines += [f"[이미 은행에 있는 같은 단원 문항 — 겹치지 않게] {q.get('topic', '')}: {q['text'][:80]}" for q in have[-20:]]
        lines.append("")
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{fam}.plan.json").write_text(json.dumps(plan, ensure_ascii=False))
    (out / f"{fam}.md").write_text("\n".join(lines))
    print(out / f"{fam}.md", dict(collections.Counter(v["unit"] for v in plan.values())))


def EXAM_NAME(t: dict) -> str:
    return f"{mg.EXAMS[t['exam']]['name']} {t['group']} {t['subject']}"


def cmd_draft(a) -> None:
    fam, out = a.family, Path(a.dir)
    plan = json.loads((out / f"{fam}.plan.json").read_text())
    raw = json.loads((out / f"{fam}.out.json").read_text())
    keep, bad = {}, []
    for k, d in raw.items():
        pl = plan.get(k)
        n = pl["choices"] if pl else 0
        miss = [x for x in mg.gen_schema(n or 4)["required"] if x not in d]
        if not pl:
            bad.append(f"{k}: 계획에 없는 번호")
        elif miss:
            bad.append(f"{k}: 항목 빠짐 {miss}")
        elif len(d["choices"]) != n or len(d["choice_notes"]) != n or d.get("answer") not in range(1, n + 1):
            bad.append(f"{k}: 선택지·판단은 {n}개, 정답은 1~{n}")
        elif len(set(map(str.strip, d["choices"]))) != n or len(d["explanation"]) < 40:
            bad.append(f"{k}: 선택지 중복 또는 해설이 짧음")
        else:
            keep[k] = dict(d, stem=mg.strip_header(d["stem"]))
    (out / f"{fam}.drafts.json").write_text(json.dumps(keep, ensure_ascii=False))
    lines = [f"# [{fam}] 검수 ({len(keep)}문항)", ""]
    for k in sorted(keep, key=int):
        lines += [f"## {k}", keep[k]["stem"], *[f"{mg.CIRCLED[i]} {c}" for i, c in enumerate(keep[k]["choices"])], ""]
    (out / f"{fam}.blind.md").write_text("\n".join(lines))
    print(f"초안 {len(keep)}개, 거절 {len(bad)}개, 남은 번호 {sorted(set(plan) - set(keep), key=int)}")
    for b in bad:
        print("  !", b)


def cmd_accept(a) -> None:
    fam, out = a.family, Path(a.dir)
    plan = json.loads((out / f"{fam}.plan.json").read_text())
    drafts = json.loads((out / f"{fam}.drafts.json").read_text())
    ver = json.loads((out / f"{fam}.verify.json").read_text())
    tracks = {t["paper"]: t for t in mg.tracks()}
    uf = UNITS / f"{fam}.json"
    u = units_of(fam)
    ok = 0
    import hits  # noqa: PLC0415
    copy = hits.copy_checker(fam)
    for k in sorted(drafts, key=int):
        d, v, pl = drafts[k], ver.get(k), plan[k]
        if not v or v.get("valid") is not True or v.get("answer") != d["answer"]:
            print(f"  탈락 {k}: {(v or {}).get('issue') or '검토 없음'} (초안 {d['answer']}, 검토 {(v or {}).get('answer')})"[:300])
            continue
        sim, src = copy({"stem": d.get("stem", ""), "choices": d.get("choices") or []})
        if sim >= hits.COPY:
            print(f"  탈락 {k}: 기출 복제 ({src}, 유사도 {sim:.2f})")
            continue
        t = tracks[pl["paper"]]
        mg.accept(t, pl["slot"], d, "claude-opus-5-6 (agent)", polished=True)
        pf = DATA / "papers" / f"{t['paper']}.json"
        p = json.loads(pf.read_text())
        q = p["questions"][-1]
        q["unit"] = pl["unit"]
        pf.write_text(json.dumps(p, ensure_ascii=False))
        u["items"][f"{t['paper']}#{q['no']}"] = pl["unit"]
        ok += 1
    uf.write_text(json.dumps(u, ensure_ascii=False, indent=0))
    print(f"{fam}: 통과 {ok}/{len(drafts)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("build")
    sp.add_parser("status")
    p = sp.add_parser("prep"); p.add_argument("family"); p.add_argument("dir"); p.add_argument("--n", type=int, default=25)
    p.add_argument("--choices", type=int, default=0, help="이 선택지 수의 트랙 형식으로만 (4지·5지 은행이 따로 차도록)")
    for c in ("draft", "accept"):
        p = sp.add_parser(c); p.add_argument("family"); p.add_argument("dir")
    a = ap.parse_args()
    {"build": cmd_build, "status": cmd_status, "prep": cmd_prep, "draft": cmd_draft, "accept": cmd_accept}[a.cmd](a)


if __name__ == "__main__":
    main()
