#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""지금 시행 중인 법령 원문을 국가법령정보센터(law.go.kr)에서 받아 조문 단위로 보여 준다.

  python3 pipeline/lawtext.py "행정절차법" 21          제21조
  python3 pipeline/lawtext.py "행정절차법" 21의2        제21조의2
  python3 pipeline/lawtext.py "소득세법 시행령" --grep 기본공제   낱말이 든 조문
  python3 pipeline/lawtext.py "민법" --list            조문 제목 목록

받은 원문은 LAWCACHE(기본: 임시 폴더)에 법령마다 한 번만 저장한다.
주의: lsInfoR.do 에 urlMode=lsInfoP 를 빼면 공포만 되고 아직 시행 전인 개정이 섞인 최종본이 온다.
"""
import datetime
import html
import os
import pathlib
import re
import sys
import tempfile
import time
import urllib.parse
import urllib.request

CACHE = pathlib.Path(os.environ.get("LAWCACHE") or pathlib.Path(tempfile.gettempdir()) / "alltests-lawcache")
ALIAS = {
    "노조법": "노동조합 및 노동관계조정법", "노동조합법": "노동조합 및 노동관계조정법", "국토계획법": "국토의 계획 및 이용에 관한 법률",
    "도시정비법": "도시 및 주거환경정비법", "기간제법": "기간제 및 단시간근로자 보호 등에 관한 법률", "파견법": "파견근로자 보호 등에 관한 법률",
    "재난안전법": "재난 및 안전관리 기본법", "근로자참여법": "근로자참여 및 협력증진에 관한 법률",
    "남녀고용평등법": "남녀고용평등과 일ㆍ가정 양립 지원에 관한 법률", "형집행법": "형의 집행 및 수용자의 처우에 관한 법률",
    "토지보상법": "공익사업을 위한 토지 등의 취득 및 보상에 관한 법률", "보호관찰법": "보호관찰 등에 관한 법률",
    "공간정보관리법": "공간정보의 구축 및 관리 등에 관한 법률", "산재보험법": "산업재해보상보험법", "퇴직급여법": "근로자퇴직급여 보장법",
    "감정평가법": "감정평가 및 감정평가사에 관한 법률", "정보공개법": "공공기관의 정보공개에 관한 법률",
    "집합건물법": "집합건물의 소유 및 관리에 관한 법률", "부동산공시법": "부동산 가격공시에 관한 법률",
    "정보통신망법": "정보통신망 이용촉진 및 정보보호 등에 관한 법률", "화재예방법": "화재의 예방 및 안전관리에 관한 법률",
    "소방시설법": "소방시설 설치 및 관리에 관한 법률", "부동산실명법": "부동산 실권리자명의 등기에 관한 법률",
    "성폭력처벌법": "성폭력범죄의 처벌 등에 관한 특례법", "청탁금지법": "부정청탁 및 금품등 수수의 금지에 관한 법률",
    "부동산거래신고법": "부동산 거래신고 등에 관한 법률", "주택임대차법": "주택임대차보호법", "상가임대차법": "상가건물 임대차보호법",
    "행정심판법": "행정심판법", "질서위반행위법": "질서위반행위규제법", "개인정보보호법": "개인정보 보호법", "헌법": "대한민국헌법",
    "국가공무원법": "국가공무원법", "지방자치법": "지방자치법", "공직선거법": "공직선거법", "특가법": "특정범죄 가중처벌 등에 관한 법률",
}


def full_name(name):
    m = re.match(r"(.*?)( 시행령| 시행규칙)?$", name.strip())
    return ALIAS.get(m[1], m[1]) + (m[2] or "")


def get(url):
    err = None
    for _ in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.law.go.kr/"})
            return urllib.request.urlopen(req, timeout=60).read().decode("utf8", "replace")
        except Exception as e:  # noqa: BLE001
            err = e
            time.sleep(1.5)
    raise err


def fetch(name, day=None):
    """시행일이 day(YYYYMMDD, 기본 오늘) 이전인 것 가운데 가장 최근 시행본"""
    day = day or datetime.date.today().strftime("%Y%m%d")
    CACHE.mkdir(parents=True, exist_ok=True)
    f = CACHE / f"{name.replace('/', '_')}@{day}.txt"
    if f.exists():
        return f.read_text(encoding="utf8")
    a = get("https://www.law.go.kr/" + urllib.parse.quote("법령/" + name))
    m = re.search(r"lsId[^0-9]{1,20}(\d{4,6})", a)
    if not m:
        raise SystemExit(f"법령을 찾지 못했어요: {name} (정식 이름으로 다시 해 보세요)")
    h = get(f"https://www.law.go.kr/LSW/lsHstListR.do?lsId={m[1]}&chrClsCd=010202")
    vers = [(e, s) for s, _p, _no, e in re.findall(r"lsViewLsHst2\('(\d+)', '(\d+)', '(\d+)', '(\d+)'", h) if e <= day]
    if not vers:
        raise SystemExit(f"시행 이력을 찾지 못했어요: {name}")
    e, s = max(vers)
    b = get(f"https://www.law.go.kr/LSW/lsInfoR.do?lsiSeq={s}&efYd={e}&chrClsCd=010202&ancYnChk=0&urlMode=lsInfoP")
    t = html.unescape(re.sub(r"</?[a-zA-Z!][^>]*>", "", re.sub(r"(?s)<(script|style).*?</\1>", "", b)))
    t = re.sub(r"[ \t\r\xa0]+", " ", t)
    t = re.sub(r"\s*\n\s*", "\n", t)
    if len(t) < 300:
        raise SystemExit(f"원문이 비어 있어요: {name}")
    t = f"### {name} | 시행 {e[:4]}-{e[4:6]}-{e[6:]} | lsiSeq {s}\n{t}"
    f.write_text(t, encoding="utf8")
    return t


ART = re.compile(r"(?m)^(제\d+조(?:의\d+)?)\s*(\([^)\n]*\))?")


def articles(text):
    """{조 번호: (제목, 본문)} — 본문 앞 차례 부분의 같은 번호는 뒤에 나온 진짜 조문이 덮어쓴다"""
    out = {}
    ms = list(ART.finditer(text))
    for i, m in enumerate(ms):
        body = text[m.start(): ms[i + 1].start() if i + 1 < len(ms) else len(text)].strip()
        if len(body) >= len(out.get(m[1], ("", ""))[1]):
            out[m[1]] = ((m[2] or "").strip("()"), body)
    return out


def main(argv):
    if len(argv) < 2:
        raise SystemExit(__doc__)
    name = full_name(argv[0])
    text = fetch(name)
    head = text.split("\n", 1)[0]
    arts = articles(text)
    print(head)
    if argv[1] == "--list":
        for k, (t, _b) in arts.items():
            print(k, t)
    elif argv[1] == "--grep":
        words = argv[2:]
        hit = [(k, b) for k, (_t, b) in arts.items() if all(w in b for w in words)]
        for k, b in hit[:12]:
            print("\n" + b[:3000])
        print(f"\n({len(hit)}개 조문에 있음{', 앞의 12개만 보임' if len(hit) > 12 else ''})")
    else:
        for a in argv[1:]:
            m = re.match(r"(?:제)?(\d+)(?:조)?(?:의(\d+))?$", a)
            key = f"제{m[1]}조" + (f"의{m[2]}" if m and m[2] else "") if m else a
            print("\n" + (arts[key][1][:6000] if key in arts else f"{key}: 이 법령에 없는 조문이에요"))


if __name__ == "__main__":
    main(sys.argv[1:])
