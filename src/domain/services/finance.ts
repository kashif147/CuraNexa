/*
 * PCRS eligibility, panel import, claims, private billing, cash-up. PMS-10, FR-09 (RFC S.3, §2.2–2.3).
 * All fee values are DEMO numbers; real scheme rules, item codes and tariffs must come from current PCRS specs.
 * No live payments: Stripe/SumUp/Sage Pay entries are simulated.
 */
import type { Claim, ClaimStatus, EligibilityCheck, Invoice, PanelImport, PanelRow, Patient, Payment } from '../types';
import { demoHash, type Tx } from '../platform';
import { TransitionError, ValidationError } from '../policy';
import { enqueue, fictionalEnvelope, partnerMode, registerOutcomeHandler, xmlEscape } from './integration';
import { createDocument } from './documents';
import { makeFictionalIhi } from './patients';

export const DEMO_FEES: Record<string, { label: string; amount: number; scheme: Claim['scheme']; maxPerDay?: number }> = {
  'STC-DEMO-A': { label: 'Special item of service A (demo)', amount: 2500, scheme: 'GMS_STC', maxPerDay: 1 },
  'STC-DEMO-B': { label: 'Special item of service B (demo)', amount: 5000, scheme: 'GMS_STC', maxPerDay: 1 },
  'OOH-DEMO': { label: 'OOH GMS consultation (demo)', amount: 4000, scheme: 'OOH', maxPerDay: 2 },
  'VACC-DEMO': { label: 'Vaccination administration (demo)', amount: 1500, scheme: 'VACCINATION', maxPerDay: 1 },
  'PRIV-CONSULT': { label: 'Private consultation (demo fee)', amount: 6000, scheme: 'GMS_STC' },
};

// ---------- Eligibility (PMS-T09) ----------
export function checkEligibility(t: Tx, patientId: string, scheme: EligibilityCheck['scheme'] = 'GMS'): EligibilityCheck {
  t.require('eligibility.check', 'eligibility');
  const p = t.get('patients', patientId);
  const ident = p.identifiers.find((i) => i.type === (scheme === 'GPVC' ? 'GPVC' : scheme === 'DPS' ? 'DPS' : 'GMS')) ?? p.identifiers.find((i) => ['GMS', 'GPVC', 'DPS'].includes(i.type));
  const offline = t.db.meta.offline || partnerMode(t, 'PCRS') === 'offline';
  const id = t.id('ELG');
  if (offline) {
    const cached = t.list('eligibility', (e) => e.patientId === patientId && e.source === 'pcrs_mock').sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0];
    const rec = t.insert('eligibility', { id, patientId, identifier: ident?.value ?? '', scheme, result: cached ? cached.result : 'unavailable', validTo: cached?.validTo, assignedGp: cached?.assignedGp, checkedAt: cached ? cached.checkedAt : t.now, source: 'cache', stale: true });
    t.audit('eligibility_check', 'eligibility', id, { patientId, after: { result: rec.result, stale: true } });
    return rec;
  }
  let result: EligibilityCheck['result'] = 'not_found'; let validTo: string | undefined; let assignedGp: string | undefined;
  if (ident) {
    const last = ident.value.slice(-1);
    const gp = p.registeredGpId ? t.db.staff[p.registeredGpId]?.name : undefined;
    if (/[0-6]/.test(last)) { result = 'eligible'; validTo = ident.validTo ?? '2027-12-31'; assignedGp = gp; }
    else if (last === '7') { result = 'expired'; validTo = '2025-06-30'; assignedGp = gp; }
    else if (last === '8') { result = 'mismatch'; validTo = '2027-03-31'; assignedGp = 'Dr Different (fictional)'; }
    else result = 'not_found';
  }
  const rec = t.insert('eligibility', { id, patientId, identifier: ident?.value ?? '', scheme, result, validTo, assignedGp, checkedAt: t.now, source: 'pcrs_mock', stale: false });
  t.audit('eligibility_check', 'eligibility', id, { patientId, after: { result } });
  return rec;
}

export function recordBillingDecision(t: Tx, checkId: string, decision: string) {
  t.require('eligibility.check', 'eligibility');
  if (!decision) throw new ValidationError('Decision text required');
  const e = t.update('eligibility', checkId, { billingDecision: decision });
  t.audit('billing_decision', 'eligibility', checkId, { patientId: e.patientId, reason: decision });
}

export function latestEligibility(t: Tx, patientId: string) {
  return t.list('eligibility', (e) => e.patientId === patientId).sort((a, b) => b.checkedAt.localeCompare(a.checkedAt) || b.id.localeCompare(a.id))[0];
}

// ---------- Panel import (PMS-T10; RFC Table 15 field reference) ----------
export const PANEL_COLUMNS = ['distance_code', 'age_category', 'category', 'card_number', 'card_type', 'surname', 'forename', 'sex', 'dob', 'address1', 'address2', 'address3', 'ppsn', 'dispensing', 'expiry_date'];

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split(/\r?\n/);
  const head = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).filter((l) => l.trim()).map((l) => { const cells = l.split(','); const o: Record<string, string> = {}; head.forEach((h, i) => { o[h] = (cells[i] ?? '').trim(); }); return o; });
}

export function previewPanel(t: Tx, fileName: string, csv: string): PanelImport {
  t.require('panel.import', 'panel_import');
  const hash = demoHash(csv);
  const prev = t.list('panelImports', (p) => p.fileHash === hash && p.status === 'committed');
  const rows = parseCsv(csv);
  const head = csv.trim().split(/\r?\n/)[0].split(',').map((h) => h.trim());
  const missingCols = PANEL_COLUMNS.filter((c) => !head.includes(c));
  if (missingCols.length) throw new ValidationError(`Missing columns: ${missingCols.join(', ')}`);
  const seen = new Set<string>();
  const out: PanelRow[] = rows.map((raw, idx) => {
    const errors: string[] = [];
    if (!/^[0-9]{6,8}[A-Z]$/.test(raw.card_number)) errors.push('card_number format (demo: 6–8 digits + letter)');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.dob) || isNaN(Date.parse(raw.dob))) errors.push('dob YYYY-MM-DD');
    if (!['M', 'F'].includes(raw.sex)) errors.push('sex M/F');
    if (!raw.surname || !raw.forename) errors.push('name');
    if (!raw.address1 || !raw.address2) errors.push('two address lines');
    if (raw.expiry_date && isNaN(Date.parse(raw.expiry_date))) errors.push('expiry_date');
    if (seen.has(raw.card_number)) errors.push('duplicate card_number within file');
    seen.add(raw.card_number);
    if (errors.length) return { line: idx + 2, raw, errors, action: 'invalid' };
    const byCard = t.list('patients', (p) => p.status !== 'merged' && p.identifiers.some((i) => i.type === 'GMS' && i.value === raw.card_number))[0];
    if (byCard) return { line: idx + 2, raw, errors, matchPatientId: byCard.id, action: 'update' };
    const byDemo = t.list('patients', (p) => p.status !== 'merged' && p.family.toLowerCase() === raw.surname.toLowerCase() && p.given.toLowerCase() === raw.forename.toLowerCase() && p.dob === raw.dob);
    if (byDemo.length === 1) return { line: idx + 2, raw, errors, matchPatientId: byDemo[0].id, action: 'review' };
    return { line: idx + 2, raw, errors, action: 'create' };
  });
  const id = t.id('PNL');
  const rec = t.insert('panelImports', { id, fileName, fileHash: hash, status: prev.length ? 'duplicate_file' : 'previewed', rows: out, createdPatientIds: [], updatedPatients: [],
    summary: { total: out.length, valid: out.filter((r) => r.action !== 'invalid').length, invalid: out.filter((r) => r.action === 'invalid').length, matched: out.filter((r) => r.matchPatientId).length, created: 0, updated: 0 } });
  t.audit('preview', 'panel_import', id, { reason: prev.length ? `identical file already committed as ${prev[0].id}` : undefined });
  return rec;
}

export function commitPanel(t: Tx, importId: string, opts: { acceptReview?: boolean; defaultGpId: string }): PanelImport {
  t.require('panel.import', 'panel_import');
  const imp = t.get('panelImports', importId);
  if (imp.status === 'duplicate_file') throw new ValidationError('Identical file already imported — no changes made (idempotent)');
  if (imp.status !== 'previewed') throw new TransitionError('Import not in preview state');
  const created: string[] = []; const updated: PanelImport['updatedPatients'] = [];
  for (const r of imp.rows) {
    const raw = r.raw;
    if (r.action === 'invalid' || (r.action === 'review' && !opts.acceptReview)) continue;
    if (r.matchPatientId) {
      const p = t.get('patients', r.matchPatientId);
      const before = structuredClone(p);
      const changed = p.identifiers.find((i) => i.type === 'GMS');
      t.update('patients', p.id, (x: Patient) => {
        const g = x.identifiers.find((i) => i.type === 'GMS');
        if (g) { g.validTo = raw.expiry_date || g.validTo; g.provenance = `panel import ${importId}`; }
        else x.identifiers.push({ type: 'GMS', value: raw.card_number, issuer: 'PCRS (fictional)', verified: true, validTo: raw.expiry_date, provenance: `panel import ${importId}` });
        (x as any).panelCategory = { category: raw.category, cardType: raw.card_type, dispensing: raw.dispensing, distance: raw.distance_code, ageCategory: raw.age_category, history: [...(((x as any).panelCategory?.history) ?? []), { at: t.now, category: raw.category }] };
      });
      if (changed?.validTo !== raw.expiry_date || !changed) updated.push({ id: p.id, before });
    } else {
      const id = t.id('PAT');
      t.insert('patients', { id, given: raw.forename, family: raw.surname, dob: raw.dob, gender: raw.sex === 'F' ? 'female' : 'male', addressLines: [raw.address1, raw.address2, raw.address3].filter(Boolean), phones: {},
        identifiers: [{ type: 'LOCAL', value: id, issuer: t.tenant.name, verified: true, provenance: 'system' }, { type: 'GMS', value: raw.card_number, issuer: 'PCRS (fictional)', verified: true, validTo: raw.expiry_date, provenance: `panel import ${importId}` }, ...(raw.ppsn ? [{ type: 'PPSN' as const, value: raw.ppsn, issuer: 'DSP (fictional)', verified: false, provenance: `panel import ${importId}` }] : [])],
        registeredGpId: opts.defaultGpId, registrationStatus: 'registered', status: 'active', consents: [], allergyStatus: 'unknown', flags: [], specialNotes: [], linkedRecordIds: [], restrictedSections: [], synthetic: true,
        panelCategory: { category: raw.category, cardType: raw.card_type, dispensing: raw.dispensing, distance: raw.distance_code, ageCategory: raw.age_category, history: [{ at: t.now, category: raw.category }] } });
      created.push(id);
    }
  }
  t.update('panelImports', importId, (x: PanelImport) => { x.status = 'committed'; x.createdPatientIds = created; x.updatedPatients = updated; x.summary.created = created.length; x.summary.updated = updated.length; });
  t.audit('commit', 'panel_import', importId, { after: { created: created.length, updated: updated.length } });
  return t.get('panelImports', importId);
}

export function rollbackPanel(t: Tx, importId: string, reason: string) {
  t.require('panel.import', 'panel_import');
  if (!reason) throw new ValidationError('Reason required');
  const imp = t.get('panelImports', importId);
  if (imp.status !== 'committed') throw new TransitionError('Only committed imports can be rolled back');
  for (const pid of imp.createdPatientIds) {
    const used = ['encounters', 'appointments', 'cases', 'claims'].some((c) => t.list(c as any, (r: any) => r.patientId === pid).length);
    if (used) t.update('patients', pid, { status: 'inactive', inactiveReason: `panel import ${importId} rolled back (record in use — inactivated, not deleted)` });
    else delete (t.db.patients as any)[pid];
  }
  for (const u of imp.updatedPatients) (t.db.patients as any)[u.id] = { ...(u.before as any), version: (t.db.patients[u.id]?.version ?? 0) + 1, updatedAt: t.now };
  t.update('panelImports', importId, { status: 'rolled_back' });
  t.audit('rollback', 'panel_import', importId, { reason });
}

// ---------- Claims (PMS-T11; lifecycle per master PMS-10) ----------
function claimHist(t: Tx, c: Claim, status: ClaimStatus, note?: string) { c.status = status; c.history.push({ at: t.now, by: t.ctx.userId, status, note }); }

export function createClaim(t: Tx, input: { patientId: string; itemCode: string; serviceDate: string; correctsClaimId?: string }): Claim {
  t.require('claim.manage', 'claim');
  const fee = DEMO_FEES[input.itemCode];
  if (!fee) throw new ValidationError('Unknown item code (configure from current PCRS specification)');
  t.get('patients', input.patientId);
  const key = `CLAIM-${fee.scheme}-${input.patientId}-${input.serviceDate}-${input.itemCode}${input.correctsClaimId ? '-C-' + input.correctsClaimId : ''}`;
  const dup = t.list('claims', (c) => c.idempotencyKey === key && !['void'].includes(c.status));
  if (dup.length) throw new ValidationError(`Duplicate claim prevented: ${dup[0].id} already exists for this patient/date/item`);
  const id = t.id('CLM');
  const c = t.insert('claims', { id, patientId: input.patientId, scheme: fee.scheme, itemCode: input.itemCode, serviceDate: input.serviceDate, amount: fee.amount, status: 'draft', idempotencyKey: key, correctsClaimId: input.correctsClaimId, errors: [], messageIds: [], history: [{ at: t.now, by: t.ctx.userId, status: 'draft' }] });
  t.audit('create', 'claim', id, { patientId: input.patientId });
  return c;
}

export function validateClaim(t: Tx, claimId: string): Claim {
  t.require('claim.manage', 'claim');
  const c = t.get('claims', claimId);
  if (!['draft', 'validation_exception'].includes(c.status)) throw new TransitionError('Only draft/exception claims are validated');
  const errs: string[] = [];
  const p = t.get('patients', c.patientId);
  if (!p.identifiers.some((i) => ['GMS', 'GPVC'].includes(i.type))) errs.push('No GMS/GPVC identifier');
  const el = latestEligibility(t, c.patientId);
  if (!el) errs.push('No eligibility check on record');
  else if (el.result !== 'eligible') errs.push(`Eligibility ${el.result}${el.stale ? ' (stale cache)' : ''}`);
  const fee = DEMO_FEES[c.itemCode];
  if (fee?.maxPerDay) {
    const same = t.list('claims', (x) => x.id !== c.id && x.patientId === c.patientId && x.itemCode === c.itemCode && x.serviceDate === c.serviceDate && !['void', 'superseded', 'rejected'].includes(x.status));
    if (same.length >= fee.maxPerDay) errs.push(`Allowable frequency exceeded (demo rule: ${fee.maxPerDay}/day)`);
  }
  t.update('claims', claimId, (x: Claim) => { x.errors = errs; claimHist(t, x, errs.length ? 'validation_exception' : 'ready', errs.join('; ') || undefined); });
  t.audit('validate', 'claim', claimId, { patientId: c.patientId, after: { errors: errs } });
  return t.get('claims', claimId);
}

export function batchAndSubmit(t: Tx, claimIds: string[]) {
  t.require('claim.submit', 'claim_batch');
  const claims = claimIds.map((id) => t.get('claims', id));
  const notReady = claims.filter((c) => c.status !== 'ready');
  if (notReady.length) throw new ValidationError(`Claims not ready: ${notReady.map((c) => c.id).join(', ')}`);
  const id = t.id('BAT');
  const total = claims.reduce((s, c) => s + c.amount, 0);
  t.insert('claimBatches', { id, claimIds, controlTotal: total, count: claims.length, status: 'submitted' });
  for (const c of claims) {
    const payload = fictionalEnvelope('CLAIM', 'FICTIONAL', `  <Claim id="${c.id}" item="${c.itemCode}" date="${c.serviceDate}" amount="${c.amount}"/>\n  <Batch id="${id}" count="${claims.length}" controlTotal="${total}"/>`, c.id);
    const m = enqueue(t, { partner: 'PCRS', messageType: 'CLAIM_SUBMIT', idempotencyKey: c.idempotencyKey, payload, patientId: c.patientId, relatedEntity: { kind: 'claim', id: c.id } });
    t.update('claims', c.id, (x: Claim) => { x.batchId = id; x.originalSubmission = payload; if (!x.messageIds.includes(m.id)) x.messageIds.push(m.id); claimHist(t, x, 'submitted'); });
  }
  t.audit('submit_batch', 'claim_batch', id, { after: { count: claims.length, total } });
  return t.get('claimBatches', id);
}

registerOutcomeHandler('claim', (t, msg, outcome) => {
  const c = msg.relatedEntity && t.db.claims[msg.relatedEntity.id];
  if (!c) return;
  if (outcome === 'acked') { claimHist(t, c, 'acknowledged'); claimHist(t, c, 'accepted', 'simulated PCRS acceptance'); }
  else if (outcome === 'rejected') { c.errors = [msg.error ?? 'rejected']; claimHist(t, c, 'rejected', msg.error); }
});

export function correctClaim(t: Tx, claimId: string, changes: { serviceDate?: string; itemCode?: string }) {
  t.require('claim.manage', 'claim');
  const old = t.get('claims', claimId);
  if (!['rejected', 'validation_exception'].includes(old.status)) throw new TransitionError('Only rejected/exception claims can be corrected');
  const n = createClaim(t, { patientId: old.patientId, itemCode: changes.itemCode ?? old.itemCode, serviceDate: changes.serviceDate ?? old.serviceDate, correctsClaimId: old.id });
  t.update('claims', old.id, (x: Claim) => claimHist(t, x, 'superseded', `corrected by ${n.id}`));
  return n;
}

export function voidClaim(t: Tx, claimId: string, reason: string) {
  t.require('claim.manage', 'claim');
  if (!reason) throw new ValidationError('Reason required');
  const c = t.get('claims', claimId);
  if (['paid', 'reconciled'].includes(c.status)) throw new TransitionError('Paid claims require an adjustment, not void');
  t.update('claims', claimId, (x: Claim) => claimHist(t, x, 'void', reason));
  t.audit('void', 'claim', claimId, { patientId: c.patientId, reason });
}

/** Remittance reconciliation: lines "claimId,paidCents". Unmatched lines are reported, never guessed. */
export function reconcileRemittance(t: Tx, csv: string) {
  t.require('claim.manage', 'remittance');
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  const unmatched: string[] = []; const applied: string[] = [];
  for (const l of lines) {
    const [id, paidS] = l.split(',').map((s) => s.trim());
    const c = t.db.claims[id];
    if (!c || c.tenantId !== t.ctx.tenantId || !['accepted', 'acknowledged', 'submitted'].includes(c.status)) { unmatched.push(l); continue; }
    const paid = Number(paidS);
    t.update('claims', id, (x: Claim) => { x.paidAmount = paid; claimHist(t, x, paid >= x.amount ? 'paid' : 'part_paid'); claimHist(t, x, 'reconciled', `remittance ${paid}`); });
    applied.push(id);
  }
  t.audit('reconcile', 'remittance', undefined, { after: { applied: applied.length, unmatched: unmatched.length } });
  return { applied, unmatched };
}

// ---------- Private invoices & payments ----------
export function createInvoice(t: Tx, patientId: string, items: { description: string; amount: number; code?: string }[], extra: Partial<Invoice> = {}): Invoice {
  t.require('finance.payment', 'invoice');
  if (!items.length || items.some((i) => !(i.amount > 0))) throw new ValidationError('Items with positive amounts required');
  const total = items.reduce((s, i) => s + i.amount, 0);
  const id = t.id('INV');
  const inv = t.insert('invoices', { id, patientId, number: `INV-${id.split('-')[1]}`, items, total, balance: total, status: 'open', ...extra });
  t.audit('create', 'invoice', id, { patientId, after: { total } });
  return inv;
}

export function takePayment(t: Tx, invoiceId: string, method: Payment['method'], amount: number): Payment {
  t.require('finance.payment', 'payment');
  const inv = t.get('invoices', invoiceId);
  if (amount <= 0 || amount > inv.balance) throw new ValidationError(`Amount must be between 0.01 and balance ${inv.balance / 100}`);
  const fail = method.endsWith('_mock') && amount % 100 === 13; // deterministic simulated decline
  const id = t.id('PAY');
  const pay = t.insert('payments', { id, invoiceId, amount, method, status: fail ? 'failed' : 'succeeded', receiptNumber: fail ? undefined : `RCPT-${id.split('-')[1]}`, siteId: t.ctx.siteId, reason: fail ? 'Simulated card decline (amount ends .13)' : undefined });
  if (!fail) {
    t.update('invoices', invoiceId, (x: Invoice) => { x.balance -= amount; x.status = x.balance === 0 ? 'paid' : 'part_paid'; });
    createDocument(t, { patientId: inv.patientId, kind: 'receipt', title: `Receipt ${pay.receiptNumber}`, body: `RECEIPT ${pay.receiptNumber}\nInvoice ${inv.number}\nAmount €${(amount / 100).toFixed(2)} by ${method}${method.endsWith('_mock') ? ' (SIMULATED — no transaction)' : ''}`, linkedTo: { kind: 'invoice', id: inv.id } });
  }
  t.audit(fail ? 'payment_failed' : 'payment', 'payment', id, { patientId: inv.patientId, after: { amount, method } });
  return pay;
}

export function requestRefund(t: Tx, invoiceId: string, amount: number, reason: string): Payment {
  t.require('finance.payment', 'refund');
  if (!reason) throw new ValidationError('Refund reason required');
  const inv = t.get('invoices', invoiceId);
  const paid = inv.total - inv.balance;
  if (amount <= 0 || amount > paid) throw new ValidationError('Refund cannot exceed amount paid');
  const id = t.id('PAY');
  const r = t.insert('payments', { id, invoiceId, amount: -amount, method: 'refund', status: 'pending_approval', reason, siteId: t.ctx.siteId });
  t.audit('refund_request', 'payment', id, { patientId: inv.patientId, reason });
  return r;
}

export function approveRefund(t: Tx, paymentId: string) {
  t.require('finance.refund_approve', 'refund');
  const r = t.get('payments', paymentId);
  if (r.status !== 'pending_approval') throw new TransitionError('Not pending approval');
  if (r.createdBy === t.ctx.userId) throw new ValidationError('Refund must be approved by a different user (segregation of duties)');
  t.update('payments', paymentId, { status: 'approved', approvedBy: t.ctx.userId });
  t.update('invoices', r.invoiceId, (x: Invoice) => { x.balance += -r.amount; x.status = x.balance >= x.total ? 'refunded' : 'part_paid'; });
  t.audit('refund_approve', 'payment', paymentId);
}

export function cashUp(t: Tx, date: string, siteId?: string) {
  t.require('finance.view', 'payment');
  const pays = t.list('payments', (p) => p.createdAt.slice(0, 10) === date && (!siteId || p.siteId === siteId) && ['succeeded', 'approved'].includes(p.status));
  const byMethod: Record<string, number> = {};
  pays.forEach((p) => { byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amount; });
  return { date, siteId, byMethod, total: pays.reduce((s, p) => s + p.amount, 0), count: pays.length };
}

/** OOH end-of-shift reconciliation by GP and centre (FR-09). */
export function shiftReconciliation(t: Tx, from: string, to: string) {
  t.require('finance.view', 'invoice');
  const invs = t.list('invoices', (i) => !!i.caseId && i.createdAt >= from && i.createdAt <= to);
  const rows: Record<string, { gp: string; centre: string; count: number; total: number; outstanding: number }> = {};
  invs.forEach((i) => {
    const k = `${i.gpId}|${i.siteId}`;
    const r = (rows[k] ??= { gp: t.db.staff[i.gpId ?? '']?.name ?? '—', centre: t.db.sites[i.siteId ?? '']?.name ?? '—', count: 0, total: 0, outstanding: 0 });
    r.count++; r.total += i.total; r.outstanding += i.balance;
  });
  return Object.values(rows);
}

export { makeFictionalIhi };
export function claimMessage(t: Tx, c: Claim) { return c.messageIds.map((id) => t.db.messages[id]).filter(Boolean); }
export const _x = xmlEscape;
