import { code } from "../../code.generated.ts";
import type { Exhibit } from "../../exhibit.ts";
import { system as broken } from "./broken.ts";
import { system as fixed } from "./fixed.ts";
import { plan } from "./plan.ts";
import { scenario } from "./scenario.ts";

export const truncateToHighWatermark: Exhibit = {
  slug: "truncate-to-high-watermark",
  title: "Truncated too far",
  room: "Replication",
  year: 2016,
  difficulty: "hard",
  summary: "Both brokers had the message. Then one restarted, and threw its copy away to be safe.",
  story: [
    "Two brokers keep copies of one log. The leader acknowledges a message once both have it. " +
      "The point up to which it knows this is called the high watermark. The follower learns it " +
      "from the leader, one round of messages later than the leader itself.",
    "When a follower restarts, the end of its log is suspect, because it may contain messages " +
      "the leader never confirmed. Kafka used to cut it back to the high watermark the follower " +
      "had on record, and fetch the rest again. But that record is a little behind, so an " +
      "acknowledged message may be cut off. Usually the follower gets it right back. If the " +
      "leader fails at that very moment, the follower becomes the leader, and the message is " +
      "lost for good.",
    "Kafka Improvement Proposal 101 replaced the high watermark for this purpose. Every " +
      "message carries the epoch of the leader that added it. A follower asks the leader where " +
      "that epoch ends in its log, and cuts off only what the leader does not have. A later " +
      "proposal, KIP-279, closed a gap that remained. The fixed version has both.",
    "The mistake is instructive: the high watermark is right about what has been committed, " +
      'and says nothing about what has not. The broken version treats "I do not know that this ' +
      'is committed" as if it meant "this is not committed".',
  ],
  lookAt: [
    "broker2 copies m1. Its next fetch tells broker1, which acknowledges m1 to alice.",
    "broker2 restarts before it has heard about the new high watermark, and cuts its log to " +
      "nothing.",
    "broker1 fails before broker2 could fetch m1 again.",
    "The controller makes broker2 the leader. Nobody will ever see m1 again.",
  ],
  sources: [
    {
      title:
        "KIP-101: Alter Replication Protocol to use Leader Epoch rather than High " +
        "Watermark for Truncation",
      url: "https://cwiki.apache.org/confluence/display/KAFKA/KIP-101+-+Alter+Replication+Protocol+to+use+Leader+Epoch+rather+than+High+Watermark+for+Truncation",
      note:
        'This exhibit is scenario 1, "High Watermark Truncation followed by Immediate ' +
        'Leader Election", and its solution.',
    },
    {
      title: "KAFKA-1211",
      url: "https://issues.apache.org/jira/browse/KAFKA-1211",
      note: "The issue behind the proposal, opened in 2014 and resolved for version 0.11.0.0.",
    },
    {
      title:
        "KIP-279: Fix log divergence between leader and follower after fast leader fail " + "over",
      url: "https://cwiki.apache.org/confluence/display/KAFKA/KIP-279%3A+Fix+log+divergence+between+leader+and+follower+after+fast+leader+fail+over",
      note:
        "Quick changes of the leader could still leave the logs different after KIP-101. " +
        "The simulator found such a case in an earlier version of this exhibit.",
    },
  ],
  simplifications: [
    "A small model of the protocol, not the code of Kafka. One partition, two brokers, and " +
      "one process in the role of the controller.",
    "The set of in-sync replicas never shrinks: messages are acknowledged only when both " +
      "brokers have them, and wait while one is down.",
    "Processes crash, but machines do not. Kafka writes to the disk in the background and " +
      "relies on the other replicas for power failures.",
    "The high watermark is saved whenever it changes.",
  ],
  code: code["truncate-to-high-watermark"],
  program: "system",
  scenario,
  broken: scenario(broken),
  fixed: scenario(fixed),
  plan,
  violation: { kind: "invariant", name: "acknowledged messages are kept" },
  budget: { broken: 300, fixed: 2000 },
  odds: { failures: 32, runs: 20000 },
};
