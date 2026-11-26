import { buildLifecycle, type Op, type State } from "./build-lifecycle";
import { explore } from "./checker";
import { FEATURES } from "./features";

/** What a step is called on an arrow of the diagram, from the point of view of one build. */
function label(actor: string, op: Op, build: number): string {
  if (op.type === "finalize") return op.build === build ? "CI: finalize" : "CI: finalize a newer build";
  if (op.type === "review") {
    return `Reviewer: ${op.verdict === null ? "undo" : op.verdict === "accepted" ? "accept" : "reject"}`;
  }
  if (op.type === "compare") return `Workflow: finish (${op.outcome})`;
  return `${actor}: ${op.type}`;
}

type Transition = { from: string; to: string; by: string };

function transitionsOf(defaultBranch: boolean): Transition[] {
  const model = buildLifecycle({ granularity: "operation", defaultBranch });
  const seen: Transition[] = [];
  const visit = (state: State) => {
    for (const step of model.steps(state)) {
      step.next.builds.forEach((after, i) => {
        const before = state.builds[i];
        if (!before || before.status === after.status) return;
        // The comparison decides what finishing will find; show it on the arrow that finishes.
        const by = label(step.actor, step.op as Op, i)
          .replace(
            "Workflow: finish",
            after.outcome === "none" ? "Workflow: finish" : `Workflow: finish, ${after.outcome}`,
          )
          .replace("Workflow: fail", after.gaveUp ? "Workflow: give up" : "Workflow: fail");
        seen.push({ from: before.status, to: after.status, by });
      });
    }
  };
  for (const state of explore(model).states) visit(state);
  return seen;
}

/** Every way the status of a single build can change, read off the explored state maps. */
export function statusTransitions(): Transition[] {
  const key = (edge: Transition) => JSON.stringify(edge);
  const branch = new Map(transitionsOf(false).map((edge) => [key(edge), edge]));
  const onDefault = transitionsOf(true)
    .filter((edge) => !branch.has(key(edge)))
    .map((edge) => ({ ...edge, by: `${edge.by} on the default branch` }));
  const all = new Map([...branch.values(), ...onDefault].map((edge) => [key(edge), edge]));
  return [...all.values()].sort((a, b) => key(a).localeCompare(key(b)));
}

function mermaid(): string {
  const name = (status: string) => (status === "none" ? "[*]" : status);
  const arrows = new Map<string, string[]>();
  for (const { from, to, by } of statusTransitions()) {
    const key = `${name(from)} --> ${name(to)}`;
    arrows.set(key, [...(arrows.get(key) ?? []), by]);
  }
  const lines = [...arrows].map(([arrow, by]) => `  ${arrow}: ${by.join(" / ")}`);
  return ["stateDiagram-v2", ...lines].join("\n");
}

function accessText(access: (typeof FEATURES)[number]["access"]): string {
  if (access === "public") return "anyone";
  if (access === "link") return "whoever has the build's Storybook link";
  return access.join(", ");
}

/** A Markdown table with every column padded to its widest cell, the way the formatter writes it. */
function table(header: string[], rows: string[][]): string {
  const all = [header, ...rows];
  const widths = header.map((_, i) => Math.max(3, ...all.map((r) => (r[i] ?? "").length)));
  const line = (cells: string[]) => `| ${cells.map((c, i) => c.padEnd(widths[i] ?? 0)).join(" | ")} |`;
  return [line(header), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

/** docs/state-map.md: generated, so that the picture cannot drift from what is checked. */
export function stateMapDocument(): string {
  const model = buildLifecycle();
  const rows = FEATURES.map((f) => [f.who, f.what, `\`${f.route}\``, accessText(f.access)]);
  return `# State map and feature map

Generated from \`spec/\` by \`pnpm test\`. Do not edit: change \`spec/build-lifecycle.ts\` or
\`spec/features.ts\` and run \`pnpm test -u\`.

## The life of a build

Every way the status of one build can change, and who causes it.

\`\`\`mermaid
${mermaid()}
\`\`\`

The model behind this picture (\`spec/build-lifecycle.ts\`) is checked in every order in which CI,
the capture workflow and reviewers can act on the builds of a branch. In each reachable state:

${Object.keys(model.invariants)
  .map((invariant) => `- ${invariant}`)
  .join("\n")}

and from every state, every build can still reach a final status.

\`test/state-map.test.ts\` replays every transition of the model against the real Worker.

## Who can do what

Every route of the Worker. \`test/features.test.ts\` checks that no route is missing here and that
each one turns away every caller not named for it.

${table(["Who", "What", "Route", "Lets in"], rows)}
`;
}
