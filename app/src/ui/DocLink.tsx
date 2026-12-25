/* The Terms and Privacy pages, read in the app.
 *
 * Each is a page of its own (app/public), so a direct link, a new tab and a
 * copied link all open it as it is. A plain click opens the same page in a
 * dialog instead, so the app stays as it was behind it. The dialog shows the
 * page's own <main>, read from the page, so the words live in one place.
 *
 * The dialog is a native <dialog>, opened with showModal(), drawn as the
 * app's other dialogs are (.modal-back and .modal). The browser keeps focus
 * inside it and makes the page and any dialog behind it inert, as when the
 * terms open from the question that asks you to agree to them.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** The pages this opens. */
export type Doc = "terms.html" | "privacy.html";

/** What the dialog never shows from a page, though the page is this site's
 *  own: anything that runs or loads, a handler, and a script link. The CSP
 *  blocks each of them too. This does not lean on it. */
const DROP = "script, style, iframe, frame, object, embed, link, meta, base, form";

/** `main` without what DROP names, `on…` attributes and `javascript:` links. */
export function clean(main: Element): Element {
  for (const el of main.querySelectorAll(DROP)) el.remove();
  for (const el of main.querySelectorAll("*")) {
    for (const { name, value } of [...el.attributes]) {
      if (name.startsWith("on") || (/^(href|src|action|formaction|xlink:href)$/.test(name) && /^\s*javascript:/i.test(value))) {
        el.removeAttribute(name);
      }
    }
  }
  return main;
}

/** Each page's <main>, once read. */
const read = new Map<Doc, Promise<string>>();

function load(doc: Doc): Promise<string> {
  let page = read.get(doc);
  if (!page) {
    page = fetch(doc)
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${doc}: ${r.status}`))))
      .then((html) => {
        const main = new DOMParser().parseFromString(html, "text/html").querySelector("main");
        if (!main) throw new Error(`${doc} has no <main>`);
        return clean(main).innerHTML;
      });
    // A page that did not load is read again on the next try.
    page.catch(() => read.delete(doc));
    read.set(doc, page);
  }
  return page;
}

/** Whether a click is a plain one, which the app answers itself. A click
 *  with a modifier key or another button is the browser's. */
function plain(e: React.MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/** A link to `doc`. A plain click opens it in a dialog. A click with a
 *  modifier key, a middle click and the context menu go to the page. */
export function DocLink({ doc, id, className, children }: { doc: Doc; id?: string; className?: string; children: React.ReactNode }): React.ReactElement {
  const [open, setOpen] = useState(false);
  return (
    <>
      <a
        href={doc}
        id={id}
        className={className}
        // Read ahead, so the dialog opens with the page in it.
        onPointerEnter={() => void load(doc).catch(() => {})}
        onFocus={() => void load(doc).catch(() => {})}
        onClick={(e) => {
          if (!plain(e)) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      {open && <DocDialog doc={doc} onClose={() => setOpen(false)} />}
    </>
  );
}

function DocDialog({ doc: first, onClose }: { doc: Doc; onClose(): void }): React.ReactElement {
  /* The page on show. A link to the other page switches to it. */
  const [doc, setDoc] = useState(first);
  const [html, setHtml] = useState<string | null>(null);
  const box = useRef<HTMLDialogElement>(null);
  const prose = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });
  const id = `doc-${doc.replace(".html", "")}-title`;

  useLayoutEffect(() => {
    const d = box.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // jsdom has no showModal.
    if (typeof d.showModal === "function") d.showModal();
    else d.setAttribute("open", "");
    // Esc closes this dialog only, not the question it may sit over.
    const key = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    d.addEventListener("keydown", key);
    // The browser can ask to close it too, as on a second Esc in a row.
    const cancel = (e: Event): void => {
      e.preventDefault();
      close.current();
    };
    d.addEventListener("cancel", cancel);
    // The scrollbar's room comes out of the right padding, so the text has
    // the same margin on both sides. Overlay scrollbars take no room.
    const p = prose.current!;
    p.style.setProperty("--doc-sb", `${p.offsetWidth - p.clientWidth}px`);
    return () => {
      d.removeEventListener("keydown", key);
      d.removeEventListener("cancel", cancel);
      if (d.open && typeof d.close === "function") d.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    let live = true;
    setHtml(null);
    load(doc).then(
      (h) => {
        if (!live) return;
        setHtml(h);
        // Another page opens at its top.
        if (prose.current) prose.current.scrollTop = 0;
      },
      // A page that cannot be read here opens as a page.
      () => live && window.location.assign(doc),
    );
    return () => {
      live = false;
    };
  }, [doc]);

  return createPortal(
    <dialog ref={box} className="modal-back docback" aria-labelledby={id}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal docpage" data-testid={`doc-${doc.replace(".html", "")}`}>
        <div className="dochead">
          <h2 id={id}>{doc === "terms.html" ? "Terms of use" : "Privacy"}</h2>
          <button type="button" className="close" aria-label="Close" data-testid="doc-close" onClick={onClose}>
            <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 1L7 7M7 1L1 7" /></svg>
          </button>
        </div>
        {/* The page's own <main>, from this site. Its heading is the
            dialog's, so the page's is hidden. A link to the other page
            shows that page here. Any other link opens in a new tab, so the
            app stays open. */}
        <div
          ref={prose}
          className="prose"
          aria-busy={html === null}
          dangerouslySetInnerHTML={{ __html: html ?? "" }}
          onClick={(e) => {
            const a = (e.target as Element).closest("a");
            if (!a || !plain(e)) return;
            const href = a.getAttribute("href") ?? "";
            e.preventDefault();
            if (href === "terms.html" || href === "privacy.html") setDoc(href);
            else window.open(a.href, "_blank", "noopener,noreferrer");
          }}
        />
      </div>
    </dialog>,
    document.body,
  );
}
