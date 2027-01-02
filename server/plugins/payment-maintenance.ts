import { definePlugin } from 'nitro';
import { reconcilePendingPayments } from '../../src/lib/kani-payment-maintenance.server';

export default definePlugin(app => {
  app.hooks.hook('cloudflare:scheduled', async () => {
    try {
      await reconcilePendingPayments();
    } catch (err) {
      console.error('[Scheduled Payment Maintenance Error]:', err);
    }

    try {
      const { processCalendarSyncQueue } = await import('../../src/lib/kani-google-calendar-sync');
      const syncResult = await processCalendarSyncQueue();
      if (syncResult && syncResult.processed > 0) {
        console.log('[Scheduled Calendar Sync]:', JSON.stringify(syncResult));
      }
    } catch (err) {
      console.error('[Scheduled Calendar Sync Error]:', err);
    }

    try {
      const { recoverPendingNotificationEvents } = await import('../../src/lib/kani-notifications.functions');
      const notifResult = await recoverPendingNotificationEvents({ limit: 10 });
      if (notifResult && notifResult.processed > 0) {
        console.log('[Scheduled Notification Recovery]:', JSON.stringify(notifResult));
      }
    } catch (err) {
      console.error('[Scheduled Notification Recovery Error]:', err);
    }

    try {
      const { runScheduledRecurrencesAndReminders } = await import('../../src/lib/kani-recurring-notifications');
      const recResult = await runScheduledRecurrencesAndReminders();
      if (
        recResult &&
        (recResult.remindersSent > 0 || recResult.generatedOccurrences > 0 || recResult.groupedEmailsSent > 0)
      ) {
        console.log('[Scheduled Recurrences & Reminders]:', JSON.stringify(recResult));
      }
    } catch (err) {
      console.error('[Scheduled Recurrences & Reminders Error]:', err);
    }
  });
});
