import { exhibits } from "@badluck/museum";
import { useEffect, useRef, useState } from "preact/hooks";
import { type CaseFile, LIMITS, parseCase } from "../model/parse.ts";
import { decodeShare, type Shared } from "../model/share.ts";
import { setTheme, storedTheme, type Theme } from "./hooks.ts";
import { Playground } from "./Playground.tsx";
import { CasePage, ExhibitPage, Home, opening } from "./pages.tsx";

type Opened = { file: CaseFile; name: string };

/** The part after `#`. Everything is there, so the site needs no server and no particular path. */
function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/");
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const update = () => setRoute(read());
    addEventListener("hashchange", update);
    return () => removeEventListener("hashchange", update);
  }, []);
  return route;
}

export function App() {
  const route = useRoute();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [page, argument = ""] = route;
  const path = route.join("/");

  const open = async (file: File | undefined) => {
    if (file === undefined) return;
    try {
      if (file.size > LIMITS.file) throw new Error("it is too large");
      const parsed = parseCase(await file.text());
      setOpened({ file: parsed, name: file.name });
      setProblem(null);
      location.hash = "#/case";
    } catch (error) {
      setProblem(`${file.name} could not be opened: ${(error as Error).message}.`);
    }
  };

  useEffect(() => {
    const hasFile = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const over = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFile(e)) return;
      e.preventDefault();
      setDragging(false);
      open(e.dataTransfer?.files[0]);
    };
    addEventListener("dragover", over);
    addEventListener("dragleave", leave);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("dragleave", leave);
      removeEventListener("drop", drop);
    };
  }, []);

  // A new page starts at its top, and tells screen readers where it begins.
  const first = useRef(true);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = page === "use" ? "use" : page === "museum" && argument === "" ? "museum" : null;
    if (section !== null) {
      document.getElementById(section)?.scrollIntoView();
    } else if (!first.current) {
      scrollTo(0, 0);
      main.current?.focus({ preventScroll: true });
    }
    first.current = false;
    const heading = main.current?.querySelector("h1")?.textContent;
    document.title = page === "" || !heading ? "badluck" : `${heading}, badluck`;
  }, [path, opened]);

  return (
    <>
      <button type="button" class="skip" onClick={() => main.current?.focus()}>
        Skip to the content
      </button>
      <header class="stock top" data-room={roomOf(page!, argument)}>
        <a class="wordmark" href="#/">
          <svg viewBox="0 0 34 20" aria-hidden="true">
            <path d="M0 10h9M25 10h9" />
            <path class="alarm" d="M12 5l10 10M22 5l-10 10" />
          </svg>
          badluck
        </a>
        <nav aria-label="Site">
          <a href="#/museum">Museum</a>
          <a href={`#/playground/${exhibits[0]!.slug}`}>Playground</a>
          <a href="#/use">Your code</a>
          <button type="button" class="link" onClick={() => picker.current?.click()}>
            Open a case
          </button>
          <input
            ref={picker}
            type="file"
            accept=".json,application/json"
            class="sr"
            tabIndex={-1}
            aria-label="Case file"
            onChange={(e) => {
              open(e.currentTarget.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
          <ThemePicker />
        </nav>
      </header>
      {problem !== null && (
        <p class="problem page-problem" role="alert">
          {problem}{" "}
          <button type="button" class="link" onClick={() => setProblem(null)}>
            Dismiss
          </button>
        </p>
      )}
      <main ref={main} tabIndex={-1} id="main">
        <Page page={page!} argument={argument} opened={opened} />
      </main>
      <footer>
        <p>
          badluck is free software under the MIT licence. This site keeps no statistics and loads
          nothing from elsewhere. It owes much to FoundationDB, TigerBeetle, Antithesis, and to the
          earlier projects chronos, determined and oddity. <a href="fonts-licence.txt">Fonts</a> are
          under the SIL Open Font License.
        </p>
      </footer>
      {dragging && <div class="drop">Drop a case file to open it. It stays on this computer.</div>}
    </>
  );
}

/** The museum room whose paper the top of a page is on, if any. */
function roomOf(page: string, argument: string): string | undefined {
  if (page === "museum" && argument !== "") {
    return exhibits.find((e) => e.slug === argument)?.room;
  }
  return ["", "museum", "use"].includes(page) ? opening.room : undefined;
}

function Page({
  page,
  argument,
  opened,
}: {
  page: string;
  argument: string;
  opened: Opened | null;
}) {
  const exhibit = exhibits.find((e) => e.slug === argument);
  if (page === "" || page === "use" || (page === "museum" && argument === "")) return <Home />;
  if (page === "museum" && exhibit !== undefined) {
    return <ExhibitPage key={argument} exhibit={exhibit} />;
  }
  if (page === "playground" && exhibit !== undefined) {
    return <Playground key={argument} exhibit={exhibit} shared={null} />;
  }
  if (page === "share") return <SharedPage key={argument} link={argument} />;
  if (page === "case" && opened !== null) {
    return <CasePage key={opened.name} file={opened.file} name={opened.name} />;
  }
  if (page === "case") {
    return (
      <Message title="No case is open">
        Drop a case file from the command line anywhere on this page, or use “Open a case” above.
      </Message>
    );
  }
  return (
    <Message title="There is nothing here">
      The address may be mistyped. <a href="#/">Start from the beginning</a>
    </Message>
  );
}

function Message({ title, children }: { title: string; children: preact.ComponentChildren }) {
  return (
    <article class="message">
      <h1>{title}</h1>
      <p>{children}</p>
    </article>
  );
}

function SharedPage({ link }: { link: string }) {
  const [shared, setShared] = useState<Shared | { error: string } | null>(null);
  useEffect(() => {
    decodeShare(link).then(setShared, (error: Error) => setShared({ error: error.message }));
  }, [link]);
  if (shared === null) return <p class="loading">Unpacking the link…</p>;
  if ("error" in shared) {
    return <Message title="This link does not work">Reason: {shared.error}.</Message>;
  }
  const exhibit = exhibits.find((e) => e.slug === shared.exhibit);
  if (exhibit === undefined) {
    return (
      <Message title="This link does not work">
        It is about “{shared.exhibit}”, which this museum does not have.
      </Message>
    );
  }
  return <Playground exhibit={exhibit} shared={shared} />;
}

const NEXT: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };
const NAMES: Record<Theme, string> = { system: "as the system", light: "light", dark: "dark" };

function ThemePicker() {
  const [theme, set] = useState(storedTheme);
  return (
    <button
      type="button"
      class="icon"
      aria-label={`Appearance: ${NAMES[theme]}. Change it`}
      title={`Appearance: ${NAMES[theme]}`}
      onClick={() => {
        set(NEXT[theme]);
        setTheme(NEXT[theme]);
      }}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="7" />
        {theme !== "light" && <path d="M10 3v14M12.5 4v12M15 5.500v9" />}
        {theme === "dark" && <path d="M7.500 4v12M5 5.500v9" />}
      </svg>
    </button>
  );
}
