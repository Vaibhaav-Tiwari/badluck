import type { Env } from "badluck";
import type { Message, State } from "./scenario.ts";

/** Keeps settings in a file. Overwriting it in place could leave half a file, so replace it. */
export async function settings(env: Env<Message, State>) {
  env.observe({ file: await env.disk.read("settings") });

  async function replace(contents: string) {
    await env.disk.write("settings.new", contents);
    // The new contents must be on the disk before the name points to them.
    await env.disk.fsync("settings.new");
    await env.disk.rename("settings.new", "settings");
    // The rename itself is a change to the directory, which has to reach the disk too.
    await env.disk.syncDir();
  }

  let queue = Promise.resolve(); // one at a time, because they share the temporary file
  env.onMessage((from, msg) => {
    if (msg.type !== "save") return;
    queue = queue.then(async () => {
      const contents = JSON.stringify({ theme: msg.theme });
      await replace(contents);
      env.observe({ file: contents });
      env.send(from, { type: "saved" });
    });
  });
}
