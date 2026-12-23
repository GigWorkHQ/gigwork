export function canStartPayoutProcessing(paused: boolean): boolean {
  return !paused;
}

export function assertPayoutProcessingEnabled(paused: boolean): void {
  if (paused) throw new Error("Payout processing is paused by operator configuration.");
}
