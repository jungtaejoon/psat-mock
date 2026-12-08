/* 방문 수 세기: 어떤 화면을 봤는지, 처음에 어디서 왔는지, 어떤 기능을 썼는지를 날짜별 횟수로만 Slop 서버에 세요.
   IP·쿠키·기기 id·풀이 기록 같은 방문자 정보는 보내지 않아요. 검색 로봇(네이버 Yeti 등)은 세지 않아요.
   주소에 ?notrack=1 을 붙여 한 번 열면 그 브라우저는 더 이상 세지 않아요 (?notrack=0 으로 되돌림). */
(function () {
  var q = [];
  window.atTrack = function (n, e, d) { q.push([n, e, d]); };
  try {
    var nt = /[?&]notrack=([01])/.exec(location.search);
    if (nt) nt[1] === "1" ? localStorage.setItem("at-notrack", "1") : localStorage.removeItem("at-notrack");
    if (localStorage.getItem("at-notrack")) return;
  } catch (e) {}
  if (navigator.webdriver || /bot|crawl|spider|slurp|headless|preview|lighthouse|yeti|daumoa|daum\/\d|scrap|python|curl|wget|httpclient|okhttp|java\/|facebookexternalhit|bytespider|ia_archiver/i.test(navigator.userAgent)) return;
  var S = [[/(^|\.)google\./, "google"], [/(^|\.)naver\.(com|me)$/, "naver"], [/(^|\.)daum\.net$|(^|\.)kakao\.com$/, "daum-kakao"],
    [/(^|\.)bing\.com$/, "bing"], [/(^|\.)duckduckgo\.com$/, "duckduckgo"], [/(^|\.)yahoo\./, "yahoo"], [/^t\.co$|(^|\.)x\.com$|(^|\.)twitter\.com$/, "x"],
    [/(^|\.)facebook\.com$/, "facebook"], [/(^|\.)instagram\.com$/, "instagram"], [/(^|\.)threads\.(net|com)$/, "threads"], [/(^|\.)youtube\.com$/, "youtube"],
    [/(^|\.)reddit\.com$/, "reddit"], [/(^|\.)chatgpt\.com$|(^|\.)openai\.com$/, "chatgpt"], [/(^|\.)perplexity\.ai$/, "perplexity"],
    [/(^|\.)claude\.ai$/, "claude"], [/^slop\.ai\.kr$/, "slop"], [/^jungtaejoon\.github\.io$/, "slop-log"], [/(^|\.)dcinside\.com$/, "dcinside"]];
  function source() {
    var m = /[?&]utm_source=([^&#]+)/.exec(location.search);
    if (m) return ("utm:" + decodeURIComponent(m[1]).toLowerCase().replace(/[^a-z0-9._-]/g, "")).slice(0, 60);
    var r = document.referrer; if (!r) return "direct";
    var u; try { u = new URL(r); } catch (e) { return "direct"; }
    var h = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, "");
    if (h === location.hostname.replace(/^www\./, "")) return null;
    for (var i = 0; i < S.length; i++) if (S[i][0].test(h)) return S[i][1];
    return h.replace(/[^a-z0-9.-]/g, "").slice(0, 60) || "direct";
  }
  // 화면 이름: 홈, 시험 홈(#/x/시험), 풀기 시작(#/start/exam|practice), 푸는 중(#/exam), 결과(#/result), 검색용 정적 페이지(/psat/...)
  function key() {
    var p = location.pathname;
    if (p !== "/" && p !== "/index.html") return p;
    var h = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
    if (!h.length) return "/";
    if (h[0] === "x" && h[1]) return "/#/x/" + h[1];
    if (h[0] === "start") return "/#/start/" + (h[2] === "practice" ? "practice" : "exam");
    if (h[0] === "exam" || h[0] === "result") return "/#/" + h[0];
    return "/#/other";
  }
  var src = null, first = false, last = "";
  try { src = sessionStorage.getItem("at-src"); } catch (e) {}
  if (!src) { src = source() || "direct"; first = true; try { sessionStorage.setItem("at-src", src); } catch (e) {} }
  var ua = navigator.userAgent;
  var device = /iPad|Tablet|Android(?!.*Mobile)/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "tablet"
    : /Mobi|iPhone|iPod|Android/i.test(ua) ? "mobile" : "desktop";
  var BASE = "https://sbeickdtzkxxovlnnumo.supabase.co/rest/v1/rpc/", KEY = "sb_publishable_y_GuNh3abdFpwTgZ0hvzFg_jww2I5w1";
  function post(fn, body) {
    fetch(BASE + fn, { method: "POST", keepalive: true,
      headers: { "Content-Type": "application/json", apikey: KEY, Authorization: "Bearer " + KEY },
      body: JSON.stringify(body) }).catch(function () {});
  }
  function event(n, e, d) { post("track_site_event", { p_site: "alltests", p_name: n, p_exam: e || "", p_detail: d || "", p_device: device }); }
  if (first) {
    var back = false;
    try { back = !!localStorage.getItem("at-seen"); localStorage.setItem("at-seen", "1"); } catch (e) {}
    event("visit", "", back ? "back" : "new");
    event("hour", "", ("0" + new Date(Date.now() + 9 * 3600e3).getUTCHours()).slice(-2));
  }
  function send() {
    var k = encodeURI(key()).replace(/[^A-Za-z0-9\/_.%~#-]/g, "").slice(0, 120);
    if (k === last) return; last = k;
    post("track_site", { p_site: "alltests", p_path: k, p_source: src, p_first: first });
    first = false;
  }
  send();
  window.addEventListener("hashchange", send);
  // 화면 코드가 이 스크립트보다 먼저 부른 기능 사용도 보낸다
  var pending = (window.__atq || []).concat(q);
  window.atTrack = event;
  window.__atq = [];
  pending.forEach(function (x) { event(x[0], x[1], x[2]); });
})();
