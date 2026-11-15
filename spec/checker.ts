/** `actor` does `action`; `op` is the same step as data, for replaying it against the real system. */
export interface Step<S> {
  actor: string;
  action: string;
  op?: unknown;
  next: S;
}

/** States must be plain JSON values. */
export interface Model<S> {
  name: string;
  initial: S;
  steps(state: S): Step<S>[];
  invariants: Record<string, (state: S) => boolean>;
}

export interface Edge {
  from: number;
  to: number;
  actor: string;
  action: string;
}

export interface Violation<S> {
  invariant: string;
  trace: Step<S>[];
}

export interface Exploration<S> {
  states: S[];
  edges: Edge[];
  violation: Violation<S> | null;
}

function canonicalKey(state: unknown): string {
  return JSON.stringify(state, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

function traceTo<S>(index: number, cameFrom: Map<number, { from: number; step: Step<S> }>): Step<S>[] {
  const trace: Step<S>[] = [];
  for (let at = cameFrom.get(index); at; at = cameFrom.get(at.from)) trace.unshift(at.step);
  return trace;
}

/** Visits every reachable state breadth first; stops at the first violation, with a shortest trace. */
export function explore<S>(model: Model<S>, options: { maxStates?: number } = {}): Exploration<S> {
  const maxStates = options.maxStates ?? 200_000;
  const states: S[] = [model.initial];
  const index = new Map<string, number>([[canonicalKey(model.initial), 0]]);
  const cameFrom = new Map<number, { from: number; step: Step<S> }>();
  const edges: Edge[] = [];

  const broken = (state: S) =>
    Object.entries(model.invariants).find(([, holds]) => !holds(state))?.[0] ?? null;

  const arrive = (from: number, step: Step<S>): { to: number; invariant: string | null } => {
    const key = canonicalKey(step.next);
    const known = index.get(key);
    if (known !== undefined) return { to: known, invariant: null };
    const to = states.length;
    if (to >= maxStates) throw new Error(`${model.name} has more than ${maxStates} states`);
    states.push(step.next);
    index.set(key, to);
    cameFrom.set(to, { from, step });
    return { to, invariant: broken(step.next) };
  };

  const first = broken(model.initial);
  if (first) return { states, edges, violation: { invariant: first, trace: [] } };

  for (let from = 0; from < states.length; from++) {
    for (const step of model.steps(states[from] as S)) {
      const { to, invariant } = arrive(from, step);
      edges.push({ from, to, actor: step.actor, action: step.action });
      if (invariant) return { states, edges, violation: { invariant, trace: traceTo(to, cameFrom) } };
    }
  }
  return { states, edges, violation: null };
}

/** The states from which `goal` can never be reached: where the system gets stuck for good. */
export function cannotReach<S>(exploration: Exploration<S>, goal: (state: S) => boolean): S[] {
  const incoming = new Map<number, number[]>();
  for (const { from, to } of exploration.edges) {
    incoming.set(to, [...(incoming.get(to) ?? []), from]);
  }
  const queue = exploration.states.flatMap((state, i) => (goal(state) ? [i] : []));
  const reaches = new Set(queue);
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    const sources = (incoming.get(at) ?? []).filter((from) => !reaches.has(from));
    for (const from of sources) reaches.add(from);
    queue.push(...sources);
  }
  return exploration.states.filter((_state, i) => !reaches.has(i));
}

function edgesFrom(edges: Edge[]): Map<number, Edge[]> {
  const outgoing = new Map<number, Edge[]>();
  for (const edge of edges) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  return outgoing;
}

function shortestWayIn(outgoing: Map<number, Edge[]>): Map<number, Edge> {
  const into = new Map<number, Edge>();
  const order = [0];
  for (const at of order) {
    const fresh = (outgoing.get(at) ?? []).filter((edge) => edge.to !== 0 && !into.has(edge.to));
    for (const edge of fresh) {
      if (into.has(edge.to)) continue;
      into.set(edge.to, edge);
      order.push(edge.to);
    }
  }
  return into;
}

/** Traces from the initial state that together take every edge at least once. */
export function coveringTraces<S>(model: Model<S>, exploration: Exploration<S>): Step<S>[][] {
  const { states, edges } = exploration;
  const outgoing = edgesFrom(edges);
  const into = shortestWayIn(outgoing);
  const pathTo = (state: number): Edge[] => {
    const path: Edge[] = [];
    for (let edge = into.get(state); edge; edge = into.get(edge.from)) path.unshift(edge);
    return path;
  };
  const toStep = (edge: Edge): Step<S> => {
    const target = canonicalKey(states[edge.to]);
    const step = model
      .steps(states[edge.from] as S)
      .find((s) => s.actor === edge.actor && s.action === edge.action && canonicalKey(s.next) === target);
    if (!step) throw new Error(`${model.name} is not deterministic: ${edge.action} gave different states`);
    return step;
  };

  const covered = new Set<Edge>();
  const extendThroughUncovered = (path: Edge[]): Edge[] => {
    for (;;) {
      const at = (path.at(-1) as Edge).to;
      const next = (outgoing.get(at) ?? []).find((e) => !covered.has(e) && !path.includes(e));
      if (!next) return path;
      path.push(next);
    }
  };
  const traces: Step<S>[][] = [];
  const deepestFirst = [...edges].sort((a, b) => pathTo(b.from).length - pathTo(a.from).length);
  for (const edge of deepestFirst.filter((e) => !covered.has(e))) {
    if (covered.has(edge)) continue;
    const path = extendThroughUncovered([...pathTo(edge.from), edge]);
    for (const taken of path) covered.add(taken);
    traces.push(path.map(toStep));
  }
  return traces;
}
