/*
 * Run INSIDE a kashif147/user-service checkout (copy this file and primary-care-rbac.json to user-service/scripts/):
 *   NODE_ENV=development node scripts/seed-primary-care-rbac.js <tenantId> [--dry-run]
 * Upserts PC_* roles and pc-* permissions for one ProjectShell tenant using user-service's own Mongoose models.
 * Permission codes contain ":" so helpers/jwt.js normalizePermission keeps them intact (lowercased) in the JWT.
 */
const mongoose = require('mongoose');
require('dotenv').config({ path: `.env.${process.env.NODE_ENV || 'development'}` });
const Permission = require('../models/permission.model');
const Role = require('../models/role.model');
const rbac = require('./primary-care-rbac.json');

async function main() {
  const tenantId = process.argv[2];
  const dry = process.argv.includes('--dry-run');
  if (!tenantId) throw new Error('Usage: node scripts/seed-primary-care-rbac.js <tenantId> [--dry-run]');
  await mongoose.connect(process.env.MONGO_URI);
  for (const p of rbac.permissions) {
    const doc = { name: p.name, code: p.code, description: p.description, resource: p.resource, action: p.action, category: p.category, level: p.level, isActive: true };
    if (dry) console.log('[dry-run] permission', p.code); else await Permission.updateOne({ code: p.code }, { $set: doc }, { upsert: true });
  }
  for (const r of rbac.roles) {
    const doc = { tenantId, name: r.name, code: r.code, description: r.description, category: r.category, level: r.level, permissions: r.permissions, isActive: true, updatedBy: 'seed-primary-care-rbac' };
    if (dry) console.log('[dry-run] role', r.code, r.permissions.length, 'permissions'); else await Role.updateOne({ tenantId, code: r.code }, { $set: doc }, { upsert: true });
  }
  console.log(`${dry ? 'Would upsert' : 'Upserted'} ${rbac.permissions.length} permissions and ${rbac.roles.length} roles for tenant ${tenantId}`);
  await mongoose.disconnect();
}
main().catch((e) => { console.error(e); process.exit(1); });
