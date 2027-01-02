import type { createPaymentSupabaseClient } from './kani-payment-db.server';
import type { PaywaySession } from './kani-payway-session.server';
import type { PaywayStore, PaywayAttempt } from './kani-payway.server';
import type { PaywayResult } from './kani-payway';
import { PAYWAY_MESSAGES } from './kani-payway';
import {
  consumeBenefitCodeForPaywayAttempt,
  prepareBenefitCodeForPaywayAttempt,
} from './kani-benefit-codes.server';

type Db = Awaited<ReturnType<typeof createPaymentSupabaseClient>>;
type AttemptRow = { id:string; appointment_id:string; site_transaction_id:string; amount_ars:number; amount_minor_units:number;
  state:string; provider_transaction_id:string|null; confirmation_status:string; expires_at:string; provider_site_id:string };
type SessionAccess = {
  read: () => Promise<PaywaySession | null>;
  readExpired?: () => Promise<PaywaySession | null>;
  write: (value: PaywaySession) => Promise<void>;
  clear?: () => Promise<void> | void;
};
const uuid = (id: string) => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

function alternateServiceName(serviceName: string): string | null {
  if (serviceName === 'Corte y barba') return 'Corte + barba';
  if (serviceName === 'Corte + barba') return 'Corte y barba';
  if (serviceName === 'Corte') return 'Corte de cabello';
  if (serviceName === 'Corte de cabello') return 'Corte';
  return null;
}

async function releaseExpiredOwnUnpaidHold(db: Db, appointmentId: string): Promise<void> {
  if (typeof db.rpc !== 'function') return;
  try {
    await db.rpc('release_abandoned_unpaid_hold', { p_appointment_id: appointmentId });
  } catch {
    /* Non-fatal: release_abandoned_unpaid_hold safely ignores active/paid/confirmed holds */
  }
}

export function createPaywayStore(db:Db,siteId:string,session:SessionAccess):PaywayStore {
  return {
    async prepare(draft) {
      let previous=await session.read();
      const expiredPrevious = !previous && typeof session.readExpired === 'function'
        ? await session.readExpired().catch(() => null)
        : null;
      if (!previous && expiredPrevious?.appointmentId) {
        await releaseExpiredOwnUnpaidHold(db, expiredPrevious.appointmentId);
      }
      if (previous?.appointmentId) {
        try {
          const { data: inFlight } = await db
            .from('payment_attempts')
            .select('id, state')
            .eq('appointment_id', previous.appointmentId)
            .eq('provider', 'PAYWAY')
            .in('state', ['UNKNOWN', 'PROCESSING'])
            .limit(1);
          if (inFlight && inFlight.length > 0) {
            throw new Error('PAYMENT_REVIEW_REQUIRED');
          }
        } catch (e) {
          if (e instanceof Error && e.message === 'PAYMENT_REVIEW_REQUIRED') throw e;
        }
      }
      const attemptId=crypto.randomUUID();
      let preparedBenefit: { codeId?: string; code: string; usageMode: string } | null = null;
      if (draft.benefitCode) {
        try {
          preparedBenefit = await prepareBenefitCodeForPaywayAttempt(db, draft.benefitCode, attemptId, 600, draft.date);
        } catch (e) {
          if (
            e instanceof Error &&
            (e.message === 'BENEFIT_CODE_LOCKED_OR_INVALID' ||
              e.message.startsWith('BENEFIT_CODE_OUT_OF_BOOKING_WINDOW'))
          ) {
            throw e;
          }
        }
      }
      const args={p_attempt_id:attemptId,p_site_id:siteId,p_barber_name:draft.barber,p_service_name:draft.serviceName,
        p_booking_date:draft.date,p_start_time:draft.time,p_client_name:draft.name,p_client_phone:draft.phone,
        p_client_email:draft.email,p_notes:draft.notes,p_existing_appointment_id:previous?.appointmentId??null};
      const prepare = async (parameters:typeof args) => {
        try { return await db.rpc('prepare_payway_attempt',parameters); }
        catch { throw new Error('PAYMENT_REVIEW_REQUIRED'); } // The DB may have committed before the connection failed.
      };
      const prepareWithServiceFallback = async (parameters:typeof args) => {
        let res=await prepare(parameters);
        const alt = alternateServiceName(draft.serviceName);
        if (
          alt &&
          (res.error?.message.includes('BARBER_OR_SERVICE_NOT_FOUND') ||
            res.error?.message.includes('CHECKOUT_RESERVATION_CHANGED'))
        ) {
          res=await prepare({...parameters,p_service_name:alt});
        }
        return res;
      };
      let response=await prepareWithServiceFallback(args);
      if(previous&&(response.error?.message.includes('CHECKOUT_RESERVATION_CHANGED')||response.error?.message.includes('APPOINTMENT_NOT_PAYABLE'))) {
        const staleAppointmentId = previous.appointmentId;
        const shouldReleaseExpiredOwn = response.error?.message.includes('APPOINTMENT_NOT_PAYABLE');
        previous=null;
        if (shouldReleaseExpiredOwn) {
          await releaseExpiredOwnUnpaidHold(db, staleAppointmentId);
        }
        response=await prepareWithServiceFallback({...args,p_existing_appointment_id:null});
      }
      if (response.error || !response.data) {
        if (draft.benefitCode && preparedBenefit?.usageMode !== 'REUSABLE') {
          try {
            await db.rpc('release_benefit_code_attempt', { p_code: draft.benefitCode, p_attempt_id: attemptId });
          } catch { /* best effort */ }
        }
        const errCode = response.error?.code ?? 'UNKNOWN';
        const errMsg = response.error?.message ?? 'No data returned from prepare_payway_attempt';
        const errDetails = response.error?.details ?? '';
        console.error(`[Payway Store Prepare DB Error] Code: ${errCode} | Message: ${errMsg} | Details: ${errDetails}`);
        const customErr = new Error(errMsg.includes('PAYMENT_REVIEW_REQUIRED') ? 'PAYMENT_REVIEW_REQUIRED' : errMsg);
        (customErr as any).code = errCode;
        (customErr as any).stage = 'prepare_payway_attempt';
        (customErr as any).functionName = 'prepare_payway_attempt';
        (customErr as any).details = errDetails;
        throw customErr;
      }
      const row=response.data as AttemptRow;
      if (preparedBenefit && typeof db.from === 'function') {
        try {
          await db
            .from('appointments')
            .update({
              benefit_code: preparedBenefit.code,
              ...(preparedBenefit.codeId ? { benefit_code_id: preparedBenefit.codeId } : {}),
            })
            .eq('id', row.appointment_id);
        } catch { /* best effort */ }
      }
      const accessToken=previous?.accessToken??crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
      try { await session.write({appointmentId:row.appointment_id,accessToken,expiresAt:new Date(row.expires_at).getTime()}); }
      catch { throw new Error('PAYMENT_REVIEW_REQUIRED'); }
      return {appointmentId:row.appointment_id,attemptId:row.id.replaceAll('-',''),accessToken,depositArs:Number(row.amount_ars),expiresAt:row.expires_at};
    },
    async claim(input) {
      const owner=await session.read();
      const { constantTimeStringEqual } = await import('./kani-security.server');
      if(!owner||owner.appointmentId!==input.appointmentId||!constantTimeStringEqual(owner.accessToken,input.accessToken))throw new Error('PAYWAY_CHECKOUT_NOT_OWNED');
      const {data,error}=await db.rpc('claim_payway_attempt',{p_attempt_id:uuid(input.attemptId),p_appointment_id:input.appointmentId});
      if(error||!data)throw new Error('PAYMENT_CLAIM_FAILED');
      const row=data.attempt as AttemptRow;
      if(row.provider_site_id!==siteId)throw new Error('PAYMENT_SITE_MISMATCH');
      const stateMap:Record<string,PaywayAttempt['state']>={CREATED:'prepared',PROCESSING:'processing',APPROVED:'approved',REJECTED:'rejected',UNKNOWN:'unknown',CANCELLED:'unknown'};
      let result:PaywayResult|undefined;
      if(row.state==='APPROVED'&&['CONFIRMED','ALREADY_CONFIRMED'].includes(row.confirmation_status))result={state:'approved',message:PAYWAY_MESSAGES.approved,appointmentConfirmed:true};
      else if(row.state==='REJECTED')result={state:'rejected',message:PAYWAY_MESSAGES.rejected};

      let clientId: string | undefined;
      let clientEmail: string | undefined;
      if (typeof db.from === 'function') {
        try {
          const { data: apptWithClient } = await db
            .from('appointments')
            .select('client_id, clients(id, email)')
            .eq('id', input.appointmentId)
            .maybeSingle();
          if (apptWithClient) {
            clientId = apptWithClient.client_id;
            const c = Array.isArray(apptWithClient.clients) ? apptWithClient.clients[0] : apptWithClient.clients;
            clientEmail = c?.email ? String(c.email).trim().toLowerCase() : undefined;
          }
        } catch {
          /* Fall back cleanly if client query is unavailable */
        }
      }

      return {acquired:data.acquired===true,appointment:{id:data.appointment.id,status:data.appointment.status,
        depositArs:Number(data.appointment.deposit_ars),servicePriceArs:Number(data.appointment.service_price_ars),depositPaid:data.appointment.deposit_paid,origin:'PUBLIC_WEB',
        clientId,clientEmail},
        attempt:{id:row.id.replaceAll('-',''),appointmentId:row.appointment_id,siteTransactionId:row.site_transaction_id,amount:Number(row.amount_minor_units),state:stateMap[row.state]??'unknown',...(result?{result}:{})}};
    },
    async getAttemptStatus(input) {
      const owner = await session.read();
      const { constantTimeStringEqual } = await import('./kani-security.server');
      if (!owner || owner.appointmentId !== input.appointmentId || !constantTimeStringEqual(owner.accessToken, input.accessToken)) {
        throw new Error('PAYWAY_CHECKOUT_NOT_OWNED');
      }
      const { data: attemptRow, error: attemptErr } = await db
        .from('payment_attempts')
        .select('*')
        .eq('id', uuid(input.attemptId))
        .eq('appointment_id', input.appointmentId)
        .maybeSingle();
      if (attemptErr || !attemptRow) throw new Error('PAYMENT_ATTEMPT_NOT_FOUND');
      const row = attemptRow as AttemptRow;
      if (row.provider_site_id !== siteId) throw new Error('PAYMENT_SITE_MISMATCH');

      const { data: apptRow, error: apptErr } = await db
        .from('appointments')
        .select('id, status, deposit_amount_ars, service_price_ars, deposit_paid, client_id, clients(id, email)')
        .eq('id', input.appointmentId)
        .maybeSingle();
      if (apptErr || !apptRow) throw new Error('APPOINTMENT_NOT_FOUND');

      const stateMap: Record<string, PaywayAttempt['state']> = {
        CREATED: 'prepared',
        PROCESSING: 'processing',
        APPROVED: 'approved',
        REJECTED: 'rejected',
        UNKNOWN: 'unknown',
        CANCELLED: 'unknown',
      };
      let result: PaywayResult | undefined;
      if (row.state === 'APPROVED' && ['CONFIRMED', 'ALREADY_CONFIRMED'].includes(row.confirmation_status)) {
        result = { state: 'approved', message: PAYWAY_MESSAGES.approved, appointmentConfirmed: true };
      } else if (row.state === 'APPROVED' && ['PAID_LATE_REVIEW', 'PAID_CANCELLED_REVIEW'].includes(row.confirmation_status)) {
        result = { state: 'review', message: PAYWAY_MESSAGES.late_review };
      } else if (row.state === 'REJECTED') {
        result = { state: 'rejected', message: PAYWAY_MESSAGES.rejected };
      }

      const c = Array.isArray(apptRow.clients) ? apptRow.clients[0] : apptRow.clients;
      const clientEmail = c?.email ? String(c.email).trim().toLowerCase() : undefined;

      return {
        appointment: {
          id: apptRow.id,
          status: apptRow.status,
          depositArs: Number((apptRow as any).deposit_amount_ars ?? (apptRow as any).deposit_ars ?? 5000),
          servicePriceArs: Number(apptRow.service_price_ars ?? 28000),
          depositPaid: Boolean(apptRow.deposit_paid),
          origin: 'PUBLIC_WEB',
          clientId: apptRow.client_id,
          clientEmail,
        },
        attempt: {
          id: row.id.replaceAll('-', ''),
          appointmentId: row.appointment_id,
          siteTransactionId: row.site_transaction_id,
          amount: Number(row.amount_minor_units),
          state: stateMap[row.state] ?? 'unknown',
          providerId: row.provider_transaction_id ?? undefined,
          ...(result ? { result } : {}),
        },
      };
    },
    async settle(attemptId,state,providerId,providerStatus,providerCode) {
      const formattedAttemptId = uuid(attemptId);
      const cleanProviderCode = typeof providerCode === 'string' && providerCode.trim()
        ? providerCode.trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || null
        : null;
      const {error}=await db.rpc('settle_payway_attempt',{p_attempt_id:formattedAttemptId,p_state:state.toUpperCase(),
        p_provider_id:providerId??null,p_provider_status:providerStatus??null,p_provider_code:cleanProviderCode});
      if(error)throw new Error('PAYMENT_SETTLEMENT_FAILED');
      if (state.toUpperCase() === 'REJECTED') {
        try {
          await db.rpc('release_benefit_code_attempt', { p_code: '', p_attempt_id: formattedAttemptId });
        } catch { /* best effort */ }
      }
    },
    async confirm(appointmentId,attemptId,providerId,amount) {
      const {data,error}=await db.rpc('confirm_payway_attempt',{p_appointment_id:appointmentId,p_attempt_id:uuid(attemptId),p_provider_id:providerId,p_amount_minor:amount});
      const result=data?.[0];
      if(error||!result)return false;
      const confirmed=['CONFIRMED','ALREADY_CONFIRMED'].includes(result.result_code);
      if (confirmed) {
        await consumeBenefitCodeForPaywayAttempt(db, appointmentId, attemptId);
      }
      if(result.notification_claim_token){
        const {dispatchAppointmentNotification}=await import('./kani-notifications.functions');
        try{await dispatchAppointmentNotification({appointmentId,claimToken:result.notification_claim_token});}catch{/* Durable outbox retains notification for recovery. */}
      }
      if(confirmed){
        try{await session.clear?.();}catch{/* Best-effort session cleanup after terminal confirmation. */}
      }
      return confirmed;
    },
  };
}
