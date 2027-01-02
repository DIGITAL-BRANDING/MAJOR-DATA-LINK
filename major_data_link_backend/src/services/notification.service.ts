import type { NotificationAudience, NotificationType, PartnerNotificationAudience, Prisma } from '@prisma/client';
import { nanoid } from 'nanoid';
import { prisma } from '../lib/prisma.js';
import { getFirebaseAdmin } from '../lib/firebase.js';
import { env } from '../config/env.js';
import { sendWebPushToOwner, type WebPushPayload } from './web-push.service.js';
import { scrubProviderBrand, scrubProviderBrandDeep } from '../lib/provider-brand.js';

/** Where a partner lands when they tap a browser alert. */
const PARTNER_PORTAL_PATH = '/partner-dashboard';
const PARTNER_PUSH_BATCH_SIZE = 20;
const PARTNER_PUSH_BODY_MAX = 180;

/**
 * Browser push to partners who turned on alerts in the portal. Fire-and-forget:
 * the in-app PartnerNotification row is already saved, so a slow or failed push
 * never blocks the caller or fails the notification. Partners who never
 * subscribed are skipped by sendWebPushToOwner itself.
 */
function pushToPartners(partnerIds: string[], payload: WebPushPayload) {
  const message = { ...payload, body: payload.body.slice(0, PARTNER_PUSH_BODY_MAX) };
  void (async () => {
    for (let i = 0; i < partnerIds.length; i += PARTNER_PUSH_BATCH_SIZE) {
      const batch = partnerIds.slice(i, i + PARTNER_PUSH_BATCH_SIZE);
      await Promise.all(
        batch.map((ownerId) =>
          sendWebPushToOwner({ ownerType: 'PARTNER', ownerId }, message).catch(() => undefined)
        )
      );
    }
  })().catch(() => undefined);
}

/**
 * Preset illustrations a promotional popup notification can use (see the
 * "Notification popup" feature: PromoPopupDialog on the Flutter side).
 * Deliberately a closed set the admin picks from - not a free-form image
 * upload/URL - so there's no image-hosting infrastructure to stand up and
 * no risk of a broken/slow-loading external image inside the popup. Each
 * key must have a matching case in PromoIllustration.fromKey() on the
 * Flutter side (lib/shared/widgets/promo_illustration.dart) - keep the two
 * lists in sync if either changes.
 */
export const PROMO_ILLUSTRATIONS = [
  { value: 'megaphone', label: 'Megaphone — general announcement' },
  { value: 'discount', label: 'Discount tag — price drop / sale' },
  { value: 'party', label: 'Party popper — celebration / anniversary' },
  { value: 'gift', label: 'Gift — bonus / reward / giveaway' },
  { value: 'rocket', label: 'Rocket — new feature / update' },
  { value: 'bell', label: 'Bell — reminder / notice' }
] as const;

/**
 * Sends a push notification to exactly the device tokens passed in — NEVER to a
 * topic, and never to "all tokens in the table". Every caller in this file resolves
 * the specific userId(s) first and only pushes to tokens belonging to those users.
 * Firebase's multicast endpoint accepts at most 500 tokens per call, so large
 * broadcasts are chunked.
 *
 * Exported so realtime/chat-socket.ts can push a chat reply straight to a
 * customer's device the same way, without going through notifyUser()'s
 * Notification-table row - a chat message is not a standing item that
 * belongs in the notification bell/history, it's a live message, same
 * distinction WhatsApp itself makes between a chat push and its (nonexistent)
 * notification center.
 */
/**
 * Android channel the Flutter app creates at startup (see
 * notification_provider.dart). It must match AndroidManifest's
 * default_notification_channel_id, otherwise a push delivered while the app
 * is closed falls back to FCM's silent default channel - no sound, no pop-up.
 */
export const ANDROID_NOTIFICATION_CHANNEL_ID = 'major_datalink_notifications';

export async function pushToTokens(tokens: string[], title: string, body: string, data?: Record<string, string>, throwOnError = false) {
  if (tokens.length === 0) return;
  if (!env.FIREBASE_SERVICE_ACCOUNT_BASE64) return; // push not configured — DB row still saved

  const admin = getFirebaseAdmin();
  const CHUNK_SIZE = 500;

  for (let i = 0; i < tokens.length; i += CHUNK_SIZE) {
    const chunk = tokens.slice(i, i + CHUNK_SIZE);
    try {
      const result = await admin.messaging().sendEachForMulticast({
        tokens: chunk,
        notification: { title, body },
        data,
        android: {
          // High priority lets the message wake a dozing device (Doze / battery
          // savers) and show while the app is closed. ttl: a day, after which
          // a stale alert is useless and is dropped instead of arriving late.
          priority: 'high',
          ttl: 24 * 60 * 60 * 1000,
          notification: {
            channelId: ANDROID_NOTIFICATION_CHANNEL_ID,
            sound: 'default',
            defaultVibrateTimings: true
          }
        },
        apns: {
          headers: { 'apns-priority': '10' },
          payload: { aps: { alert: { title, body }, sound: 'default' } }
        }
      });

      // Prune tokens FCM reports as dead (uninstalled app, expired token, etc.) so they
      // stop being targeted — and so a stale token can't quietly "leak" a push to
      // whichever device happens to hold that identifier now.
      const deadTokens: string[] = [];
      result.responses.forEach((response, index) => {
        if (!response.success) {
          const code = response.error?.code;
          if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
            deadTokens.push(chunk[index]);
          }
        }
      });
      if (throwOnError && result.failureCount > 0) {
        throw new Error(`${result.failureCount} push delivery attempt(s) failed`);
      }
      if (deadTokens.length > 0) {
        await prisma.deviceToken.deleteMany({ where: { token: { in: deadTokens } } });
      }
    } catch (error) {
      console.error('[notifications] push send failed for a chunk', error);
      if (throwOnError) throw error;
    }
  }
}

/**
 * Creates a notification for exactly one user and pushes it to exactly that user's
 * registered devices. This is the ONLY function transaction/wallet/KYC code should
 * call to notify a user of something that happened to their own account.
 */
export async function notifyUser(params: {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
  dedupeKey?: string;
  showAsPopup?: boolean;
}) {
  const notification = params.dedupeKey
    ? await prisma.notification.upsert({ where: { dedupeKey: params.dedupeKey }, create: {
        id: nanoid(), userId: params.userId, type: params.type, title: params.title, body: params.body, data: params.data, dedupeKey: params.dedupeKey, showAsPopup: params.showAsPopup ?? false
      }, update: {} })
    : await prisma.notification.create({ data: { id: nanoid(), userId: params.userId, type: params.type, title: params.title, body: params.body, data: params.data, showAsPopup: params.showAsPopup ?? false } });

  if (!params.dedupeKey) {
    const devices = await prisma.deviceToken.findMany({ where: { userId: params.userId }, select: { token: true } });
    await pushToTokens(devices.map((d) => d.token), params.title, params.body, { type: params.type, notificationId: notification.id });
  }

  return notification;
}

async function resolveAudienceUserIds(audience: NotificationAudience, userIds?: string[]) {
  if (audience === 'SPECIFIC_USERS') {
    const ids = userIds ?? [];
    if (ids.length === 0) {
      throw new Error('userIds is required when audience is SPECIFIC_USERS');
    }
    return prisma.user.findMany({
      where: { id: { in: ids }, accountStatus: { not: 'DELETED' } },
      select: { id: true }
    });
  }
  if (audience === 'KYC_VERIFIED_ONLY') {
    return prisma.user.findMany({
      where: { kycStatus: 'VERIFIED', accountStatus: { not: 'DELETED' } },
      select: { id: true }
    });
  }
  return prisma.user.findMany({
    where: { accountStatus: { not: 'DELETED' } },
    select: { id: true }
  });
}

/**
 * Fans an ALREADY-CREATED NotificationBroadcast row out into one Notification row
 * per targeted recipient, pushes to those recipients' devices only, and records the
 * final recipient count on the broadcast. Split out from `sendAdminBroadcast` so the
 * AdminJS "new" form (which creates the NotificationBroadcast row itself) can trigger
 * the same fan-out afterward, instead of duplicating this logic.
 */
export async function fanOutBroadcast(broadcastId: string) {
  const broadcast = await prisma.notificationBroadcast.findUniqueOrThrow({ where: { id: broadcastId } });
  const targetUserIds = Array.isArray(broadcast.targetUserIds) ? (broadcast.targetUserIds as string[]) : undefined;
  const targetUsers = await resolveAudienceUserIds(broadcast.audience, targetUserIds);

  if (targetUsers.length > 0) {
    await prisma.notification.createMany({
      data: targetUsers.map((u) => ({
        id: nanoid(),
        userId: u.id,
        type: broadcast.type,
        title: broadcast.title,
        body: broadcast.body,
        broadcastId: broadcast.id,
        imageKey: broadcast.imageKey,
        showAsPopup: broadcast.showAsPopup
      }))
    });

    const devices = await prisma.deviceToken.findMany({
      where: { userId: { in: targetUsers.map((u) => u.id) } },
      select: { token: true }
    });

    await pushToTokens(devices.map((d) => d.token), broadcast.title, broadcast.body, {
      type: broadcast.type,
      broadcastId: broadcast.id
    });
  }

  return prisma.notificationBroadcast.update({
    where: { id: broadcast.id },
    data: { recipientCount: targetUsers.length }
  });
}

/**
 * Admin-initiated broadcast (price changes, maintenance notices, promos, etc).
 * Resolves the target audience to a concrete list of userIds, fans out one
 * Notification row PER recipient (so each person's unread/read state is fully
 * independent), and pushes only to those recipients' device tokens.
 */
export async function sendAdminBroadcast(params: {
  adminId: string;
  title: string;
  body: string;
  type?: NotificationType;
  audience: NotificationAudience;
  userIds?: string[];
  imageKey?: string;
  showAsPopup?: boolean;
}) {
  const broadcast = await prisma.notificationBroadcast.create({
    data: {
      id: nanoid(),
      createdByAdminId: params.adminId,
      type: params.type ?? 'ADMIN_BROADCAST',
      title: params.title,
      body: params.body,
      audience: params.audience,
      targetUserIds: params.audience === 'SPECIFIC_USERS' ? params.userIds : undefined,
      imageKey: params.imageKey,
      showAsPopup: params.showAsPopup ?? false
    }
  });

  return fanOutBroadcast(broadcast.id);
}

export async function registerDeviceToken(userId: string, token: string, platform?: string) {
  // Upsert on the token (not userId+token): if this exact device previously belonged
  // to a different account (e.g. shared device, or user logged out and a different
  // user logged in on the same phone), the token is REASSIGNED to the current user
  // rather than left pointing at whoever registered it first — otherwise the old
  // owner would keep receiving pushes meant for this device.
  return prisma.deviceToken.upsert({
    where: { token },
    create: { id: nanoid(), userId, token, platform, lastSeenAt: new Date() },
    update: { userId, platform, lastSeenAt: new Date() }
  });
}

export async function unregisterDeviceToken(token: string) {
  await prisma.deviceToken.deleteMany({ where: { token } });
}

// ── Partner-portal notifications ────────────────────────────────
//
// Mirrors everything above (notifyUser/resolveAudienceUserIds/
// fanOutBroadcast/sendAdminBroadcast), scoped to Partner instead of User.
// The one structural difference: no pushToTokens() call anywhere here -
// partners have no DeviceToken-equivalent (the portal is browser-only), so
// a partner only ever gets the in-app PartnerNotification row; the portal's
// own bell/popup (PartnerDashboardPage.tsx) is what surfaces it.

async function resolveAudiencePartnerIds(audience: PartnerNotificationAudience, partnerIds?: string[]) {
  if (audience === 'SPECIFIC_PARTNERS') {
    const ids = partnerIds ?? [];
    if (ids.length === 0) {
      throw new Error('partnerIds is required when audience is SPECIFIC_PARTNERS');
    }
    return prisma.partner.findMany({ where: { id: { in: ids } }, select: { id: true } });
  }
  if (audience === 'ACTIVE_PARTNERS_ONLY') {
    return prisma.partner.findMany({ where: { status: 'ACTIVE' }, select: { id: true } });
  }
  return prisma.partner.findMany({ select: { id: true } });
}

/**
 * Creates a notification for exactly one partner. The only function
 * transaction/wallet/KYC-equivalent partner code should call to notify a
 * partner of something that happened to their own account - same role as
 * notifyUser() above, just with no push step.
 */
export async function notifyPartner(params: {
  partnerId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Prisma.InputJsonValue;
  dedupeKey?: string;
}) {
  const title = scrubProviderBrand(params.title);
  const body = scrubProviderBrand(params.body);
  const data = params.data === undefined ? undefined : scrubProviderBrandDeep(params.data);
  const row = params.dedupeKey
    ? await prisma.partnerNotification.upsert({ where: { dedupeKey: params.dedupeKey }, create: {
        id: nanoid(), partnerId: params.partnerId, type: params.type, title, body, data, dedupeKey: params.dedupeKey
      }, update: {} })
    : await prisma.partnerNotification.create({ data: { id: nanoid(), partnerId: params.partnerId, type: params.type, title, body, data } });
  if (!params.dedupeKey) pushToPartners([params.partnerId], { title, body, url: PARTNER_PORTAL_PATH, tag: 'partner-notification' });
  return row;
}

/**
 * notifyPartner() for call sites where a failed notification must never break
 * the business action it reports (a completed request, a credited deposit).
 */
export async function notifyPartnerSafely(params: Parameters<typeof notifyPartner>[0]) {
  try {
    return await notifyPartner(params);
  } catch (error) {
    console.error('[partner-notify] could not notify partner', error);
    return null;
  }
}

/**
 * Fans an ALREADY-CREATED PartnerNotificationBroadcast row out into one
 * PartnerNotification row per targeted recipient and records the final
 * recipient count - the partner-portal counterpart to fanOutBroadcast()
 * above, split out the same way so the AdminJS "new" form (which creates
 * the PartnerNotificationBroadcast row itself) can trigger the same
 * fan-out afterward.
 */
export async function fanOutPartnerBroadcast(broadcastId: string) {
  const broadcast = await prisma.partnerNotificationBroadcast.findUniqueOrThrow({ where: { id: broadcastId } });
  const title = scrubProviderBrand(broadcast.title);
  const body = scrubProviderBrand(broadcast.body);
  const targetPartnerIds = Array.isArray(broadcast.targetPartnerIds) ? (broadcast.targetPartnerIds as string[]) : undefined;
  const targetPartners = await resolveAudiencePartnerIds(broadcast.audience, targetPartnerIds);

  if (targetPartners.length > 0) {
    await prisma.partnerNotification.createMany({
      data: targetPartners.map((p) => ({
        id: nanoid(),
        partnerId: p.id,
        type: broadcast.type,
        title,
        body,
        broadcastId: broadcast.id,
        imageKey: broadcast.imageKey,
        showAsPopup: broadcast.showAsPopup
      }))
    });
    pushToPartners(
      targetPartners.map((p) => p.id),
      { title, body, url: PARTNER_PORTAL_PATH, tag: `partner-broadcast-${broadcast.id}` }
    );
  }

  return prisma.partnerNotificationBroadcast.update({
    where: { id: broadcast.id },
    data: { recipientCount: targetPartners.length }
  });
}

/**
 * Admin-initiated broadcast to partners (price changes, maintenance
 * notices, new API capability announcements, etc). Resolves the target
 * audience to a concrete list of partnerIds and fans out one
 * PartnerNotification row PER recipient - the partner-portal counterpart
 * to sendAdminBroadcast() above.
 */
export async function sendPartnerAdminBroadcast(params: {
  adminId: string;
  title: string;
  body: string;
  type?: NotificationType;
  audience: PartnerNotificationAudience;
  partnerIds?: string[];
  imageKey?: string;
  showAsPopup?: boolean;
}) {
  const broadcast = await prisma.partnerNotificationBroadcast.create({
    data: {
      id: nanoid(),
      createdByAdminId: params.adminId,
      type: params.type ?? 'ADMIN_BROADCAST',
      title: params.title,
      body: params.body,
      audience: params.audience,
      targetPartnerIds: params.audience === 'SPECIFIC_PARTNERS' ? params.partnerIds : undefined,
      imageKey: params.imageKey,
      showAsPopup: params.showAsPopup ?? false
    }
  });

  return fanOutPartnerBroadcast(broadcast.id);
}
