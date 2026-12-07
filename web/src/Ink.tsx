import { useCallback, useEffect, useRef, useState } from "react";
import { trackOnce } from "./track";

/*
 * 문항 위 필기 (펜 태블릿용)
 * - 펜(애플 펜슬·S펜)은 언제나 그리고, 손가락은 평소처럼 스크롤한다. 손바닥이 닿아도 선이 생기지 않는다.
 * - "손가락·마우스로 쓰기"를 켜면 펜이 없는 기기에서도 그릴 수 있다.
 * - 펜으로 콕 찍기만 하면(움직임이 거의 없으면) 그 자리의 보기·버튼을 누른 것으로 친다.
 * - 좌표는 문항 본문 폭(최대 640px)을 1000으로 본 단위로 저장해, 화면 크기가 바뀌어도 글자 위치를 따라간다.
 * - 문항마다, 원본 PDF/텍스트 보기마다 따로 이 기기에 저장한다.
 */

type Tool = "pen" | "hl" | "eraser";
type Color = "k" | "r" | "b";
interface Stroke {
  t: "p" | "h";
  c: Color | "y";
  /** x, y, 압력(0~1) 이 차례로 반복 */
  p: number[];
}

const CONTENT_MAX = 640;
const UNIT = 1000;
const PEN_W = 2.6;
const HL_W = 20;
const ERASE_R = 14;
const PREFIX = "alltests.ink.v1:";
const PREF = "alltests.ink.pref";
const COLORS: Record<Color, string> = { k: "", r: "#e03131", b: "#1c7ed6" };

interface Pref {
  tool: Tool;
  color: Color;
  touch: boolean;
  open: boolean;
  pen: boolean;
}
function readPref(): Pref {
  const d: Pref = { tool: "pen", color: "k", touch: false, open: false, pen: false };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(PREF) || "{}") };
  } catch {
    return d;
  }
}
function writePref(p: Pref) {
  try {
    localStorage.setItem(PREF, JSON.stringify(p));
  } catch {
    /* 저장 못 해도 이번 화면에서는 쓴다 */
  }
}
function load(key: string): Stroke[] {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) || "[]");
  } catch {
    return [];
  }
}
function save(key: string, strokes: Stroke[]) {
  try {
    if (strokes.length) localStorage.setItem(PREFIX + key, JSON.stringify(strokes));
    else localStorage.removeItem(PREFIX + key);
  } catch {
    /* 저장 공간이 꽉 찼거나 사생활 보호 모드 */
  }
}

/** 한 문항의 필기 상태. 도구 막대와 그리는 면이 같이 쓴다 */
export function useInk(key: string) {
  const [pref, setPref] = useState(readPref);
  const [strokes, setStrokes] = useState<Stroke[]>(() => load(key));
  const cur = useRef(strokes);
  const history = useRef<Stroke[][]>([]);

  useEffect(() => {
    cur.current = load(key);
    history.current = [];
    setStrokes(cur.current);
  }, [key]);

  const commit = useCallback(
    (next: Stroke[]) => {
      history.current.push(cur.current);
      if (history.current.length > 60) history.current.shift();
      cur.current = next;
      save(key, next);
      setStrokes(next);
    },
    [key],
  );
  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) return;
    cur.current = prev;
    save(key, prev);
    setStrokes(prev);
  }, [key]);
  const clear = useCallback(() => commit([]), [commit]);
  const update = useCallback((p: Partial<Pref>) => {
    setPref((x) => {
      const n = { ...x, ...p };
      writePref(n);
      return n;
    });
  }, []);

  const get = useCallback(() => cur.current, []);
  return { key, pref, update, strokes, get, commit, undo, clear, canUndo: history.current.length > 0 };
}
export type Ink = ReturnType<typeof useInk>;

export function InkBar({ ink }: { ink: Ink }) {
  const { pref, update } = ink;
  if (!pref.open)
    return (
      <button type="button" className="ink-open" onClick={() => update({ open: true })} title="펜이나 손가락으로 문제 위에 밑줄·메모">
        ✎ 필기
      </button>
    );
  const pick = (tool: Tool, color?: Color) => update(color ? { tool, color } : { tool });
  return (
    <div className="ink-bar" role="toolbar" aria-label="필기 도구">
      {(["k", "r", "b"] as Color[]).map((c) => (
        <button
          key={c}
          type="button"
          className={`ink-pen ink-${c}`}
          aria-pressed={pref.tool === "pen" && pref.color === c}
          aria-label={`펜 ${c === "k" ? "검정" : c === "r" ? "빨강" : "파랑"}`}
          onClick={() => pick("pen", c)}
        />
      ))}
      <button type="button" aria-pressed={pref.tool === "hl"} onClick={() => pick("hl")} className="ink-hl">
        형광펜
      </button>
      <button type="button" aria-pressed={pref.tool === "eraser"} onClick={() => pick("eraser")}>
        지우개
      </button>
      <button type="button" className="ink-undo" onClick={ink.undo} disabled={!ink.canUndo} aria-label="되돌리기">
        ↶
      </button>
      <button type="button" onClick={ink.clear} disabled={!ink.strokes.length}>
        모두 지우기
      </button>
      <label className="ink-touch" title="펜이 없는 기기에서 손가락이나 마우스로 그립니다. 켜 두면 손가락 스크롤 대신 그려져요.">
        <input type="checkbox" checked={pref.touch} onChange={(e) => update({ touch: e.target.checked })} />
        손가락·마우스로 쓰기
      </label>
      <button type="button" className="ink-close" onClick={() => update({ open: false })} aria-label="필기 도구 접기">
        ×
      </button>
    </div>
  );
}

function inkColor(c: Stroke["c"], el: HTMLElement) {
  if (c === "y") return "rgba(255, 200, 0, 0.38)";
  if (c === "k") return getComputedStyle(el).getPropertyValue("--ink").trim() || "#1b1f27";
  return COLORS[c];
}

function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, sc: number, ox: number, color: string) {
  const p = s.p;
  const n = p.length / 3;
  if (!n) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  const X = (i: number) => ox + p[i * 3] * sc;
  const Y = (i: number) => p[i * 3 + 1] * sc;
  if (s.t === "h") {
    ctx.lineWidth = HL_W * sc;
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(X(0), Y(0));
    for (let i = 1; i < n; i++) ctx.lineTo(X(i), Y(i));
    if (n === 1) ctx.lineTo(X(0) + 0.1, Y(0));
    ctx.stroke();
    return;
  }
  const w = (i: number) => PEN_W * sc * (0.45 + 0.9 * p[i * 3 + 2]);
  if (n === 1) {
    ctx.beginPath();
    ctx.arc(X(0), Y(0), w(0) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  // 점 사이 중점을 잇는 2차 곡선으로 부드럽게, 굵기는 압력에 따라 구간마다
  let mx = X(0);
  let my = Y(0);
  for (let i = 1; i < n; i++) {
    const nx = i < n - 1 ? (X(i) + X(i + 1)) / 2 : X(i);
    const ny = i < n - 1 ? (Y(i) + Y(i + 1)) / 2 : Y(i);
    ctx.beginPath();
    ctx.lineWidth = w(i);
    ctx.moveTo(mx, my);
    ctx.quadraticCurveTo(X(i), Y(i), nx, ny);
    ctx.stroke();
    mx = nx;
    my = ny;
  }
}

/** 문항 본문을 감싸 그 위에 그린다 */
export function InkSurface({ ink, children }: { ink: Ink; children: React.ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inkRef = useRef(ink);
  inkRef.current = ink;
  const live = useRef<Stroke | null>(null);
  const erasing = useRef<Stroke[] | null>(null);

  const geom = () => {
    const el = wrap.current!;
    const W = el.clientWidth;
    const cw = Math.min(W, CONTENT_MAX);
    return { W, sc: cw / UNIT, ox: (W - cw) / 2 };
  };

  const redraw = useCallback(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const dpr = window.devicePixelRatio || 1;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
    }
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { sc, ox } = geom();
    const base = erasing.current ?? inkRef.current.get();
    const all = live.current ? [...base, live.current] : base;
    // 형광펜을 먼저 깔고 펜 글씨를 그 위에
    for (const s of all) if (s.t === "h") drawStroke(ctx, s, sc, ox, inkColor(s.c, el));
    for (const s of all) if (s.t === "p") drawStroke(ctx, s, sc, ox, inkColor(s.c, el));
  }, []);

  useEffect(redraw, [ink.strokes, redraw]);
  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => redraw());
    ro.observe(el);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", redraw);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", redraw);
    };
  }, [redraw]);

  useEffect(() => {
    const el = wrap.current!;
    let active: { id: number; pen: boolean; tool: Tool; x0: number; y0: number; moved: boolean; erased: Stroke[] | null } | null = null;
    let suppressUntil = 0;
    let lastType = "";
    let synthetic = false;

    const pos = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const { sc, ox } = geom();
      return [(e.clientX - r.left - ox) / sc, (e.clientY - r.top) / sc] as const;
    };
    const wants = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest?.(".ink-bar")) return false;
      if (e.pointerType === "pen") return true;
      const { pref } = inkRef.current;
      return pref.touch && (e.pointerType === "touch" || (e.pointerType === "mouse" && e.button === 0));
    };
    const eraseAt = (x: number, y: number) => {
      const cur = active!.erased ?? inkRef.current.get();
      const keep = cur.filter((s) => {
        const r = ERASE_R + (s.t === "h" ? HL_W / 2 : PEN_W);
        for (let i = 0; i < s.p.length; i += 3) {
          if ((s.p[i] - x) ** 2 + (s.p[i + 1] - y) ** 2 < r * r) return false;
        }
        return true;
      });
      if (keep.length !== cur.length) {
        active!.erased = keep;
        live.current = null;
        // 지우는 중에도 바로 보이게 (저장은 손을 뗄 때 한 번)
        erasing.current = keep;
        redraw();
      }
    };
    const addPoint = (e: PointerEvent) => {
      const s = live.current;
      if (!s) return;
      const [x, y] = pos(e);
      const n = s.p.length;
      if (n && Math.hypot(s.p[n - 3] - x, s.p[n - 2] - y) < 1.2) return;
      const pr = e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 0.5;
      s.p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pr * 100) / 100);
    };

    const down = (e: PointerEvent) => {
      if (active || !wants(e)) return;
      const { pref } = inkRef.current;
      if (e.pointerType === "pen" && !pref.pen) inkRef.current.update({ pen: true, open: true });
      e.preventDefault();
      e.stopPropagation();
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* 이미 끝난 포인터 */
      }
      // S펜 버튼을 누른 채 그리면 지우개
      const tool: Tool = e.buttons & 32 ? "eraser" : pref.tool;
      active = { id: e.pointerId, pen: e.pointerType === "pen", tool, x0: e.clientX, y0: e.clientY, moved: false, erased: null };
      if (tool === "eraser") {
        const [x, y] = pos(e);
        eraseAt(x, y);
      } else {
        live.current = { t: tool === "hl" ? "h" : "p", c: tool === "hl" ? "y" : pref.color, p: [] };
        addPoint(e);
      }
    };
    const move = (e: PointerEvent) => {
      if (!active || e.pointerId !== active.id) return;
      e.preventDefault();
      if (Math.hypot(e.clientX - active.x0, e.clientY - active.y0) > 6) active.moved = true;
      const evs = e.getCoalescedEvents?.() ?? [e];
      for (const ce of evs.length ? evs : [e]) {
        if (active.tool === "eraser") {
          const [x, y] = pos(ce);
          eraseAt(x, y);
        } else addPoint(ce);
      }
      if (active.tool !== "eraser") redraw();
    };
    const up = (e: PointerEvent) => {
      if (!active || e.pointerId !== active.id) return;
      const a = active;
      active = null;
      const s = live.current;
      live.current = null;
      suppressUntil = performance.now() + 400;
      lastType = e.pointerType;
      if (a.tool === "eraser") {
        erasing.current = null;
        if (a.erased) inkRef.current.commit(a.erased);
        else redraw();
        return;
      }
      if (!a.moved && e.type === "pointerup") {
        // 콕 찍기: 선을 남기지 않고 그 자리의 보기·버튼을 누른다
        redraw();
        const t = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
        const btn = t?.closest<HTMLElement>("button, a, label, input");
        if (btn && el.contains(btn)) {
          synthetic = true;
          btn.click();
          synthetic = false;
        }
        return;
      }
      if (s && s.p.length) {
        inkRef.current.commit([...inkRef.current.get(), s]);
        trackOnce(`ink:${inkRef.current.key}`, "ink", e.pointerType === "pen" || e.pointerType === "touch" ? e.pointerType : "mouse");
      }
      else redraw();
    };
    // 펜으로 그린 뒤 브라우저가 따로 만들어 내는 클릭은 막는다 (선 긋다가 보기가 골라지지 않게)
    const click = (e: MouseEvent) => {
      // 같은 종류의 포인터가 만든 클릭만 막는다 (펜으로 그린 직후 손가락·마우스로 보기를 누르는 건 그대로)
      const type = (e as PointerEvent).pointerType;
      if (!synthetic && performance.now() < suppressUntil && (!type || type === lastType)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    // 아이패드 사파리: 펜슬 터치는 스크롤·글자 선택을 막고, 손가락은 그대로 둔다
    const touch = (e: TouchEvent) => {
      // 펜 포인터가 눌린 상태면(포인터 이벤트가 터치 이벤트보다 먼저 온다) 안드로이드 크롬에서도 스크롤을 막는다
      const stylus =
        active?.pen || Array.from(e.touches).some((t) => (t as Touch & { touchType?: string }).touchType === "stylus");
      if (stylus || (inkRef.current.pref.touch && !(e.target as HTMLElement).closest?.(".ink-bar"))) e.preventDefault();
    };

    el.addEventListener("pointerdown", down, { capture: true });
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("click", click, { capture: true });
    el.addEventListener("touchstart", touch, { passive: false });
    el.addEventListener("touchmove", touch, { passive: false });
    return () => {
      el.removeEventListener("pointerdown", down, { capture: true });
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("click", click, { capture: true });
      el.removeEventListener("touchstart", touch);
      el.removeEventListener("touchmove", touch);
    };
  }, [redraw]);

  return (
    <div ref={wrap} className={`ink-wrap ${ink.pref.touch ? "drawing" : ""}`}>
      {children}
      <canvas ref={canvas} className="ink-canvas" aria-hidden="true" />
    </div>
  );
}
