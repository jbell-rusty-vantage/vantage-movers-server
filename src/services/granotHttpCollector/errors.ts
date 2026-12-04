/** A claimed run timed out and Mongo could not confirm the recovery handoff. */
export class GranotTimeoutRecoveryError extends Error {}

export class GranotRunConflict extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GranotRunConflict";
  }
}
