/** A clean agent exit omitted the marker; not a provider or timeout failure. */
export class MissingCompletionMarkerError extends Error {
	public override name = "MissingCompletionMarkerError";

	constructor(name: string) {
		super(`${name} finished without a completion marker.`);
	}
}
