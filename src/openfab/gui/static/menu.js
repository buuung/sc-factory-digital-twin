// 커서 자리에 뜨는 메뉴 하나. 우클릭, + 버튼, 공정 추가 버튼이 같이 쓴다.
// items: { text, hint?, run, disabled? } | { heading } | "line"
"use strict";

const Menu = (() => {
  let onClosed = null;
  const box = () => document.getElementById("menu");
  const buttons = () => [...box().querySelectorAll("button:not(:disabled)")];

  function build(item) {
    if (item === "line") return Object.assign(document.createElement("hr"));
    if (item.heading) return Object.assign(document.createElement("div"), { className: "menu-heading", textContent: item.heading });
    const b = Object.assign(document.createElement("button"), { type: "button", disabled: Boolean(item.disabled) });
    b.setAttribute("role", "menuitem");
    b.tabIndex = -1;
    b.append(Object.assign(document.createElement("span"), { textContent: item.text }));
    if (item.hint) b.append(Object.assign(document.createElement("span"), { className: "menu-hint", textContent: item.hint }));
    b.addEventListener("click", () => { close(false); item.run(); });
    return b;
  }

  // x, y는 화면 좌표. restore는 아무것도 고르지 않고 닫을 때 초점을 돌려놓는 함수
  function open(x, y, title, items, restore = null) {
    const menu = box();
    onClosed = restore;
    menu.setAttribute("aria-label", title);
    menu.replaceChildren(...items.map(build));
    menu.hidden = false;
    menu.style.left = `${Math.max(8, Math.min(x, document.documentElement.clientWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
    buttons()[0]?.focus({ preventScroll: true });
  }

  function close(restoreFocus = true) {
    if (box().hidden) return;
    box().hidden = true;
    if (restoreFocus) onClosed?.();
    onClosed = null;
  }

  function init() {
    document.addEventListener("pointerdown", (e) => { if (!e.target.closest("#menu")) close(false); }, true);
    window.addEventListener("resize", () => close(false));
    window.addEventListener("scroll", () => close(false), true);
    box().addEventListener("contextmenu", (e) => e.preventDefault());
    box().addEventListener("keydown", (e) => {
      const list = buttons(), at = list.indexOf(document.activeElement);
      const go = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
      if (go !== undefined) { e.preventDefault(); list[(go + list.length) % list.length]?.focus(); }
      if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close(); }
    });
  }

  return { init, open, close };
})();
