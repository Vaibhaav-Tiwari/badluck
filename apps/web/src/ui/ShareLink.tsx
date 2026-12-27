import { useEffect, useRef, useState } from "preact/hooks";
import { encodeShare, type Shared } from "../model/share.ts";

/** Makes a link that carries the plan, and the code if it was edited, in its fragment. */
export function ShareLink({ shared }: { shared: Shared }) {
  const [link, setLink] = useState<{ url: string; copied: boolean } | { error: string } | null>(
    null,
  );
  const field = useRef<HTMLInputElement>(null);
  const content = JSON.stringify(shared);
  useEffect(() => setLink(null), [content]);

  const make = async () => {
    try {
      const url = new URL(location.href);
      url.hash = `/share/${await encodeShare(shared)}`;
      // Without https there is no clipboard, and a browser may refuse. The link is shown anyway.
      const copy = async () => navigator.clipboard.writeText(url.href);
      const copied = await copy().then(
        () => true,
        () => false,
      );
      setLink({ url: url.href, copied });
      if (!copied) queueMicrotask(() => field.current?.select());
    } catch (error) {
      setLink({ error: (error as Error).message });
    }
  };
  const edited = Object.keys(shared.files).length > 0;
  return (
    <div class="share">
      <button type="button" onClick={make}>
        Copy a link to this {edited ? "code and plan" : "run"}
      </button>
      <p role="status">
        {link === null ? (
          <span class="note">Everything is in the link itself. Nothing is uploaded.</span>
        ) : "error" in link ? (
          `No link: ${link.error}.`
        ) : (
          <>
            <span>{link.copied ? "Copied." : "Copy it from here:"} </span>
            <input ref={field} readOnly value={link.url} aria-label="Link to this run" />
          </>
        )}
      </p>
    </div>
  );
}
