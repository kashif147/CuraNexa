import { makePlatform, T } from './helpers';
import { verifyAuditChain } from '../src/domain/platform';
test('seed loads with >=200 patients across tenants', () => {
  const { p } = makePlatform();
  const pts = Object.values(p.db.patients);
  expect(pts.length).toBeGreaterThanOrEqual(200);
  const byT = pts.reduce<Record<string, number>>((m, x) => { m[x.tenantId] = (m[x.tenantId] ?? 0) + 1; return m; }, {});
  console.log(byT, Object.keys(p.db.cases).length, 'cases', Object.keys(p.db.appointments).length, 'appts');
  expect(Object.keys(byT)).toHaveLength(6);
  expect(verifyAuditChain(p.db.audit)).toBe(-1);
  expect(pts.every((x) => x.synthetic)).toBe(true);
  void T;
});
