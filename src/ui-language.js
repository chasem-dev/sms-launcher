// The launcher's own language (Settings → Launcher → Launcher language). The pages are written in
// English; this puts each piece of text shown (a text node, or a title, aria-label, placeholder or alt)
// in the chosen language when its dictionary has it (ui-lang/<code>.js: English -> translation, where
// {} stands for a part filled in, such as a number or a name), as it is shown and whenever it changes.
// Text it has no entry for stays English. The English is kept, so switching back restores it.
(function () {
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);
  let code = 'en', exact = null, patterns = [];
  const shownText = new WeakMap();   // text node -> { en, shown }
  const shownAttr = new WeakMap();   // element -> { attr: { en, shown } }

  function escape(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function compile(dict) {
    exact = new Map(); patterns = [];
    for (const [en, tr] of Object.entries(dict || {})) {
      if (en.includes('{}')) {
        // with little text of its own ("{} of {}"), a pattern takes only short parts without spaces
        // (numbers, single names), so it never swallows a whole English sentence
        const words = en.replace(/\{\}/g, ' ').match(/[A-Za-z\u00c0-\u024f]{2,}/g) || [];
        const part = words.length >= 2 ? '([\\s\\S]*?)' : '(\\S*?)';
        const re = new RegExp('^' + en.split('{}').map(escape).join(part) + '$');
        patterns.push([re, tr]);
      } else exact.set(en, tr);
    }
    patterns.sort((a, b) => b[0].source.length - a[0].source.length);   // the most specific first
  }

  // The translation of an English text (its spaces at the ends kept), or null.
  function translate(text) {
    if (!exact) return null;
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    const core = m[2].replace(/\s+/g, ' ');
    if (!core) return null;
    let tr = exact.get(core);
    if (tr === undefined) {
      for (const [re, t] of patterns) {
        const hit = re.exec(core);
        if (!hit) continue;
        let k = 1;
        tr = t.replace(/\{\}/g, () => { const part = hit[k++] ?? ''; const word = exact.get(part.trim()); return word === undefined ? part : part.replace(part.trim(), word); });
        break;
      }
    }
    return tr === undefined ? null : m[1] + tr + m[3];
  }

  function skipped(node) {
    for (let el = node.nodeType === 1 ? node : node.parentElement; el; el = el.parentElement)
      if (SKIP.has(el.tagName) || el.hasAttribute('data-no-translate')) return true;
    return false;
  }

  function doText(node) {
    const seen = shownText.get(node);
    const en = seen && node.data === seen.shown ? seen.en : node.data;   // changed by the page: new English
    const shown = (code !== 'en' && translate(en)) || en;
    shownText.set(node, { en, shown });
    if (node.data !== shown) node.data = shown;
  }

  function doAttr(el, attr) {
    const value = el.getAttribute(attr);
    if (value === null) return;
    const all = shownAttr.get(el) || {};
    const seen = all[attr];
    const en = seen && value === seen.shown ? seen.en : value;
    const shown = (code !== 'en' && translate(en)) || en;
    all[attr] = { en, shown };
    shownAttr.set(el, all);
    if (value !== shown) el.setAttribute(attr, shown);
  }

  function walk(root) {
    if (root.nodeType === 3) { if (!skipped(root)) doText(root); return; }
    if (root.nodeType !== 1 || skipped(root)) return;
    for (const attr of ATTRS) if (root.hasAttribute(attr)) doAttr(root, attr);
    const it = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeType === 1 && (SKIP.has(n.tagName) || n.hasAttribute('data-no-translate')))
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    for (let n = it.nextNode(); n; n = it.nextNode()) {
      if (n.nodeType === 3) doText(n);
      else for (const attr of ATTRS) if (n.hasAttribute(attr)) doAttr(n, attr);
    }
  }

  const observer = new MutationObserver(records => {
    for (const r of records) {
      if (r.type === 'characterData') { if (!skipped(r.target)) doText(r.target); }
      else if (r.type === 'attributes') { if (!skipped(r.target)) doAttr(r.target, r.attributeName); }
      else for (const n of r.addedNodes) walk(n);
    }
  });

  function set(next) {
    next = next && (next === 'en' || window.UI_LANGUAGES?.[next]) ? next : 'en';
    if (next === code && exact) return;
    code = next;
    compile(code === 'en' ? {} : window.UI_LANGUAGES[code]);
    document.documentElement.lang = code;
    document.documentElement.dir = code === 'ar' || code === 'fa' ? 'rtl' : 'ltr';
    walk(document.body);
    observer.disconnect();
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  // For text the page builds itself (a confirm dialog's words): the translation, else the English.
  function t(english) { return (code !== 'en' && translate(english)) || english; }

  // The English still shown as English in the chosen language (for whoever adds a language's words).
  function untranslated() {
    const out = new Set();
    const it = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = it.nextNode(); n; n = it.nextNode()) {
      const seen = shownText.get(n);
      if (seen && seen.shown === seen.en && /[A-Za-z]{2}/.test(seen.en) && !skipped(n)) out.add(seen.en.replace(/\s+/g, ' ').trim());
    }
    for (const el of document.querySelectorAll('[title],[aria-label],[placeholder],[alt]')) {
      for (const [attr, seen] of Object.entries(shownAttr.get(el) || {}))
        if (seen.shown === seen.en && /[A-Za-z]{2}/.test(seen.en)) out.add(seen.en);
    }
    return [...out];
  }

  window.uiLanguage = { set, t, untranslated, get code() { return code; } };
})();
