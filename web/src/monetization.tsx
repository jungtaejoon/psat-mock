/**
 * 유료화 전환 지점을 한곳에 모아 둔다. 지금은 전부 무료.
 *
 * - 해설 열람 제한(구독/건당 결제): canViewExplanation() 만 바꾸면 된다.
 * - 광고: VITE_AD_CLIENT 환경변수를 넣고 빌드하면 <AdSlot/> 자리에 광고가 들어간다.
 */
import { useEffect, useRef } from "react";
import type { ItemRef } from "./types";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function canViewExplanation(_ref: ItemRef): boolean {
  return true;
}

// 애드센스 게시자 ID (공개값: 페이지 소스·ads.txt 에 그대로 보인다). 저장소 변수 AD_CLIENT 로 바꿀 수 있다
const AD_CLIENT = (import.meta.env.VITE_AD_CLIENT as string | undefined) || "ca-pub-3740206088538888";
/**
 * 광고 단위 id (애드센스 → 광고 → 광고 단위별에서 만든 숫자). 비어 있으면 그 자리는 아무것도 그리지 않고 스크립트도 안 불러온다.
 * 시험 푸는 화면(#/exam)에는 광고 자리를 두지 않는다.
 */
const SLOTS: Record<string, string> = {
  "home-bottom": "1813044921",
  "result-top": "7425619207",
  "hub-talk": "1928207951",
};

/** Buy Me a Coffee 후원 페이지. 비어 있으면 후원 버튼을 그리지 않는다 */
export const BMC_URL = "https://buymeacoffee.com/okeydokey";

export function AdSlot({ slot }: { slot: string }) {
  const ref = useRef<HTMLModElement>(null);
  const id = SLOTS[slot];
  useEffect(() => {
    if (!id || !ref.current) return;
    if (!document.querySelector("script[data-ad]")) {
      const s = document.createElement("script");
      s.async = true;
      s.dataset.ad = "1";
      s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${AD_CLIENT}`;
      s.crossOrigin = "anonymous";
      document.head.appendChild(s);
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((window as any).adsbygoogle ||= []).push({});
    } catch {
      /* noop */
    }
  }, [id]);
  if (!id) return null;
  return (
    <div className="ad-wrap" aria-label="광고">
      <span className="ad-label">광고</span>
      <ins ref={ref} className="adsbygoogle ad-slot" style={{ display: "block" }} data-ad-client={AD_CLIENT} data-ad-slot={id} data-ad-format="auto" data-full-width-responsive="true" />
    </div>
  );
}

/** 후원 버튼: 첫 화면 위쪽, 시험을 다 푼 뒤(결과 화면), 바닥글. 시험 푸는 화면에는 없다 */
export function SupportCoffee({ compact = false, variant }: { compact?: boolean; variant?: "hero" }) {
  if (!BMC_URL) return null;
  if (variant === "hero")
    return (
      <a className="coffee hero" href={BMC_URL} target="_blank" rel="noopener">
        <span className="cup" aria-hidden="true">☕</span>
        <span>
          <b>모든 기출·해설은 무료예요. 도움이 됐다면 커피 한 잔으로 응원해 주세요</b>
          <small>후원은 해설·기출을 늘리고 서버를 유지하는 데 써요</small>
        </span>
        <span className="go">후원하기 →</span>
      </a>
    );
  return (
    <a className={`coffee ${compact ? "compact" : ""}`} href={BMC_URL} target="_blank" rel="noopener">
      <span className="cup" aria-hidden="true">☕</span>
      <span>
        <b>올테스트가 도움이 됐다면 커피 한 잔 후원하기</b>
        {!compact && <small>해설·기출을 늘리고 서버를 유지하는 데 써요. Buy Me a Coffee로 이동해요.</small>}
      </span>
    </a>
  );
}
