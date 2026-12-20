// X Quick Visible About
// プロフィールの「〜からXを利用しています」行を裏でホバーして
// 「このアカウントについて」カードの内容を取得し、行の下に常時表示する。

(() => {
  "use strict";

  const BOX_ID = "xqva-about-box";
  const PORTAL_SELECTOR = "[data-base-ui-portal], #layers";
  const HIDE_STYLE_ID = "xqva-hide-hovercard";
  const SCAN_INTERVAL_MS = 700;
  const CARD_TIMEOUT_MS = 6000;
  const MAX_RETRIES = 2;

  // プロフィールページではないパス
  const RESERVED = new Set([
    "home", "explore", "notifications", "messages", "i", "settings",
    "search", "compose", "login", "logout", "tos", "privacy", "about",
    "jobs", "hashtag", "follower_requests", "verified_followers"
  ]);

  /** @type {Map<string, object>} screenName -> 抽出済み情報 */
  const cache = new Map();
  let scanning = false;
  let failedFor = new Map(); // screenName -> リトライ回数

  function getScreenName() {
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/?$/);
    if (!m) return null;
    if (RESERVED.has(m[1].toLowerCase())) return null;
    return m[1];
  }

  // 「〜からXを利用しています / Joined ...」のホバー対象要素を探す。
  // ホバーカード内にも同じ /about リンクがあるため、ポータル内は除外する。
  function findTrigger(screenName) {
    const href = `/${screenName}/about`.toLowerCase();
    for (const a of document.querySelectorAll('a[href$="/about" i]')) {
      if (a.closest(PORTAL_SELECTOR)) continue;
      if (a.getAttribute("href").toLowerCase() === href) return a;
    }
    return null;
  }

  function fireMouse(el, types, clientX, clientY) {
    for (const type of types) {
      const opts = {
        bubbles: !/enter|leave/.test(type),
        cancelable: true,
        view: window,
        clientX,
        clientY
      };
      el.dispatchEvent(
        type.startsWith("pointer")
          ? new PointerEvent(type, { ...opts, pointerType: "mouse" })
          : new MouseEvent(type, opts)
      );
    }
  }

  function openHover(el) {
    const r = el.getBoundingClientRect();
    fireMouse(
      el,
      ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"],
      r.left + r.width / 2,
      r.top + r.height / 2
    );
  }

  function closeHover(el) {
    if (!el.isConnected) return;
    // カードから十分離れた座標で抜けないと、カードへの移動中とみなされて閉じない
    const r = el.getBoundingClientRect();
    fireMouse(
      el,
      ["pointermove", "pointerout", "pointerleave", "mouseout", "mouseleave"],
      r.right + 400,
      r.bottom + 400
    );
  }

  // スキャン中にカードが一瞬見えるのを防ぐ
  function addHideStyle() {
    if (document.getElementById(HIDE_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = HIDE_STYLE_ID;
    style.textContent =
      "[data-base-ui-portal]:not(:has([role=menu], [role=dialog], [role=listbox])) { opacity: 0 !important; pointer-events: none !important; }";
    document.head.appendChild(style);
  }

  function removeHideStyle() {
    document.getElementById(HIDE_STYLE_ID)?.remove();
  }

  function findCard() {
    for (const n of document.querySelectorAll(PORTAL_SELECTOR)) {
      if (/このアカウントについて|About this account/.test(n.innerText || "")) return n;
    }
    return null;
  }

  // カードの中身が読み込まれるまで待ち、抽出結果を返す（時間切れなら null）
  function waitForInfo(timeout) {
    return new Promise((resolve) => {
      const started = Date.now();
      const timer = setInterval(() => {
        const card = findCard();
        const info = card && parseInfo(card.innerText || "");
        if (info && Object.keys(info).length > 0) {
          clearInterval(timer);
          resolve(info);
        } else if (Date.now() - started > timeout) {
          clearInterval(timer);
          resolve(null);
        }
      }, 150);
    });
  }

  function parseInfo(text) {
    const info = {};
    let m;

    if ((m = text.match(/(?:拠点|所在地)[:：]\s*([^\n]+)/))) {
      info.location = m[1].trim();
    } else if ((m = text.match(/Account based in[:：]?\s*([^\n]+)/i))) {
      info.location = m[1].trim();
    }

    if ((m = text.match(/^(.+?)\s*経由で接続/m) || text.match(/接続元[:：]\s*([^\n]+)/))) {
      info.via = m[1].trim();
    } else if ((m = text.match(/Connected via[:：]?\s*([^\n]+)/i))) {
      info.via = m[1].trim();
    }

    if ((m = text.match(/登録日[:：]\s*(\d{4})年(\d{1,2})月/) || text.match(/(\d{4})年(\d{1,2})月からXを利用/))) {
      info.joined = `${m[1]}年${m[2]}月`;
    } else if ((m = text.match(/Joined\s+([A-Za-z]+)\s+(\d{4})/))) {
      info.joined = `${m[1]} ${m[2]}`;
    }

    if (/ユーザー名の変更なし|No username changes/i.test(text)) {
      info.renames = "0回";
    } else if ((m = text.match(/ユーザー名の変更\s*(\d+)\s*回/))) {
      info.renames = `${m[1]}回`;
      const d = text.match(/前回の変更[:：]?\s*(\d{4})年(\d{1,2})月/);
      if (d) info.renamedAt = `${d[1]}年${d[2]}月`;
    } else if ((m = text.match(/(\d+)\s+username changes?/i))) {
      info.renames = `${m[1]}回`;
      const d = text.match(/Last on\s+([^\n]+)/i);
      if (d) info.renamedAt = d[1];
    }

    return info;
  }

  function makeChip(label, value) {
    const chip = document.createElement("span");
    chip.style.cssText =
      "display:inline-flex;align-items:center;gap:4px;padding:2px 10px;" +
      "border:1px solid rgba(113,118,123,.45);border-radius:9999px;" +
      "font-size:13px;line-height:18px;white-space:nowrap;";
    const l = document.createElement("span");
    l.textContent = label + ":";
    l.style.cssText = "color:rgb(113,118,123);";
    const v = document.createElement("span");
    v.textContent = value;
    v.style.cssText = "font-weight:700;color:inherit;";
    chip.append(l, v);
    return chip;
  }

  function render(screenName, info) {
    document.getElementById(BOX_ID)?.remove();
    // リンク → アイコンとの組 → 場所・URL・登録日が並ぶ行
    const anchor = findTrigger(screenName)?.parentElement?.parentElement;
    if (!anchor) return false;

    const box = document.createElement("div");
    box.id = BOX_ID;
    box.dataset.user = screenName;
    box.style.cssText =
      "display:flex;flex-wrap:wrap;gap:6px;" +
      'font-family:inherit;color:inherit;';

    const items = [];
    if (info.location) items.push(["所在国", info.location]);
    if (info.via) items.push(["接続元", info.via]);
    if (info.joined) items.push(["利用開始", info.joined]);
    if (info.renames) {
      items.push([
        "ユーザー名変更",
        info.renames + (info.renamedAt ? `（前回: ${info.renamedAt}）` : "")
      ]);
    }
    if (items.length === 0) return false;

    for (const [label, value] of items) box.appendChild(makeChip(label, value));
    anchor.insertAdjacentElement("afterend", box);
    return true;
  }

  async function scan(screenName) {
    if (scanning) return;
    const trigger = findTrigger(screenName);
    if (!trigger) return;
    scanning = true;
    addHideStyle();
    try {
      openHover(trigger);
      const info = await waitForInfo(CARD_TIMEOUT_MS);
      if (info) {
        cache.set(screenName, info);
        failedFor.delete(screenName);
        if (getScreenName() === screenName) render(screenName, info);
      } else {
        failedFor.set(screenName, (failedFor.get(screenName) || 0) + 1);
      }
      closeHover(trigger);
      // カードが閉じるのを少し待ってから非表示スタイルを外す
      await new Promise((r) => setTimeout(r, 800));
    } finally {
      removeHideStyle();
      scanning = false;
    }
  }

  function tick() {
    const screenName = getScreenName();
    if (!screenName) {
      document.getElementById(BOX_ID)?.remove();
      return;
    }
    const box = document.getElementById(BOX_ID);
    if (box && box.dataset.user === screenName && box.isConnected) return;
    if (box && box.dataset.user !== screenName) box.remove();

    if (cache.has(screenName)) {
      // Reactの再レンダリングで消えた場合は再挿入
      render(screenName, cache.get(screenName));
      return;
    }
    if ((failedFor.get(screenName) || 0) > MAX_RETRIES) return;
    scan(screenName);
  }

  setInterval(tick, SCAN_INTERVAL_MS);
})();
