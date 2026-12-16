"""과목 계열: 시험이 달라도 성격이 같은 과목을 한 문제 은행으로 묶는다.

  python pipeline/bank_families.py        # data/bank/families.json 다시 만들기 (계열 → [(시험, 과목, 문항 수)])
"""
from __future__ import annotations

import collections
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "public" / "data"
OUT = ROOT / "data" / "bank" / "families.json"

# 이름만으로는 안 묶이는 것들
EXPLICIT = {
    "국사": "한국사",
    "회계원리": "회계", "회계학": "회계", "회계학개론": "회계",
    "경제학원론": "경제학", "경제학개론": "경제학",
    "경영학개론": "경영학",
    "민법개론": "민법", "민법및민사특별법": "민법",
    "세법개론": "세법", "세법학개론": "세법",
    "노동법I": "노동법", "노동법II": "노동법", "노동법개론": "노동법",
    "부동산학원론": "부동산학", "부동산학개론": "부동산학",
    "사회복지학개론": "사회복지", "사회복지기초": "사회복지", "사회복지실천": "사회복지", "사회복지정책과 제도": "사회복지",
    "형법총론": "형법",
    "재배": "재배학", "재배학개론": "재배학",
    "조림": "조림학", "식용작물학": "식용작물", "임업경영학": "임업경영",
    "물리": "물리학", "물리학개론": "물리학", "생물": "생물학", "생물학개론": "생물학", "화학개론": "화학",
    "집단상담의기초": "집단상담",
    "건축계획학": "건축계획", "건축구조학": "건축구조",
    "환경공학개론": "환경공학", "통계학개론": "통계학",
    "응용역학개론": "응용역학",
    "지역사회간호학": "지역사회간호",
}


def family_of(subject: str) -> str:
    s = re.sub(r"\((7|9)급\)", "", subject).strip()
    if s in EXPLICIT:
        return EXPLICIT[s]
    return re.sub(r"(개론|총론)$", "", s) or s


def build() -> dict:
    fam: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for f in sorted((DATA / "papers").glob("*.json")):
        if f.stem.startswith("ai-"):
            continue
        p = json.loads(f.read_text())
        fam[family_of(p["subject"])][f"{p.get('exam') or 'psat'}|{p['subject']}"] += len(p["questions"])
    out = {k: dict(sorted(v.items())) for k, v in sorted(fam.items())}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1))
    return out


if __name__ == "__main__":
    out = build()
    print(len(out), "계열")
    for k, v in out.items():
        if len(v) > 1:
            print(f"  {k}: " + ", ".join(f"{x}({n})" for x, n in v.items()))
