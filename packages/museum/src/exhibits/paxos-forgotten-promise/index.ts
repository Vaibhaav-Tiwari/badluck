import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { node as broken } from "./broken.ts";
import { node as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const paxosForgottenPromise: Exhibit = {
  slug: "paxos-forgotten-promise",
  title: "The forgotten promise",
  room: "Agreement",
  year: 2001,
  difficulty: "hard",
  summary:
    "An acceptor restarts, forgets one number, and three servers agree on two different " +
    "values.",
  story: [
    "In Paxos, servers agree on one value although several of them may propose at the same " +
      "time. Proposals have numbers. Before making one, a proposer asks a majority of acceptors " +
      "for a promise: do not accept anything with a lower number any more. In return they tell " +
      "it what they have accepted so far. If there was something, the proposer must propose " +
      "that value instead of its own.",
    "The promise closes the door behind older proposals. Whatever the proposer has been told " +
      "stays true, because nothing older can be accepted later without its noticing.",
    "The broken version keeps the promise in memory only. An acceptor promises to ignore " +
      "everything below 5, restarts, and remembers nothing. The accept request for proposal 3 " +
      "is still on its way. It arrives, the acceptor accepts it, and with that proposal 3 has a " +
      "majority. Its value is chosen. Proposal 5 knows nothing about this, since the acceptor " +
      "had said that it had accepted nothing. It is accepted by a majority too, with another " +
      "value. Two clients have now been given different answers to a question that was supposed " +
      "to have one.",
    "Lamport is explicit about this: an acceptor must remember its promise even if it fails " +
      "and restarts, and records its response in stable storage before sending it. The fix is " +
      "that one write.",
  ],
  lookAt: [
    "a prepares proposal 3 and has promises from a and b.",
    "c prepares proposal 5. b promises, and reports truthfully that it has accepted nothing.",
    "b restarts. Its `promised` is back to 0.",
    "The accept request for proposal 3 reaches b. It should be refused, and is not.",
    "Then proposal 5 is accepted by b and c, and bob learns another value than alice.",
  ],
  sources: [
    {
      title: "Leslie Lamport: Paxos Made Simple, 2001",
      url: "https://lamport.azurewebsites.net/pubs/paxos-simple.pdf",
      note:
        "Section 2.2: an acceptor must remember the highest-numbered prepare request it " +
        'has answered "even if it fails and then restarts". Section 2.5: it "records its ' +
        'intended response in stable storage before actually sending the response".',
    },
  ],
  simplifications: [
    "Agreement on a single value. Every server is both proposer and acceptor, and the " +
      "proposer tells its clients the result, so there are no separate learners.",
    "No distinguished proposer. Proposers wait a random time before they try again.",
    "The source describes the rule, not a product that broke it.",
  ],
  code: code["paxos-forgotten-promise"],
  program: "node",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "clients never learn different values" },
  budget: { broken: 1500, fixed: 5000 },
  odds: { failures: 16, runs: 20000 },
};
