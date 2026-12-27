import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { system as broken } from "./broken.ts";
import { system as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const twoPhaseCommitAbort: Exhibit = {
  slug: "two-phase-commit-abort",
  title: "A promise is a promise",
  room: "Agreement",
  year: 1978,
  difficulty: "medium",
  summary:
    "The payment went through, the item was never reserved, and both databases followed a " +
    "timeout.",
  story: [
    "An order takes money in one database and an item from the stock in another. Either both " +
      "must happen or neither. In two-phase commit, a coordinator first asks both databases " +
      "whether they can do it. If both vote yes, it writes its decision to its log and tells " +
      "them to go ahead.",
    "Between its vote and the decision, a database is in doubt. It keeps its locks and waits, " +
      "and other orders have to wait as well. If the network fails right now, this may take " +
      "long. It is tempting to give up after a while, undo everything and move on. The broken " +
      "version does so.",
    "But the vote was a promise. The coordinator has counted it and may have decided already. " +
      "Then the other database takes the money, while this one has forgotten the item.",
    "Jim Gray wrote the rule down in 1978: before it has voted, a participant may abort on " +
      "its own. Once it has agreed, it must be willing to accept either outcome. The fixed " +
      "version keeps waiting and asks the coordinator again and again. It is safe, and it is " +
      "stuck for as long as the coordinator cannot be reached. That is the price of two-phase " +
      "commit, and no timeout can remove it.",
  ],
  lookAt: [
    "payment and stock both vote yes. From here on they are in doubt.",
    "The network between coordinator and stock fails just before the decision goes out.",
    'payment hears "committed" and takes the money.',
    "stock loses its patience after 50 ms and aborts.",
  ],
  sources: [
    {
      title: "Jim Gray: Notes on Data Base Operating Systems, 1978",
      url: "https://jimgray.azurewebsites.net/papers/dbos.pdf",
      note:
        "Section 5.8.3.3 gives the protocol and its recovery. Section 5.8.4.2 has the " +
        'rule: "Once a resource manager agrees to phase 1 commit, that resource manager ' +
        'must be willing to accept either abort or commit from recovery manager."',
    },
  ],
  simplifications: [
    "The coordinator does not repeat its decision until everyone has confirmed it, as in " +
      "Gray's version. Participants in doubt ask for it instead, as his participants do after a " +
      "restart.",
    "A database handles one order at a time, and refuses others in the meantime.",
    "The source describes the rule, not a product that broke it.",
  ],
  code: code["two-phase-commit-abort"],
  program: "system",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "every order happens completely or not at all" },
  budget: { broken: 100, fixed: 5000 },
  odds: { failures: 1214, runs: 20000 },
};
