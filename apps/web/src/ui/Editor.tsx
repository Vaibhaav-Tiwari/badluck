import { useEffect, useRef, useState } from "preact/hooks";

interface Props {
  /**
   * A different name means a different file, with an undo history of its own. The editor owns the
   * text after that: writing back what it reported would undo what was typed in the meantime.
   */
  name: string;
  /** The text to start with. */
  value: string;
  /** Show the difference to this text. */
  against: string | null;
  onChange: ((value: string) => void) | null;
  label: string;
}

type Module = typeof import("./codemirror.ts");

/** The code editor. It is large, so it is loaded when first shown, with plain text meanwhile. */
export function Editor({ name, value, against, onChange, label }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [module, setModule] = useState<Module | null>(null);
  const handle = useRef<ReturnType<Module["createEditor"]> | null>(null);
  const change = useRef(onChange);
  change.current = onChange;

  useEffect(() => {
    let wanted = true;
    import("./codemirror.ts").then(
      async (loaded) => {
        await loaded.fontReady;
        if (wanted) setModule(loaded);
      },
      () => {}, // The plain text stays.
    );
    return () => {
      wanted = false;
    };
  }, []);

  useEffect(() => {
    if (module === null) return;
    const editor = module.createEditor(host.current!, {
      value,
      against,
      label,
      onChange: change.current === null ? null : (text) => change.current?.(text),
    });
    handle.current = editor;
    return () => editor.destroy();
  }, [module, name, onChange === null, label]);

  useEffect(() => handle.current?.compare(against), [against]);

  return (
    <div class="editor" ref={host}>
      {module === null && <pre>{value}</pre>}
    </div>
  );
}
