"""매일 업데이트 알림 본문 만들기 (update.yml 에서 커밋 뒤에 실행).

usage: update_notice.py <BEFORE_SHA> <OUT.md>
이번 실행 전(BEFORE_SHA)과 지금을 비교해 알릴 게 있으면 OUT.md 에 본문을 쓰고, 없으면 파일을 만들지 않는다.
- 새로 올라온 기출 시험지, 확정 정답이 새로 반영된 시험지
- AI 적중 기록(data/hits/history.json)이 새로 생긴 시험
- 기출 수집 단계가 실패했는지 (환경 변수 FAILED 에 단계 이름이 공백 없이 쉼표로)
"""
import json, os, subprocess, sys

SITE = "https://alltests.ai.kr"
BEFORE, OUT = sys.argv[1], sys.argv[2]


def old(path):
    try:
        return json.loads(subprocess.run(["git", "show", f"{BEFORE}:{path}"], capture_output=True, check=True, text=True).stdout)
    except Exception:
        return None


def new(path):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return None


exams = {e["id"]: e["name"] for e in json.load(open("web/src/exams.json", encoding="utf-8"))["exams"]}


def name(p):
    return f"{p['year']} {exams.get(p['exam'], p['exam'])} {p.get('group', '')} {p['subject']}".replace("  ", " ")


lines = []
b = {p["id"]: p for p in (old("web/public/data/index.json") or {}).get("papers", [])}
a = {p["id"]: p for p in (new("web/public/data/index.json") or {}).get("papers", [])}
if b:  # 이전 목록을 못 읽으면 전부 "새 시험"으로 보이므로 비교하지 않는다
    added = [a[k] for k in a if k not in b]
    final = [a[k] for k in a if k in b and a[k].get("answersFinal") and not b[k].get("answersFinal")]
    if added:
        lines.append(f"### 🆕 새 기출 {len(added)}개")
        by = {}
        for p in added:
            by.setdefault(p["exam"], []).append(p)
        for ex, ps in by.items():
            lines.append(f"- **{exams.get(ex, ex)}** ([시험 보기]({SITE}/#/x/{ex})): " + ", ".join(name(p) for p in ps[:12]) + (f" 외 {len(ps) - 12}개" if len(ps) > 12 else ""))
    if final:
        lines.append(f"### ✅ 확정 정답 반영 {len(final)}개")
        lines += [f"- {name(p)}" for p in final[:20]] + ([f"- 외 {len(final) - 20}개"] if len(final) > 20 else [])

hb = old("data/hits/history.json") or {}
ha = new("data/hits/history.json") or {}
fresh = [k for k in ha if k not in hb]
if fresh:
    lines.append(f"### 🎯 AI 적중 기록 {len(fresh)}개 시험 ([적중 기록]({SITE}/#/hits))")
    for k in fresh[:20]:
        h = ha[k]
        lines.append(f"- {name(a[k]) if k in a else k}: 적중률 {round(h.get('hit', 0) * 100)}% ({h.get('n', '?')}문항)")

failed = [s for s in os.environ.get("FAILED", "").split(",") if s]
if failed:
    lines.append("### ⚠️ 수집 단계 실패")
    lines.append("시행 기관 사이트가 잠시 안 열렸을 수 있어요. 다음 실행에서 다시 확인합니다. 며칠 계속되면 확인이 필요해요.")
    lines += [f"- {s}" for s in failed]

if lines:
    run = f"{os.environ.get('GITHUB_SERVER_URL', 'https://github.com')}/{os.environ.get('GITHUB_REPOSITORY', '')}/actions/runs/{os.environ.get('GITHUB_RUN_ID', '')}"
    open(OUT, "w", encoding="utf-8").write("\n".join(lines) + f"\n\n[이번 실행 기록]({run}) · [사이트]({SITE})\n")
    print("\n".join(lines))
else:
    print("알릴 것 없음")
