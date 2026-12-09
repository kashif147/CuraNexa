// Generates integrations/projectshell/primary-care-rbac.json from the platform's role/permission table.
import { writeFileSync } from 'node:fs';
import { ROLE_PERMISSIONS, ROLE_LABEL, toCanonical, allPermissions } from '../src/domain/policy';
import { ROLE_TO_PS_CODE } from '../src/auth/roleMap';
const permissions = allPermissions().map((p) => { const c = toCanonical(p); const [resource, action] = c.split(':'); return { code: c.toUpperCase(), canonical: c, name: `Primary care ${p}`, description: `Unified primary care platform permission ${p}`, resource, action, category: 'GENERAL', level: 1 }; });
const roles = Object.entries(ROLE_PERMISSIONS).map(([role, perms]) => ({ code: ROLE_TO_PS_CODE[role as keyof typeof ROLE_TO_PS_CODE], name: `PC ${ROLE_LABEL[role as keyof typeof ROLE_LABEL]}`, description: `Unified primary care: ${ROLE_LABEL[role as keyof typeof ROLE_LABEL]}`, category: 'CRM', level: 10, permissions: perms.map((p) => toCanonical(p).toUpperCase()) }));
writeFileSync('integrations/projectshell/primary-care-rbac.json', JSON.stringify({ generatedFrom: 'src/domain/policy.ts', permissions, roles }, null, 2));
console.log(permissions.length, 'permissions', roles.length, 'roles');
