// Phone notifications, everywhere but Android: not offered, so no card and no
// switches are drawn.
//
// iPhone needs an Apple push key and an App Store app, neither of which exists.
// The web build is a development preview. Metro picks push.android.ts on
// Android; the two files export the same things.

/** What Android says about showing notifications. 'ask': it has not been asked. */
export type PushPermission = 'granted' | 'denied' | 'ask';

/** The two kinds, switched apart here and in Android's own settings. */
export type PushKind = 'updates' | 'offers';

/** Whether this build can receive phone notifications. */
export const pushAvailable: boolean = false;

export async function pushPermission(): Promise<PushPermission> {
  return 'denied';
}

/** Android's own popup. True when notifications may be shown. */
export async function askPushPermission(): Promise<boolean> {
  return false;
}

/** The kinds switched off in Android's settings while the app itself is allowed. */
export async function mutedKinds(): Promise<Record<PushKind, boolean>> {
  return { updates: false, offers: false };
}

/** Android's settings page for one kind: only the person can undo that. */
export async function openKindSettings(_kind: PushKind): Promise<void> {}

/** This phone's push address, or null when it cannot be had just now. */
export async function getPushToken(): Promise<string | null> {
  return null;
}

/** Called with a tapped notification's data, the one that opened the app included. */
export function onPushTap(_tapped: (data: Record<string, unknown>) => void): () => void {
  return () => {};
}
