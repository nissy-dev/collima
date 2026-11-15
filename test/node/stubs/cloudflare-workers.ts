/** Stand-in for the runtime's base class: keeps `ctx` and `env` like the real one does. */
export class WorkflowEntrypoint<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env,
  ) {}
}
