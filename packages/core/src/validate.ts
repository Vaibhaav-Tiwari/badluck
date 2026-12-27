import { BadluckError } from "./errors.ts";
import { copyJson } from "./json.ts";
import type { AnyScenario, Fault, Plan } from "./types.ts";

const NAME = /^[\w.-]+$/;

/** Simulated ms at which a run ends. */
export function endOf(scenario: AnyScenario): number {
  return scenario.duration + (scenario.settle ?? (hasEventually(scenario) ? scenario.duration : 0));
}

function hasEventually(scenario: AnyScenario): boolean {
  return Object.keys(scenario.eventually ?? {}).length > 0;
}

type Need = (ok: boolean, message: string) => void;

// Listed with `satisfies`, so that forgetting a new property is a type error.
const PROPERTIES = Object.keys({
  name: 1,
  description: 1,
  nodes: 1,
  client: 1,
  workload: 1,
  faults: 1,
  duration: 1,
  settle: 1,
  network: 1,
  disk: 1,
  tag: 1,
  invariants: 1,
  eventually: 1,
  model: 1,
} satisfies Record<keyof AnyScenario, 1>);

/** The options of each kind of fault besides `max`. */
const BUDGETS = {
  crash: ["restartAfter", "disk"],
  pause: ["duration"],
  partition: ["duration", "oneWay"],
  clock: ["jump", "drift"],
  drop: [],
  delay: ["by"],
  duplicate: ["by"],
} satisfies Record<Fault["kind"], string[]>;
const REQUIRED = ["clock.jump", "delay.by"];

/**
 * Misspelled properties are refused. Ignoring them would mean less bad luck or fewer checks than
 * the author believes, and a clean search that says nothing.
 */
export function validateScenario(scenario: AnyScenario): void {
  const need = (ok: boolean, message: string) => {
    if (!ok) throw new BadluckError("invalid-scenario", `scenario "${scenario.name}": ${message}`);
  };
  const unknown = unknownKey(scenario, PROPERTIES);
  need(
    unknown === undefined,
    `unknown property "${unknown}"; it may have ${PROPERTIES.join(", ")}`,
  );
  need(typeof scenario.name === "string", "name must be a string");
  for (const key of ["client", "workload"] as const) {
    need(typeof scenario[key] === "function", `${key} must be a function`);
  }
  need(isObject(scenario.nodes), "nodes must be an object of functions");
  for (const key of ["nodes", "invariants", "eventually"] as const) {
    for (const [name, value] of Object.entries(scenario[key] ?? {})) {
      need(typeof value === "function", `${key}: "${name}" must be a function`);
    }
  }
  const { model } = scenario;
  const isModel = typeof model?.initial === "function" && typeof model.step === "function";
  need(model === undefined || isModel, "model needs the functions initial and step");
  checkBudget(scenario.faults, need);
  for (const node of Object.keys(scenario.nodes)) {
    need(NAME.test(node), `node name "${node}" may only use letters, digits, "_", "-" and "."`);
  }
  need(isTime(scenario.duration) && scenario.duration > 0, "duration must be a positive number");
  need(isTime(scenario.settle ?? 0), "settle must be a non-negative number");
  const { base, jitter, loss = 0, duplicate = 0 } = scenario.network ?? { base: 0, jitter: 0 };
  need(isTime(base) && isTime(jitter), "network.base and network.jitter must not be negative");
  need(isProbability(loss), "network.loss must be between 0 and 1");
  need(isProbability(duplicate), "network.duplicate must be between 0 and 1");
  const { op, sync } = scenario.disk ?? { op: 0, sync: 0 };
  need(isTime(op) && isTime(sync), "disk.op and disk.sync must not be negative");
}

function checkBudget(budget: AnyScenario["faults"], need: Need): void {
  need(isObject(budget), "faults must be an object, {} for none");
  const kinds = Object.keys(BUDGETS);
  const unknown = unknownKey(budget, ["window", ...kinds]);
  need(unknown === undefined, `faults: unknown kind "${unknown}"; there are ${kinds.join(", ")}`);
  need(
    budget.window === undefined || isRange(budget.window, 0),
    "faults.window must be [min, max] in ms",
  );
  for (const [kind, options] of Object.entries(BUDGETS)) {
    const limit = budget[kind as Fault["kind"]] as Record<string, unknown> | undefined;
    if (limit === undefined) continue;
    const where = `faults.${kind}`;
    need(
      isObject(limit) && Number.isInteger(limit.max) && (limit.max as number) >= 0,
      `${where} must be like { max: 2 }`,
    );
    const extra = unknownKey(limit, ["max", ...options]);
    need(extra === undefined, `${where}: unknown option "${extra}"`);
    for (const option of ["restartAfter", "duration", "by", "jump", "drift"]) {
      const value = limit[option];
      const name = `${kind}.${option}`;
      if (value === undefined && !REQUIRED.includes(name)) continue;
      if (value === null && option === "restartAfter") continue;
      const min = option === "jump" ? -1e12 : option === "drift" ? -0.999999 : 0;
      need(isRange(value, min), `faults.${name} must be [min, max]`);
    }
    const { disk } = limit;
    if (disk === undefined) continue;
    need(Array.isArray(disk) && disk.length > 0, `${where}.disk must be a list of modes`);
    for (const mode of disk as unknown[]) {
      need(isDiskMode(mode), `${where}.disk: "${mode}" is not a known mode`);
    }
  }
}

function unknownKey(value: object, known: readonly string[]): string | undefined {
  return Object.keys(value).find((key) => !known.includes(key));
}

/** Checks a plan, which may come from a file or a link, and returns a private copy of it. */
export function validatePlan(scenario: AnyScenario, input: Plan): Plan {
  let plan: Plan;
  try {
    plan = copyJson(input, "plan") as unknown as Plan;
  } catch (error) {
    throw new BadluckError("invalid-plan", (error as Error).message);
  }
  const need = (ok: boolean, message: string) => {
    if (!ok) throw new BadluckError("invalid-plan", `invalid plan: ${message}`);
  };
  need(isObject(plan), "not an object");
  need(plan.version === 1, `unsupported version ${plan.version}`);
  need(Number.isSafeInteger(plan.seed), "seed must be an integer");
  need(plan.jitter === "seeded" || plan.jitter === "calm", 'jitter must be "seeded" or "calm"');
  need(Array.isArray(plan.ops) && Array.isArray(plan.faults), "ops and faults must be arrays");

  const end = endOf(scenario);
  const opIds = new Set<string>();
  for (const op of plan.ops) {
    need(isObject(op) && typeof op.id === "string" && NAME.test(op.id), "op without a proper id");
    const where = `op "${op.id}"`;
    need(!opIds.has(op.id), `${where} appears twice`);
    opIds.add(op.id);
    need(typeof op.client === "string" && NAME.test(op.client), `${where} needs a client name`);
    need(!Object.hasOwn(scenario.nodes, op.client), `${where}: client "${op.client}" is a node`);
    need(isTime(op.at) && op.at <= end, `${where}: "at" must be between 0 and ${end}`);
    need(op.input !== undefined, `${where} has no input`);
  }

  const faultIds = new Set<string>();
  for (const fault of plan.faults) {
    need(isObject(fault) && typeof fault.id === "string", "fault without an id");
    const where = `fault "${fault.id}"`;
    need(!faultIds.has(fault.id), `${where} appears twice`);
    faultIds.add(fault.id);
    checkFault(scenario, fault, (ok, message) => need(ok, `${where}: ${message}`));
  }
  return plan;
}

function checkFault(
  scenario: AnyScenario,
  fault: Fault,
  need: (ok: boolean, message: string) => void,
): void {
  if ("at" in fault) need(isTime(fault.at), '"at" must be a non-negative number');
  if ("node" in fault) {
    need(Object.hasOwn(scenario.nodes, fault.node), `there is no node "${fault.node}"`);
  }
  if ("duration" in fault) need(isTime(fault.duration), '"duration" must be a non-negative number');
  switch (fault.kind) {
    case "crash":
      need(fault.at !== undefined && fault.node !== undefined, '"node" and "at" are required');
      need(
        fault.restartAfter === null || isTime(fault.restartAfter),
        '"restartAfter" must be null or a non-negative number',
      );
      need(isDiskMode(fault.disk), '"disk" is not a known mode');
      break;
    case "pause":
      need(isTime(fault.at) && isTime(fault.duration), '"at" and "duration" are required');
      need(fault.node !== undefined, '"node" is required');
      break;
    case "partition": {
      need(isTime(fault.at) && isTime(fault.duration), '"at" and "duration" are required');
      const { groups, oneWay } = fault;
      need((groups === undefined) !== (oneWay === undefined), 'give either "groups" or "oneWay"');
      if (groups !== undefined) {
        need(Array.isArray(groups) && groups.every(isNames), '"groups" must be lists of names');
      } else {
        need(isNames(oneWay?.from) && isNames(oneWay?.to), '"oneWay" needs "from" and "to" lists');
      }
      break;
    }
    case "clock":
      need(fault.at !== undefined && fault.node !== undefined, '"node" and "at" are required');
      need(Number.isFinite(fault.jump), '"jump" must be a number');
      need(
        fault.drift === undefined || (Number.isFinite(fault.drift) && fault.drift > -1),
        '"drift" must be greater than -1',
      );
      break;
    case "drop":
    case "delay":
    case "duplicate":
      need(typeof fault.message === "string", '"message" must be a message key');
      if (fault.kind === "delay") need(isTime(fault.by), '"by" must be a non-negative number');
      if (fault.kind === "duplicate") {
        need(fault.by === undefined || isTime(fault.by), '"by" must be a non-negative number');
      }
      break;
    default:
      need(false, `unknown kind "${(fault as { kind: unknown }).kind}"`);
  }
}

function isObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isTime(value: unknown): boolean {
  // Beyond this, microseconds would no longer be exact.
  return typeof value === "number" && value >= 0 && value <= 1e12;
}
function isRange(value: unknown, least: number): boolean {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [min, max] = value as unknown[];
  return Number.isFinite(min) && Number.isFinite(max) && least <= (min as number) && min! <= max!;
}
function isDiskMode(value: unknown): boolean {
  return value === "keep" || value === "lose-unsynced" || value === "torn";
}
function isProbability(value: number): boolean {
  return value >= 0 && value <= 1;
}
function isNames(value: unknown): boolean {
  return Array.isArray(value) && value.every((name) => typeof name === "string");
}
