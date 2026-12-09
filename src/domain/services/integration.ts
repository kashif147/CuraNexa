/*
 * Mock integration workbench — common adapter contract (master §6).
 * ALL payloads are FICTIONAL and labelled; no real schemas, endpoints or credentials are
 * asserted. Partner behaviour is deterministic and selectable per partner:
 *   ack | reject | timeout | timeout_then_ack | offline
 * Outbox: transient failures retry with backoff up to the tenant retry limit; permanent
 * rejects go to review. Idempotency keys stop replays creating duplicate messages, so a
 * prescription or claim can never be sent twice.
 */
import type { IntegrationMessage, Partner } from '../types';
import { addMinutes, demoHash, type Tx } from '../platform';
import { ValidationError } from '../policy';

export type PartnerMode = 'ack' | 'reject' | 'timeout' | 'timeout_then_ack' | 'offline';
export const PARTNERS: Partner[] = ['Healthlink', 'Healthmail', 'PCRS', 'IHI', 'MN-CMS', 'DSP', 'HSE-CDM', 'Fax', 'SMS', 'Lab'];

export function partnerMode(t: Tx, partner: Partner): PartnerMode {
  return (t.db.meta.partnerModes[partner] as PartnerMode) ?? 'ack';
}

export function setPartnerMode(t: Tx, partner: Partner, mode: PartnerMode) {
  t.require('integration.operate', 'partner');
  t.db.meta.partnerModes[partner] = mode;
  t.audit('configure', 'partner', partner, { after: mode });
}

export function fictionalEnvelope(type: string, version: string, body: string, controlId: string) {
  return `<?xml version="1.0"?>\n<!-- FICTIONAL DEMO PAYLOAD. Not a Healthlink/HSE/PCRS schema. No real identifiers. -->\n<${type} version="${version}" controlId="${controlId}" fictional="true">\n${body}\n</${type}>`;
}

export interface EnqueueInput {
  partner: Partner;
  messageType: string;
  messageVersion?: string;
  idempotencyKey: string;
  payload: string;
  patientId?: string;
  encounterId?: string;
  relatedEntity?: { kind: string; id: string };
}

/** Enqueue an outbound message. Re-enqueueing the same idempotency key returns the existing message. */
export function enqueue(t: Tx, input: EnqueueInput): IntegrationMessage {
  const existing = t.list('messages', (m) => m.direction === 'outbound' && m.idempotencyKey === input.idempotencyKey && m.status !== 'cancelled');
  if (existing.length) {
    t.audit('idempotent_replay', 'message', existing[0].id, { reason: `Duplicate enqueue suppressed for key ${input.idempotencyKey}` });
    return existing[0];
  }
  const id = t.id('MSG');
  const msg: IntegrationMessage = t.insert('messages', {
    id, direction: 'outbound', partner: input.partner, messageType: input.messageType, messageVersion: input.messageVersion ?? '2.4-FICTIONAL',
    correlationId: `COR-${id}`, idempotencyKey: input.idempotencyKey, patientId: input.patientId, encounterId: input.encounterId,
    payload: input.payload, payloadHash: demoHash(input.payload), status: 'queued', retryCount: 0,
    maxRetries: t.tenant.config.communicationRetryLimit, attempts: [], relatedEntity: input.relatedEntity,
    sentByUserId: t.ctx.userId, workstation: t.ctx.workstation ?? 'demo-workstation', fictional: true,
  });
  t.audit('enqueue', 'message', id, { patientId: input.patientId, after: { partner: input.partner, type: input.messageType } });
  return msg;
}

type OutcomeHandler = (t: Tx, msg: IntegrationMessage, outcome: 'acked' | 'rejected' | 'failed') => void;
const handlers: Record<string, OutcomeHandler> = {};
export function registerOutcomeHandler(kind: string, h: OutcomeHandler) { handlers[kind] = h; }

/** Deliver one queued message using the deterministic partner simulator. */
export function attemptDelivery(t: Tx, messageId: string): IntegrationMessage {
  const msg = t.get('messages', messageId);
  if (!['queued', 'timeout'].includes(msg.status)) return msg;
  const mode = partnerMode(t, msg.partner);
  const now = t.now;
  const attemptNo = msg.attempts.length + 1;
  let outcome: 'acked' | 'rejected' | 'timeout' | 'offline';
  if (mode === 'ack') outcome = 'acked';
  else if (mode === 'reject') outcome = 'rejected';
  else if (mode === 'timeout') outcome = 'timeout';
  else if (mode === 'offline') outcome = 'offline';
  else outcome = attemptNo === 1 ? 'timeout' : 'acked';

  t.update('messages', messageId, (m: IntegrationMessage) => {
    m.attempts.push({ at: now, outcome });
    if (outcome === 'acked') {
      m.status = 'acked';
      m.ack = fictionalEnvelope('ACK', '2.4-FICTIONAL', `  <MSA code="AA" ref="${m.correlationId}"/>`, `ACK-${m.id}`);
    } else if (outcome === 'rejected') {
      m.status = 'rejected';
      m.error = 'AE: Fictional validation error returned by simulated partner (e.g. missing mandatory field)';
      m.ack = fictionalEnvelope('ACK', '2.4-FICTIONAL', `  <MSA code="AE" ref="${m.correlationId}">${m.error}</MSA>`, `ACK-${m.id}`);
    } else {
      m.retryCount += 1;
      if (m.retryCount > m.maxRetries) {
        m.status = 'failed';
        m.error = outcome === 'offline' ? 'Partner unavailable — retry limit reached' : 'No acknowledgement — retry limit reached';
      } else {
        m.status = 'timeout';
        m.nextAttemptAt = addMinutes(now, t.tenant.config.communicationRetryDelayMinutes * m.retryCount);
        m.error = outcome === 'offline' ? 'Partner unavailable (simulated)' : 'Timeout awaiting ACK (simulated)';
      }
    }
  });
  const after = t.get('messages', messageId);
  t.audit('deliver_attempt', 'message', messageId, { patientId: after.patientId, after: { status: after.status, attempt: attemptNo } });
  if (after.status === 'acked' || after.status === 'rejected' || after.status === 'failed') {
    const h = after.relatedEntity ? handlers[after.relatedEntity.kind] : undefined;
    if (h) h(t, after, after.status as 'acked' | 'rejected' | 'failed');
    if (after.status === 'failed') {
      t.insert('alerts', { id: t.id('ALT'), kind: 'message_failed', targetStaffIds: [], targetRole: t.ctx.role, message: `Message ${after.id} (${after.partner} ${after.messageType}) failed after ${after.retryCount} retries`, resolved: false, patientId: after.patientId });
    }
  }
  return after;
}

/** Process queue: deliver queued and due retries. */
export function processOutbox(t: Tx): IntegrationMessage[] {
  const due = t.list('messages', (m) => m.direction === 'outbound' && (m.status === 'queued' || (m.status === 'timeout' && (!m.nextAttemptAt || m.nextAttemptAt <= t.now))));
  return due.map((m) => attemptDelivery(t, m.id));
}

/** Manual resend of a failed/rejected message (same idempotency key, attempt counter continues). */
export function resend(t: Tx, messageId: string) {
  t.require('integration.operate', 'message');
  const m = t.get('messages', messageId);
  if (!['failed', 'timeout'].includes(m.status)) throw new ValidationError(`Only failed or timed-out messages can be resent (status ${m.status})`);
  t.update('messages', messageId, { status: 'queued', retryCount: 0, error: undefined });
  t.audit('resend', 'message', messageId);
  return attemptDelivery(t, messageId);
}

export function cancelMessage(t: Tx, messageId: string, reason: string) {
  t.require('integration.operate', 'message');
  if (!reason) throw new ValidationError('Reason required');
  t.update('messages', messageId, { status: 'cancelled', error: reason });
  t.audit('cancel', 'message', messageId, { reason });
}

/** Record an inbound message. Duplicate control IDs are marked duplicate and not re-processed. */
export function recordInbound(t: Tx, partner: Partner, messageType: string, payload: string, controlId: string): { msg: IntegrationMessage; duplicate: boolean } {
  const dup = t.list('messages', (m) => m.direction === 'inbound' && m.idempotencyKey === `IN-${partner}-${controlId}` && m.status !== 'duplicate');
  const id = t.id('MSG');
  const msg = t.insert('messages', {
    id, direction: 'inbound', partner, messageType, messageVersion: '2.4-FICTIONAL', correlationId: controlId,
    idempotencyKey: `IN-${partner}-${controlId}`, payload, payloadHash: demoHash(payload), status: dup.length ? 'duplicate' : 'received',
    retryCount: 0, maxRetries: 0, attempts: [{ at: t.now, outcome: dup.length ? 'duplicate suppressed' : 'received' }], fictional: true,
  });
  t.audit('receive', 'message', id, { reason: dup.length ? `Duplicate of ${dup[0].id}` : undefined });
  return { msg, duplicate: dup.length > 0 };
}

/** Extract simple tag values from fictional XML payloads. */
export function tag(payload: string, name: string): string | undefined {
  const m = payload.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : undefined;
}
export function attr(payload: string, el: string, a: string): string | undefined {
  const m = payload.match(new RegExp(`<${el}[^>]*\\s${a}="([^"]*)"`));
  return m ? m[1] : undefined;
}
export function xmlEscape(s: string) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
