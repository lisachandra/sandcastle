/** A clean agent exit omitted the marker; not a provider or timeout failure. */
export class MissingCompletionMarkerError extends Error {
	public override name = "MissingCompletionMarkerError";

	constructor(name: string, message = `${name} finished without a completion marker.`) {
		super(message);
	}
}
