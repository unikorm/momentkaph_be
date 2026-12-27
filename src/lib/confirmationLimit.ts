// The confirmation mail goes to an address the submitter typed, so nobody has
// proved they own it. These limits stop the form from being used to flood a
// stranger's inbox or burn the Resend quota and our sender reputation. They
// never affect the notification to the site owner.
const HOUR_MS = 60 * 60 * 1000;
const RECIPIENT_COOLDOWN_MS = 24 * HOUR_MS;
const MAX_PER_HOUR = 20;

// Recipient -> time of the last confirmation. In memory only: a restart resets
// it. MAX_PER_HOUR and the cooldown together keep it under 500 entries.
const lastSent = new Map<string, number>();

/** Reserves a confirmation for this recipient. False means: don't send one. */
export function reserveConfirmation(recipient: string, now: number = Date.now()): boolean {
  let sentThisHour = 0;
  for (const [address, sentAt] of lastSent) {
    if (now - sentAt >= RECIPIENT_COOLDOWN_MS) lastSent.delete(address);
    else if (now - sentAt < HOUR_MS) sentThisHour++;
  }

  if (lastSent.has(recipient) || sentThisHour >= MAX_PER_HOUR) return false;
  lastSent.set(recipient, now);
  return true;
}
