export type StatusGraph<TStatus extends string> = Readonly<
  Record<TStatus, readonly TStatus[]>
>;

export class InvalidRunTransitionError extends Error {
  readonly code = "INVALID_RUN_TRANSITION";

  constructor(from: string, to: string) {
    super(`Run status transition ${from} -> ${to} is not allowed.`);
    this.name = "InvalidRunTransitionError";
  }
}
