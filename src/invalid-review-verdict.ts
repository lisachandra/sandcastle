import { MissingCompletionMarkerError } from "./missing-completion-marker.js";

/**
 * A review marker exists but does not hold exactly `APPROVED` or `BLOCKED`.
 *
 * A subclass of {@link MissingCompletionMarkerError} on purpose: an unreadable verdict is the same
 * protocol failure as an absent marker, so it takes the same bounded same-session reminder rather
 * than being accepted or retried from scratch.
 */
export class InvalidReviewVerdictError extends MissingCompletionMarkerError {
	public override name = "InvalidReviewVerdictError";

	constructor(name: string) {
		super(name, `${name} wrote a review marker that is not exactly APPROVED or BLOCKED.`);
	}
}
