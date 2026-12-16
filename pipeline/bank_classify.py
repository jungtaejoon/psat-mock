"""기출 문항을 과목 계열의 단원으로 분류한다 (서브에이전트용). 문제 은행의 출제 설계도(시험·번호별 단원 분포)의 바탕.

  python pipeline/bank_classify.py status                         # 계열별 문항 수·분류 현황
  python pipeline/bank_classify.py prep <계열> <폴더> [--part K --parts N]
      → <폴더>/<계열>[.K].md : (단원 목록이 이미 있으면 그 목록과) 문항 한 줄 요약
  python pipeline/bank_classify.py save <계열> <json>
      json = {"units": [{"id": "u01", "name": "...", "desc": "..."}] (처음 한 번만), "items": {"<문제지>#<번호>": "u01", ...}}

결과: data/bank/units/<계열>.json = {"units": [...], "items": {...}}
문항 유형(옳은 것/옳지 않은 것/보기 조합/계산 등)은 발문에서 기계적으로 뽑는다 (kind_of).
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bank_families import DATA, ROOT, family_of  # noqa: E402

UNITS = ROOT / "data" / "bank" / "units"


def plain(h: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", h or ""))).strip()


def kind_of(stem: str) -> str:
    s = plain(stem)
    if re.search(r"옳지\s*않은|틀린|아닌\s*것|부적절|않는\s*것", s):
        k = "neg"
    elif re.search(r"옳은|맞는|적절한", s):
        k = "pos"
    else:
        k = "q"
    if re.search(r"(모두\s*고른|고른\s*것|있는\s*대로|ㄱ\s*[.,)].*ㄴ)", s):
        k += "+combo"
    if re.search(r"\d+\s*(원|%|kN|m|개|명|년)|계산|구하|값은|얼마", s):
        k += "+calc"
    return k


def questions(fam: str, ai: bool = False) -> list[dict]:
    """ai=False: 기출만, ai=True: AI 모의고사 문항만 (문제 은행 단원 표시용)"""
    out = []
    for f in sorted((DATA / "papers").glob("*.json")):
        if f.stem.startswith("ai-") != ai:
            continue
        p = json.loads(f.read_text())
        if family_of(p["subject"]) != fam:
            continue
        tf, ef = DATA / "text" / f.name, DATA / "explanations" / f.name
        text = json.loads(tf.read_text()) if tf.exists() else {}
        expl = json.loads(ef.read_text()) if ef.exists() else {}
        for q in p["questions"]:
            if q.get("retired"):
                continue
            t = text.get(str(q["no"]))
            stem = plain(t["stem"]) if t else plain(q.get("text", ""))
            kp = (expl.get(str(q["no"])) or {}).get("key_point", "")
            if not kp and t:
                stem += " / " + " / ".join(plain(c) for c in t.get("choices") or [])
            # 해설 요점이 없으면 선택지까지 봐야 단원을 알 수 있다 (PDF 에서 뽑은 글자에는 선택지가 이어져 있다)
            out.append(dict(key=f"{p['id']}#{q['no']}", exam=p.get("exam") or "psat", year=p["year"], no=q["no"],
                            kp=kp, stem=stem[: 90 if kp else 280],
                            kind=kind_of(t["stem"] if t else q.get("text", ""))))
    return out


def load_units(fam: str) -> dict:
    f = UNITS / f"{fam}.json"
    return json.loads(f.read_text()) if f.exists() else {"units": [], "items": {}}


def cmd_status(_a) -> None:
    fams = json.loads((ROOT / "data" / "bank" / "families.json").read_text())
    tot = done = 0
    for fam, v in sorted(fams.items(), key=lambda x: -sum(x[1].values())):
        n = sum(v.values())
        d = len(load_units(fam)["items"])
        tot += n
        done += d
        print(f"{fam:20s} {n:5d}  분류 {d}")
    print("합계", tot, "분류", done)


def cmd_prep(a) -> None:
    qs = questions(a.family, a.ai)
    u = load_units(a.family)
    if a.parts:  # 조각은 전체 목록에서 나눈 뒤 이미 분류된 것을 뺀다 (앞 조각 저장 여부와 무관하게 같은 몫)
        qs = qs[a.part - 1::a.parts]
    qs = [q for q in qs if q["key"] not in u["items"]]
    out = Path(a.dir)
    out.mkdir(parents=True, exist_ok=True)
    name = a.family + (".ai" if a.ai else "") + (f".{a.part}" if a.parts else "")
    lines = [f"# 계열 {a.family}: 분류할 문항 {len(qs)}개", ""]
    if u["units"]:
        lines += ["## 정해진 단원 목록 (이 목록으로만 분류. 정말 안 맞으면 u99 기타)"]
        lines += [f"- {x['id']} {x['name']} — {x.get('desc', '')}" for x in u["units"]] + [""]
    lines += ["## 문항 (키 | 시험 연도 번호 | 해설 요점 | 발문 앞부분)"]
    lines += [f"{q['key']} | {q['exam']} {q['year']} {q['no']}번 | {q['kp']} | {q['stem']}" for q in qs]
    f = out / f"{name}.md"
    f.write_text("\n".join(lines))
    print(f, len(qs), f"{f.stat().st_size // 1024}KB")


def cmd_save(a) -> None:
    new = json.loads(Path(a.json).read_text())
    u = load_units(a.family)
    if new.get("units") and u["units"] and [x["id"] for x in new["units"]] != [x["id"] for x in u["units"]]:
        sys.exit(f"{a.family}: 이미 다른 단원 목록이 저장돼 있음 — 같은 목록을 쓰거나 units 를 빼고 저장 (목록을 바꾸려면 운영자에게)")
    if new.get("units") and not u["units"]:
        ids = [x["id"] for x in new["units"]]
        assert len(ids) == len(set(ids)), "단원 id 중복"
        u["units"] = new["units"]
    ids = {x["id"] for x in u["units"]} | {"u99"}
    valid = {q["key"] for q in questions(a.family)} | {q["key"] for q in questions(a.family, True)}
    bad = [k for k, v in new.get("items", {}).items() if k not in valid or v not in ids]
    for k, v in new.get("items", {}).items():
        if k in valid and v in ids:
            u["items"][k] = v
    UNITS.mkdir(parents=True, exist_ok=True)
    (UNITS / f"{a.family}.json").write_text(json.dumps(u, ensure_ascii=False, indent=0))
    print(f"{a.family}: 저장 {len(new.get('items', {})) - len(bad)}, 거절 {len(bad)} {bad[:5]}, 누적 {len(u['items'])}/{len(valid)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("status")
    p = sp.add_parser("prep"); p.add_argument("family"); p.add_argument("dir"); p.add_argument("--part", type=int, default=1); p.add_argument("--parts", type=int, default=0)
    p.add_argument("--ai", action="store_true", help="AI 모의고사 문항(문제 은행)을 분류")
    p = sp.add_parser("save"); p.add_argument("family"); p.add_argument("json")
    a = ap.parse_args()
    {"status": cmd_status, "prep": cmd_prep, "save": cmd_save}[a.cmd](a)


if __name__ == "__main__":
    main()
