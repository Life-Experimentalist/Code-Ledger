/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * The card that appears on the problem page after an accepted submission:
 * "saved", whether it was a re-solve, the streak, and then the AI review as
 * soon as it exists, so nobody has to open the library to read it.
 *
 * Content-script safe: no framework, a closed shadow root so the page's CSS
 * cannot reach in, and every string from outside is written with textContent.
 * The review is model output and the page is a third party's, so nothing here
 * ever goes through innerHTML.
 */

const HOST_ID = "codeledger-review-card";
let inited = false;

const CSS = `
:host{all:initial}
*{box-sizing:border-box}
.card{position:fixed;right:16px;bottom:16px;z-index:2147483000;width:380px;max-width:calc(100vw - 32px);max-height:70vh;display:flex;flex-direction:column;
 font:13px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e6edf7;background:#0f1424;border:1px solid #243052;border-radius:14px;box-shadow:0 12px 40px #0009;overflow:hidden}
.hd{display:flex;align-items:center;gap:8px;padding:10px 12px;background:#141b33;border-bottom:1px solid #243052}
.hd b{font-size:13px;font-weight:600;flex:1}
.pill{font-size:11px;padding:2px 8px;border-radius:999px;background:#0e7490;color:#ecfeff;white-space:nowrap}
.pill.warn{background:#92400e;color:#fffbeb}
button{all:unset;cursor:pointer;color:#94a3b8;padding:2px 6px;border-radius:6px}
button:hover{background:#ffffff14;color:#fff}
.bd{padding:12px;overflow:auto}
.muted{color:#8b9ab8;font-size:12px}
.bd p{margin:0 0 8px}
.bd ul{margin:0 0 8px;padding-left:18px}
.bd pre{margin:0 0 8px;padding:8px;background:#0a0f1d;border:1px solid #243052;border-radius:8px;overflow:auto;font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.bd code{font:12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#ffffff14;padding:0 4px;border-radius:4px}
.bd pre code{background:none;padding:0}
.bd h4{margin:10px 0 4px;font-size:13px;color:#67e8f9}
.ft{display:flex;gap:8px;padding:8px 12px;border-top:1px solid #243052;background:#0c1120}
.ft a,.ft button{font-size:12px;color:#67e8f9;text-decoration:none;padding:3px 8px;border:1px solid #243052;border-radius:8px}
.min .bd,.min .ft{display:none}
.spin{display:inline-block;width:10px;height:10px;border:2px solid #334155;border-top-color:#67e8f9;border-radius:50%;animation:s 0.8s linear infinite;vertical-align:-1px;margin-right:6px}
@keyframes s{to{transform:rotate(360deg)}}
`;

/** Append `text` with **bold** and `code` spans as real elements. */
function inline(parent, text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const el = document.createElement("strong");
      el.textContent = part.slice(2, -2);
      parent.appendChild(el);
    } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const el = document.createElement("code");
      el.textContent = part.slice(1, -1);
      parent.appendChild(el);
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

/** A deliberately small markdown subset: headings, bullets, fences, paragraphs. */
export function renderMarkdownInto(root, md) {
  const lines = String(md || "")
    .replace(/\r/g, "")
    .split("\n");
  let list = null;
  let fence = null;
  let para = [];
  const flushPara = () => {
    if (!para.length) return;
    const p = document.createElement("p");
    inline(p, para.join(" "));
    root.appendChild(p);
    para = [];
  };
  for (const raw of lines) {
    if (fence) {
      if (raw.trim().startsWith("```")) {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = fence.join("\n");
        pre.appendChild(code);
        root.appendChild(pre);
        fence = null;
      } else fence.push(raw);
      continue;
    }
    if (raw.trim().startsWith("```")) {
      flushPara();
      list = null;
      fence = [];
      continue;
    }
    const bullet = raw.match(/^\s*[-*]\s+(.*)$/);
    const heading = raw.match(/^#{1,4}\s+(.*)$/);
    if (bullet) {
      flushPara();
      if (!list) {
        list = document.createElement("ul");
        root.appendChild(list);
      }
      const li = document.createElement("li");
      inline(li, bullet[1]);
      list.appendChild(li);
    } else if (heading) {
      flushPara();
      list = null;
      const h = document.createElement("h4");
      h.textContent = heading[1];
      root.appendChild(h);
    } else if (!raw.trim()) {
      flushPara();
      list = null;
    } else {
      list = null;
      para.push(raw.trim());
    }
  }
  if (fence) {
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    code.textContent = fence.join("\n");
    pre.appendChild(code);
    root.appendChild(pre);
  }
  flushPara();
}

function build() {
  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement("div");
  host.id = HOST_ID;
  const shadow = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const card = document.createElement("div");
  card.className = "card";
  const hd = document.createElement("div");
  hd.className = "hd";
  const title = document.createElement("b");
  const pill = document.createElement("span");
  pill.className = "pill";
  const min = document.createElement("button");
  min.textContent = "–";
  min.title = "Minimise";
  const close = document.createElement("button");
  close.textContent = "✕";
  close.title = "Dismiss";
  hd.append(title, pill, min, close);
  const bd = document.createElement("div");
  bd.className = "bd";
  const ft = document.createElement("div");
  ft.className = "ft";
  const open = document.createElement("button");
  open.textContent = "Open in library";
  ft.append(open);
  card.append(hd, bd, ft);
  shadow.append(style, card);
  document.documentElement.appendChild(host);
  min.onclick = () => card.classList.toggle("min");
  close.onclick = () => host.remove();
  open.onclick = () => {
    try {
      chrome.runtime.sendMessage({ type: "OPEN_LIBRARY" });
    } catch (_) {}
  };
  return { host, card, title, pill, bd };
}

let ui = null;
const ensure = () => (ui && ui.host.isConnected ? ui : (ui = build()));

function onMessage(msg) {
  if (!msg || typeof msg.type !== "string") return;
  // The service worker broadcasts to every tab on the site; only the tab that
  // is showing this problem should react.
  if (msg.type.startsWith("CODELEDGER_") && msg.titleSlug) {
    const here = decodeURIComponent(location.pathname + location.search).toLowerCase();
    if (!here.includes(String(msg.titleSlug).toLowerCase())) return;
  }
  if (msg.type === "CODELEDGER_SOLVE_SAVED") {
    const u = ensure();
    u.card.classList.remove("min");
    u.title.textContent = msg.recall ? "Re-solve saved" : "Saved to CodeLedger";
    u.pill.textContent =
      msg.streak > 0 ? `${msg.streak}-day streak` : msg.recall ? "counts for today" : "solved";
    u.pill.className = "pill";
    u.bd.textContent = "";
    const p = document.createElement("p");
    p.className = "muted";
    if (msg.review === "pending") {
      const sp = document.createElement("span");
      sp.className = "spin";
      p.append(sp, "Writing your review…");
    } else {
      p.textContent = msg.recall
        ? "Solving it again keeps your streak going. That is the point."
        : "Committing to your repo in the background.";
    }
    u.bd.appendChild(p);
  } else if (msg.type === "CODELEDGER_REVIEW_READY") {
    const u = ensure();
    u.bd.textContent = "";
    renderMarkdownInto(u.bd, msg.review);
    if (msg.next) {
      const n = document.createElement("p");
      n.className = "muted";
      n.textContent = `Next: ${msg.next}`;
      u.bd.appendChild(n);
    }
  } else if (msg.type === "CODELEDGER_REVIEW_FAILED") {
    const u = ensure();
    u.pill.textContent = "no review";
    u.pill.className = "pill warn";
    u.bd.textContent = "";
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = String(msg.reason || "The AI review did not come back.").slice(0, 240);
    u.bd.appendChild(p);
  }
}

export function initSolveReviewCard() {
  if (inited || typeof chrome === "undefined" || !chrome.runtime?.onMessage) return;
  inited = true;
  chrome.runtime.onMessage.addListener(onMessage);
}
