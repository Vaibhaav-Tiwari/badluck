import type { Trace } from "badluck";
import type { Clock } from "./clock.ts";

/** Something on its way. Times are seconds of film. */
export interface Flight {
  tag: string;
  from: string;
  to: string;
  start: number;
  /** When it reaches the receiver. */
  land: number;
  /** When the receiver takes it: later than `land` if the receiver is frozen. */
  taken: number;
  /** Somebody freezes while it is in the air. */
  hangs: boolean;
  /** It takes something from the page. */
  fatal: boolean;
  /** How many requests its receiver still has to do when it arrives. */
  behind: number;
  items: string[];
  item: string;
  owner: string;
  lease: number;
}

export interface Job {
  worker: string;
  item: string;
  owner: string;
  got: number;
  copied: number;
  copy: string[];
  written: number;
}

export interface Lease {
  n: number;
  holder: string;
  start: number;
  taken: number;
  /** When its time is up. */
  ends: number;
  returned: number;
}

export interface Freeze {
  node: string;
  start: number;
  end: number;
}

export interface Page {
  at: number;
  items: string[];
  lost: string[];
}

/** A run laid out in film time, with everything the stage and the score need to know. */
export interface Take {
  trace: Trace;
  clock: Clock;
  flights: Flight[];
  jobs: Job[];
  leases: Lease[];
  freezes: Freeze[];
  pages: Page[];
  asks: { client: string; item: string; at: number }[];
  /** Who added what. */
  owners: Map<string, string>;
  start: number;
  end: number;
}

const LEASE = 100;
const never = Number.POSITIVE_INFINITY;
const lane = (address: string) => address.split("/")[0]!;

type Message = { item?: string; items?: string[]; lease?: number; job?: number };

export function shoot(trace: Trace, clock: Clock): Take {
  const at = (t: number) => clock.film(t);
  const taken = new Map<string, number>();
  const freezes: Freeze[] = [];
  const asks: Take["asks"] = [];
  const owners = new Map<string, string>();
  for (const event of trace.events) {
    if (event.kind === "deliver") taken.set(event.key, at(event.t));
    if (event.kind === "pause") freezes.push({ node: event.node!, start: at(event.t), end: never });
    if (event.kind === "resume") {
      const open = freezes.find(({ node, end }) => node === event.node && end === never);
      if (open !== undefined) open.end = at(event.t);
    }
    if (event.kind === "invoke") {
      const { item } = event.input as { item: string };
      asks.push({ client: event.node!, item, at: at(event.t) });
      owners.set(item, event.node!);
    }
  }

  const flights: Flight[] = [];
  const leases: Lease[] = [];
  const jobs: Job[] = [];
  const pages: Page[] = [{ at: -1000, items: [], lost: [] }];
  const jobOf = (worker: string, n: number | undefined) =>
    jobs.filter((job) => job.worker === worker)[(n ?? 0) - 1];

  for (const event of trace.events) {
    if (event.kind !== "send" || event.latency === null) continue;
    const msg = event.msg as Message;
    const { latency } = event;
    const [from, to] = [lane(event.from), lane(event.to)];
    const flight: Flight = {
      tag: event.tag,
      from,
      to,
      start: at(event.t),
      land: at(event.t + latency),
      taken: taken.get(event.key) ?? never,
      hangs: freezes.some(({ start }) => start > at(event.t) && start < at(event.t + latency)),
      fatal: false,
      behind: 0,
      items: msg.items ?? [],
      item: msg.item ?? "",
      owner: owners.get(msg.item ?? "") ?? "",
      lease: msg.lease ?? 0,
    };
    flights.push(flight);
    if (event.tag === "granted") {
      leases.push({
        n: flight.lease,
        holder: to,
        start: flight.start,
        taken: flight.taken,
        ends: at(event.t + LEASE),
        returned: never,
      });
    }
    if (event.tag === "release") {
      const lease = leases.find(({ n }) => n === flight.lease);
      if (lease !== undefined) lease.returned = flight.start;
    }
  }
  // Workers number their jobs in the order in which requests arrive.
  for (const flight of flights.filter(({ tag }) => tag === "add").sort(byTaken)) {
    const { to: worker, item, owner, taken: got } = flight;
    jobs.push({ worker, item, owner, got, copied: never, copy: [], written: never });
  }
  for (const event of trace.events) {
    if (event.kind !== "send") continue;
    const msg = event.msg as Message;
    if (event.tag === "contents") {
      const job = jobOf(lane(event.to), msg.job);
      if (job !== undefined) {
        job.copied = taken.get(event.key) ?? never;
        job.copy = msg.items ?? [];
      }
    }
    if (event.tag === "write") {
      const job = jobOf(lane(event.from), msg.job);
      if (job !== undefined) job.written = at(event.t);
      const landed = taken.get(event.key);
      if (landed === undefined) continue;
      const items = msg.items ?? [];
      const lost = pages.at(-1)!.items.filter((item) => !items.includes(item));
      pages.push({ at: landed, items, lost });
    }
  }
  for (const flight of flights) {
    flight.fatal =
      flight.tag === "write" && pages.some((x) => x.at === flight.taken && x.lost.length > 0);
    if (flight.tag !== "add") continue;
    flight.behind = jobs.filter(
      (job) => job.worker === flight.to && job.got < flight.taken && job.written > flight.land,
    ).length;
  }
  const { events } = trace;
  return {
    trace,
    clock,
    flights,
    jobs,
    leases,
    freezes,
    pages,
    asks,
    owners,
    start: at(0),
    end: at(events[events.length - 1]!.t),
  };
}

const byTaken = (a: Flight, b: Flight) => a.taken - b.taken;
